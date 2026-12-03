//go:build windows

package main

import (
	"fmt"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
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

func verifyStagedSignature(_ string) error {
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
