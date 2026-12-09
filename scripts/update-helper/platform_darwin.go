//go:build darwin

package main

import (
	"fmt"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
)

func isProcessAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	err := syscall.Kill(pid, 0)
	return err == nil || err == syscall.EPERM
}

func isDifferentVolume(path1, path2 string) bool {
	var stat1, stat2 syscall.Stat_t
	if err := syscall.Stat(path1, &stat1); err == nil {
		if err := syscall.Stat(path2, &stat2); err == nil {
			return stat1.Dev != stat2.Dev
		}
	}
	return false
}

func terminateProcessesInDirectory(dir string, logger *fileLogger) {
	if dir == "" {
		return
	}
	cleanDir := filepath.Clean(dir)
	cmd := exec.Command("pkill", "-9", "-f", cleanDir)
	if err := cmd.Run(); err == nil {
		logger.Printf("terminated residual processes in %s", cleanDir)
	}
}

func verifyStagedSignature(stagingDir string) error {
	if !strings.HasSuffix(stagingDir, ".app") {
		// Staged directory may be unpacked contents of the .app bundle (Contents/...).
		// Verify when codesign is available.
		if _, err := exec.LookPath("codesign"); err != nil {
			return nil
		}
	}
	cmd := exec.Command("codesign", "--verify", "--deep", "--strict", stagingDir)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("%w: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}

func preserveRuntimeLinks(_ string, _ string, _ *fileLogger) error {
	return nil
}

func postSwapHook(_ string, _ string, _ string, _ *fileLogger) error {
	return nil
}

func relaunchApp(relaunchPath string) error {
	return exec.Command("open", "-a", relaunchPath).Start()
}
