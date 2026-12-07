//go:build windows

package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"unsafe"
)

const processQueryLimitedInformation = 0x1000
const stillActive = 259

func isProcessAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	handle, err := syscall.OpenProcess(processQueryLimitedInformation, false, uint32(pid))
	if err != nil {
		return false
	}
	defer syscall.CloseHandle(handle)
	var exitCode uint32
	if err := syscall.GetExitCodeProcess(handle, &exitCode); err != nil {
		return false
	}
	return exitCode == stillActive
}

func isDifferentVolume(path1, path2 string) bool {
	vol1 := filepath.VolumeName(filepath.Clean(path1))
	vol2 := filepath.VolumeName(filepath.Clean(path2))
	return !strings.EqualFold(vol1, vol2)
}

func terminateProcessesInDirectory(dir string, logger *fileLogger) {
	cleanDir := strings.TrimRight(filepath.Clean(dir), `\`)
	if cleanDir == "" || len(cleanDir) <= 3 {
		return
	}
	prefix := cleanDir + `\`
	escapedPrefix := strings.ReplaceAll(prefix, `'`, `''`)
	psScript := fmt.Sprintf(`$prefix = '%s'; Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`, escapedPrefix)
	cmd := exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-Command", psScript)
	if out, err := cmd.CombinedOutput(); err != nil {
		logger.Printf("warning: terminate processes in %s returned: %v (%s)", cleanDir, err, strings.TrimSpace(string(out)))
	} else {
		logger.Printf("terminated residual processes under %s", cleanDir)
	}
}

type GUID struct {
	Data1 uint32
	Data2 uint16
	Data3 uint16
	Data4 [8]byte
}

var WINTRUST_ACTION_GENERIC_VERIFY_V2 = GUID{
	0x00aac56b,
	0xcd44,
	0x11d0,
	[8]byte{0x8c, 0xc2, 0x00, 0xc0, 0x4f, 0xc2, 0xaa, 0xe2},
}

type WINTRUST_FILE_INFO struct {
	cbStruct       uint32
	pcwszFilePath  *uint16
	hFile          syscall.Handle
	pgKnownSubject *GUID
}

type WINTRUST_DATA struct {
	cbStruct            uint32
	pPolicyCallbackData uintptr
	pSIPClientData      uintptr
	dwUIChoice          uint32 // 2 = WTD_UI_NONE
	fdwRevocationChecks uint32 // 0 = WTD_REVOKE_NONE
	dwUnionChoice       uint32 // 1 = WTD_CHOICE_FILE
	pFile               uintptr
	dwStateAction       uint32 // 1 = WTD_STATEACTION_VERIFY
	hWVTStateData       syscall.Handle
	pwszURLReference    *uint16
	dwProvFlags         uint32 // 0x00000010 = WTD_REVOCATION_CHECK_NONE
	dwUIContext         uint32
	pSignatureSettings  uintptr
}

func verifyAuthenticodeWithWinVerifyTrust(filePath string) error {
	filePathUTF16, err := syscall.UTF16PtrFromString(filePath)
	if err != nil {
		return err
	}
	fileInfo := WINTRUST_FILE_INFO{
		cbStruct:      uint32(unsafe.Sizeof(WINTRUST_FILE_INFO{})),
		pcwszFilePath: filePathUTF16,
	}
	wintrustData := WINTRUST_DATA{
		cbStruct:            uint32(unsafe.Sizeof(WINTRUST_DATA{})),
		dwUIChoice:          2, // WTD_UI_NONE
		fdwRevocationChecks: 0, // WTD_REVOKE_NONE
		dwUnionChoice:       1, // WTD_CHOICE_FILE
		pFile:               uintptr(unsafe.Pointer(&fileInfo)),
		dwStateAction:       1, // WTD_STATEACTION_VERIFY
		dwProvFlags:         0x00000010, // WTD_REVOCATION_CHECK_NONE
	}
	modWintrust := syscall.NewLazyDLL("wintrust.dll")
	procWinVerifyTrust := modWintrust.NewProc("WinVerifyTrust")
	r1, _, _ := procWinVerifyTrust.Call(
		uintptr(syscall.InvalidHandle),
		uintptr(unsafe.Pointer(&WINTRUST_ACTION_GENERIC_VERIFY_V2)),
		uintptr(unsafe.Pointer(&wintrustData)),
	)

	// Close state action to free memory
	wintrustData.dwStateAction = 2 // WTD_STATEACTION_CLOSE
	procWinVerifyTrust.Call(
		uintptr(syscall.InvalidHandle),
		uintptr(unsafe.Pointer(&WINTRUST_ACTION_GENERIC_VERIFY_V2)),
		uintptr(unsafe.Pointer(&wintrustData)),
	)

	if int32(r1) == 0 {
		return nil
	}
	return fmt.Errorf("WinVerifyTrust returned error: 0x%08x", uint32(r1))
}

func verifyAuthenticodeWithPowerShell(filePath string) error {
	escaped := strings.ReplaceAll(filePath, `'`, `''`)
	script := fmt.Sprintf(`$sig = Get-AuthenticodeSignature -FilePath '%s'; if ($sig.Status -eq 'Valid') { exit 0 } else { Write-Error ($sig.Status.ToString() + ': ' + $sig.StatusMessage); exit 1 }`, escaped)
	cmd := exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("authenticode verification failed: %w: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}

func verifyStagedSignature(stagingDir string) error {
	entries, err := os.ReadDir(stagingDir)
	if err != nil {
		return fmt.Errorf("cannot read staging directory: %w", err)
	}
	var primaryExe string
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		name := entry.Name()
		lower := strings.ToLower(name)
		if strings.HasSuffix(lower, ".exe") {
			if strings.HasPrefix(lower, "uninstall") || strings.Contains(lower, "update-helper") {
				continue
			}
			primaryExe = filepath.Join(stagingDir, name)
			break
		}
	}
	if primaryExe == "" {
		return fmt.Errorf("no primary executable found in %s to verify signature", stagingDir)
	}

	// Try WinVerifyTrust first
	if err := verifyAuthenticodeWithWinVerifyTrust(primaryExe); err == nil {
		return nil
	}

	// Fallback to PowerShell
	if err := verifyAuthenticodeWithPowerShell(primaryExe); err != nil {
		return fmt.Errorf("signature verification failed for %s: %w", primaryExe, err)
	}
	return nil
}

// Updates DisplayVersion in the per-user Uninstall registry key matching installDir
// so Windows "Installed Apps" shows the updated version after an in-place directory swap.
func postSwapHook(installDir, targetVersion string, logger *fileLogger) error {
	if targetVersion == "" {
		return nil
	}
	uninstallRoot := `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall`
	out, err := exec.Command("reg.exe", "query", uninstallRoot, "/s", "/v", "InstallLocation").CombinedOutput()
	if err != nil {
		return nil
	}
	normalizedInstall := strings.ToLower(strings.TrimRight(filepath.Clean(installDir), `\`))
	var currentKey string
	for _, line := range strings.Split(string(out), "\n") {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "HKEY_") {
			currentKey = trimmed
			continue
		}
		if currentKey != "" && strings.Contains(trimmed, "InstallLocation") {
			parts := strings.SplitN(trimmed, "REG_SZ", 2)
			if len(parts) != 2 {
				continue
			}
			loc := strings.ToLower(strings.TrimRight(filepath.Clean(strings.TrimSpace(parts[1])), `\`))
			if loc == normalizedInstall {
				regKey := strings.Replace(currentKey, "HKEY_CURRENT_USER", "HKCU", 1)
				if setOut, setErr := exec.Command("reg.exe", "add", regKey, "/v", "DisplayVersion", "/t", "REG_SZ", "/d", targetVersion, "/f").CombinedOutput(); setErr != nil {
					return fmt.Errorf("reg add DisplayVersion failed: %w: %s", setErr, strings.TrimSpace(string(setOut)))
				}
				logger.Printf("updated DisplayVersion to %s in %s", targetVersion, regKey)
				return nil
			}
		}
	}
	return nil
}

func relaunchApp(relaunchPath string) error {
	cmd := exec.Command(relaunchPath)
	cmd.Dir = filepath.Dir(relaunchPath)
	return cmd.Start()
}
