//go:build darwin

package main

import (
	"fmt"
	"os/exec"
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

func postSwapHook(_ string, _ string, _ *fileLogger) error {
	return nil
}

func relaunchApp(relaunchPath string) error {
	return exec.Command("open", "-a", relaunchPath).Start()
}
