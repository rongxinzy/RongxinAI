//go:build windows

package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

const (
	processQueryLimitedInformation = 0x1000
	stillActive                    = 259
	sddlRevision1                  = 1
	seFileObject                   = 1
	// LABEL_SECURITY_INFORMATION alone: never combine with PROTECTED_SACL_SECURITY_INFORMATION,
	// which fails for non-admin users with ERROR_PRIVILEGE_NOT_HELD.
	labelSecurityInformation = 0x00000010
	mediumDirIntegritySDDL   = "S:(ML;OICI;NW;;;ME)"
	mediumFileIntegritySDDL  = "S:(ML;;NW;;;ME)"
	junctionCreateTimeout    = 30 * time.Second
)

var (
	advapi32                                           = syscall.NewLazyDLL("advapi32.dll")
	procConvertStringSecurityDescriptorToSecurityDescW = advapi32.NewProc("ConvertStringSecurityDescriptorToSecurityDescriptorW")
	procGetSecurityDescriptorSacl                      = advapi32.NewProc("GetSecurityDescriptorSacl")
	procSetNamedSecurityInfoW                          = advapi32.NewProc("SetNamedSecurityInfoW")
	kernel32                                           = syscall.NewLazyDLL("kernel32.dll")
	procLocalFree                                      = kernel32.NewProc("LocalFree")
)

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

func preserveRuntimeLinks(backupDir, installDir string, logger *fileLogger) error {
	return preserveResourceJunctions(backupDir, installDir, runtimeJunctionOps{
		isJunction:     isWindowsDirectoryJunction,
		readTarget:     os.Readlink,
		createJunction: createWindowsDirectoryJunction,
	}, logger)
}

func isWindowsDirectoryJunction(path string) (bool, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return false, err
	}
	winAttr, ok := info.Sys().(*syscall.Win32FileAttributeData)
	if !ok {
		return false, nil
	}
	const want = syscall.FILE_ATTRIBUTE_REPARSE_POINT | syscall.FILE_ATTRIBUTE_DIRECTORY
	return winAttr.FileAttributes&want == want, nil
}

// Creates an NTFS directory junction via literal env vars (matching scripts/installer/link-runtime-junctions.ps1)
// so unprivileged users can recreate junctions without Developer Mode or SeCreateSymbolicLinkPrivilege.
func createWindowsDirectoryJunction(linkPath, targetPath string) error {
	absLink, err := filepath.Abs(linkPath)
	if err != nil {
		return err
	}
	absTarget, err := filepath.Abs(targetPath)
	if err != nil {
		return err
	}
	if strings.ContainsAny(absLink, "\"\r\n\x00") || strings.ContainsAny(absTarget, "\"\r\n\x00") {
		return fmt.Errorf("invalid character in junction path")
	}

	cmdExe := "cmd.exe"
	if sysRoot := strings.TrimSpace(os.Getenv("SystemRoot")); sysRoot != "" {
		cmdExe = filepath.Join(sysRoot, "System32", "cmd.exe")
	}

	ctx, cancel := context.WithTimeout(context.Background(), junctionCreateTimeout)
	defer cancel()

	cmd := exec.CommandContext(ctx, cmdExe)
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow: true,
		CmdLine:    `cmd.exe /d /v:off /c mklink /J "%ZY_JUNCTION_LINK%" "%ZY_JUNCTION_TARGET%"`,
	}
	env := make([]string, 0, len(os.Environ())+2)
	for _, kv := range os.Environ() {
		upper := strings.ToUpper(kv)
		if strings.HasPrefix(upper, "ZY_JUNCTION_LINK=") || strings.HasPrefix(upper, "ZY_JUNCTION_TARGET=") {
			continue
		}
		env = append(env, kv)
	}
	cmd.Env = append(env, "ZY_JUNCTION_LINK="+absLink, "ZY_JUNCTION_TARGET="+absTarget)

	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("mklink /J failed: %w: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}

func setMediumIntegrityLevel(targetPath string, isDir bool) error {
	sddl := mediumFileIntegritySDDL
	if isDir {
		sddl = mediumDirIntegritySDDL
	}
	sddlPtr, err := syscall.UTF16PtrFromString(sddl)
	if err != nil {
		return err
	}
	var sd uintptr
	r1, _, callErr := procConvertStringSecurityDescriptorToSecurityDescW.Call(
		uintptr(unsafe.Pointer(sddlPtr)),
		uintptr(sddlRevision1),
		uintptr(unsafe.Pointer(&sd)),
		0,
	)
	if r1 == 0 {
		return fmt.Errorf("ConvertStringSecurityDescriptorToSecurityDescriptorW(%s): %w", sddl, callErr)
	}
	defer procLocalFree.Call(sd)

	var saclPresent uint32
	var sacl uintptr
	var saclDefaulted uint32
	r1, _, callErr = procGetSecurityDescriptorSacl.Call(
		sd,
		uintptr(unsafe.Pointer(&saclPresent)),
		uintptr(unsafe.Pointer(&sacl)),
		uintptr(unsafe.Pointer(&saclDefaulted)),
	)
	if r1 == 0 || saclPresent == 0 || sacl == 0 {
		return fmt.Errorf("GetSecurityDescriptorSacl(%s): present=%d err=%w", sddl, saclPresent, callErr)
	}

	pathPtr, err := syscall.UTF16PtrFromString(targetPath)
	if err != nil {
		return err
	}
	r1, _, _ = procSetNamedSecurityInfoW.Call(
		uintptr(unsafe.Pointer(pathPtr)),
		uintptr(seFileObject),
		uintptr(labelSecurityInformation),
		0,
		0,
		0,
		sacl,
	)
	if r1 != 0 {
		return fmt.Errorf("SetNamedSecurityInfoW(%s): %w", targetPath, syscall.Errno(r1))
	}
	return nil
}

// Enforces Medium Mandatory Integrity Level on the swapped installDir and relaunch executable
// and updates DisplayVersion in the per-user Uninstall registry key matching installDir
// so Windows "Installed Apps" shows the updated version after an in-place directory swap.
func postSwapHook(installDir, relaunchPath, targetVersion string, logger *fileLogger) error {
	if err := setMediumIntegrityLevel(installDir, true); err != nil {
		logger.Printf("warning: failed to set Medium integrity level on %s: %v", installDir, err)
	} else {
		logger.Printf("applied Medium integrity level to %s", installDir)
	}
	if relaunchPath != "" {
		if info, err := os.Stat(relaunchPath); err == nil && !info.IsDir() {
			if err := setMediumIntegrityLevel(relaunchPath, false); err != nil {
				logger.Printf("warning: failed to set Medium integrity level on %s: %v", relaunchPath, err)
			} else {
				logger.Printf("applied Medium integrity level to %s", relaunchPath)
			}
		}
	}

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
