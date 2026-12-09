package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestRunSwapsDirectoryAndWritesSuccessReceipt(t *testing.T) {
	tmp := t.TempDir()
	installDir := filepath.Join(tmp, "App")
	stagingDir := filepath.Join(tmp, "staging", "App")
	receiptPath := filepath.Join(tmp, "receipt.json")
	handoffPath := filepath.Join(tmp, "handoff.started")
	lockFilePath := filepath.Join(tmp, "update-install-in-progress.json")
	logPath := filepath.Join(tmp, "update.log")

	if err := os.MkdirAll(installDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(installDir, "version.txt"), []byte("1.0.0"), 0o644); err != nil {
		t.Fatal(err)
	}

	// Create uninstaller files in installDir before swap (U-P0-1)
	if err := os.WriteFile(filepath.Join(installDir, "Uninstall ZhiYuan Agent.exe"), []byte("uninstaller-binary-payload"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(installDir, "scripts"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(installDir, "scripts", "uninstall-cleanup.ps1"), []byte("# cleanup-script"), 0o644); err != nil {
		t.Fatal(err)
	}

	// Create staged files (staged bundle does NOT contain uninstaller)
	if err := os.MkdirAll(stagingDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(stagingDir, "version.txt"), []byte("2.0.0"), 0o644); err != nil {
		t.Fatal(err)
	}

	// Create in-progress lock file before run
	if err := os.WriteFile(lockFilePath, []byte(`{"helperPid":9999}`), 0o644); err != nil {
		t.Fatal(err)
	}

	err := run(config{
		pid:           0,
		installDir:    installDir,
		stagingDir:    stagingDir,
		receiptPath:   receiptPath,
		handoffPath:   handoffPath,
		lockFile:      lockFilePath,
		logPath:       logPath,
		targetVersion: "2.0.0",
		attemptID:     "attempt-123",
		skipRelaunch:  true,
		skipCodesign:  true,
		waitTimeout:   time.Second,
	})
	if err != nil {
		t.Fatalf("expected nil error, got %v", err)
	}

	if _, err := os.Stat(handoffPath); err != nil {
		t.Fatalf("expected handoff file to exist: %v", err)
	}

	// Lock file must be cleaned up on completion (U-P0-4)
	if _, err := os.Stat(lockFilePath); !os.IsNotExist(err) {
		t.Fatalf("expected lock file to be removed, but it still exists: %v", err)
	}

	gotVersion, err := os.ReadFile(filepath.Join(installDir, "version.txt"))
	if err != nil {
		t.Fatal(err)
	}
	if string(gotVersion) != "2.0.0" {
		t.Fatalf("expected swapped content 2.0.0, got %q", string(gotVersion))
	}

	// Uninstaller files must be preserved in cleanInstall (U-P0-1)
	uninstallerPath := filepath.Join(installDir, "Uninstall ZhiYuan Agent.exe")
	if content, err := os.ReadFile(uninstallerPath); err != nil || string(content) != "uninstaller-binary-payload" {
		t.Fatalf("expected preserved uninstaller at %s, got %q (err=%v)", uninstallerPath, string(content), err)
	}
	cleanupPs1Path := filepath.Join(installDir, "scripts", "uninstall-cleanup.ps1")
	if content, err := os.ReadFile(cleanupPs1Path); err != nil || string(content) != "# cleanup-script" {
		t.Fatalf("expected preserved cleanup ps1 at %s, got %q (err=%v)", cleanupPs1Path, string(content), err)
	}

	rawReceipt, err := os.ReadFile(receiptPath)
	if err != nil {
		t.Fatal(err)
	}
	var receipt installReceipt
	if err := json.Unmarshal(rawReceipt, &receipt); err != nil {
		t.Fatal(err)
	}
	if receipt.Status != "succeeded" || receipt.TargetVersion != "2.0.0" || receipt.AttemptID != "attempt-123" {
		t.Fatalf("unexpected receipt: %+v", receipt)
	}
}

func TestRunFailureWritesFailedReceiptAndKeepsOriginal(t *testing.T) {
	tmp := t.TempDir()
	installDir := filepath.Join(tmp, "App")
	missingStaging := filepath.Join(tmp, "does-not-exist")
	receiptPath := filepath.Join(tmp, "receipt.json")
	lockFilePath := filepath.Join(tmp, "update-install-in-progress.json")

	if err := os.MkdirAll(installDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(installDir, "version.txt"), []byte("1.0.0"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(lockFilePath, []byte(`{"helperPid":9999}`), 0o644); err != nil {
		t.Fatal(err)
	}

	err := run(config{
		pid:           0,
		installDir:    installDir,
		stagingDir:    missingStaging,
		receiptPath:   receiptPath,
		lockFile:      lockFilePath,
		targetVersion: "2.0.0",
		attemptID:     "attempt-fail",
		skipRelaunch:  true,
		skipCodesign:  true,
		waitTimeout:   time.Second,
	})
	if err == nil {
		t.Fatal("expected error for missing staging dir")
	}

	// Lock file must still be cleaned up on failure
	if _, err := os.Stat(lockFilePath); !os.IsNotExist(err) {
		t.Fatalf("expected lock file to be removed on failure, but it still exists: %v", err)
	}

	gotVersion, readErr := os.ReadFile(filepath.Join(installDir, "version.txt"))
	if readErr != nil || string(gotVersion) != "1.0.0" {
		t.Fatalf("expected original install preserved, got %q (err=%v)", string(gotVersion), readErr)
	}

	rawReceipt, err := os.ReadFile(receiptPath)
	if err != nil {
		t.Fatal(err)
	}
	var receipt installReceipt
	if err := json.Unmarshal(rawReceipt, &receipt); err != nil {
		t.Fatal(err)
	}
	if receipt.Status != "failed" || receipt.Detail == nil || *receipt.Detail == "" {
		t.Fatalf("unexpected failure receipt: %+v", receipt)
	}
}

func symlinkJunctionOps() runtimeJunctionOps {
	return runtimeJunctionOps{
		isJunction: func(p string) (bool, error) {
			info, err := os.Lstat(p)
			if err != nil {
				return false, err
			}
			return info.Mode()&os.ModeSymlink != 0, nil
		},
		readTarget: os.Readlink,
		createJunction: func(linkPath, targetPath string) error {
			return os.Symlink(targetPath, linkPath)
		},
	}
}

func TestPreserveResourceJunctionsDuringSwap(t *testing.T) {
	tmp := t.TempDir()
	runtimesRoot := filepath.Join(tmp, "runtimes")
	pythonTarget := filepath.Join(runtimesRoot, "python", "current", "python-win")
	skillsTarget := filepath.Join(runtimesRoot, "skills", "current", "SKILLs")
	channelTarget := filepath.Join(runtimesRoot, "channel", "current", "channel-runtime")
	for _, dir := range []string{pythonTarget, skillsTarget, channelTarget} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(pythonTarget, "python.exe"), []byte("py-bin"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(skillsTarget, "skills.config.json"), []byte("{}"), 0o644); err != nil {
		t.Fatal(err)
	}

	installDir := filepath.Join(tmp, "App")
	installResources := filepath.Join(installDir, "resources")
	if err := os.MkdirAll(filepath.Join(installResources, "regular-dir"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(installDir, "version.txt"), []byte("1.0.0"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(pythonTarget, filepath.Join(installResources, "python-win")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(skillsTarget, filepath.Join(installResources, "SKILLs")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(channelTarget, filepath.Join(installResources, "channel-runtime")); err != nil {
		t.Fatal(err)
	}
	// Dangling junction whose entry is newly bundled in staging: must be skipped via os.Lstat(dstPath) before target checks.
	if err := os.Symlink(filepath.Join(runtimesRoot, "removed-old-target"), filepath.Join(installResources, "mcps")); err != nil {
		t.Fatal(err)
	}

	stagingDir := filepath.Join(tmp, "staging", "App")
	stagingChannel := filepath.Join(stagingDir, "resources", "channel-runtime")
	stagingMcps := filepath.Join(stagingDir, "resources", "mcps")
	for _, dir := range []string{stagingChannel, stagingMcps} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(stagingDir, "version.txt"), []byte("2.0.0"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(stagingChannel, "bundled.txt"), []byte("v2-bundled"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(stagingMcps, "bundled-mcp.txt"), []byte("v2-mcp"), 0o644); err != nil {
		t.Fatal(err)
	}

	origHook := preserveRuntimeLinksHook
	t.Cleanup(func() { preserveRuntimeLinksHook = origHook })
	preserveRuntimeLinksHook = func(backupDir, dstDir string, logger *fileLogger) error {
		return preserveResourceJunctions(backupDir, dstDir, symlinkJunctionOps(), logger)
	}

	receiptPath := filepath.Join(tmp, "receipt.json")
	err := run(config{
		pid:           0,
		installDir:    installDir,
		stagingDir:    stagingDir,
		receiptPath:   receiptPath,
		targetVersion: "2.0.0",
		attemptID:     "attempt-junctions",
		skipRelaunch:  true,
		skipCodesign:  true,
		waitTimeout:   time.Second,
	})
	if err != nil {
		t.Fatalf("expected nil error, got %v", err)
	}

	for name, expectedTarget := range map[string]string{
		"python-win": pythonTarget,
		"SKILLs":     skillsTarget,
	} {
		linkPath := filepath.Join(installDir, "resources", name)
		gotTarget, err := os.Readlink(linkPath)
		if err != nil {
			t.Fatalf("expected preserved link %s: %v", name, err)
		}
		if gotTarget != expectedTarget {
			t.Fatalf("link %s target mismatch: got %q, want %q", name, gotTarget, expectedTarget)
		}
	}

	// Verify runtime target files survived backupDir cleanup.
	if data, err := os.ReadFile(filepath.Join(installDir, "resources", "python-win", "python.exe")); err != nil || string(data) != "py-bin" {
		t.Fatalf("expected python runtime target intact, got %q (err=%v)", string(data), err)
	}
	// Verify already-present staged resources were not overwritten by backup links (including dangling backup link).
	if data, err := os.ReadFile(filepath.Join(installDir, "resources", "channel-runtime", "bundled.txt")); err != nil || string(data) != "v2-bundled" {
		t.Fatalf("expected staged channel-runtime preserved, got %q (err=%v)", string(data), err)
	}
	if data, err := os.ReadFile(filepath.Join(installDir, "resources", "mcps", "bundled-mcp.txt")); err != nil || string(data) != "v2-mcp" {
		t.Fatalf("expected staged mcps preserved, got %q (err=%v)", string(data), err)
	}
	// Verify non-junction directories from backup were not copied.
	if _, err := os.Lstat(filepath.Join(installDir, "resources", "regular-dir")); !os.IsNotExist(err) {
		t.Fatalf("expected non-junction backup dir not to be copied, err=%v", err)
	}
}

func TestSwapRollsBackWhenRuntimeJunctionTargetMissing(t *testing.T) {
	tmp := t.TempDir()
	installDir := filepath.Join(tmp, "App")
	installResources := filepath.Join(installDir, "resources")
	if err := os.MkdirAll(installResources, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(installDir, "version.txt"), []byte("1.0.0"), 0o644); err != nil {
		t.Fatal(err)
	}
	missingTarget := filepath.Join(tmp, "runtimes", "missing")
	if err := os.Symlink(missingTarget, filepath.Join(installResources, "python-win")); err != nil {
		t.Fatal(err)
	}

	stagingDir := filepath.Join(tmp, "staging", "App")
	if err := os.MkdirAll(filepath.Join(stagingDir, "resources"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(stagingDir, "version.txt"), []byte("2.0.0"), 0o644); err != nil {
		t.Fatal(err)
	}

	origHook := preserveRuntimeLinksHook
	t.Cleanup(func() { preserveRuntimeLinksHook = origHook })
	preserveRuntimeLinksHook = func(backupDir, dstDir string, logger *fileLogger) error {
		return preserveResourceJunctions(backupDir, dstDir, symlinkJunctionOps(), logger)
	}

	receiptPath := filepath.Join(tmp, "receipt.json")
	lockFilePath := filepath.Join(tmp, "update-install-in-progress.json")
	if err := os.WriteFile(lockFilePath, []byte(`{"helperPid":9999}`), 0o644); err != nil {
		t.Fatal(err)
	}

	err := run(config{
		pid:           0,
		installDir:    installDir,
		stagingDir:    stagingDir,
		receiptPath:   receiptPath,
		lockFile:      lockFilePath,
		targetVersion: "2.0.0",
		attemptID:     "attempt-missing-target",
		skipRelaunch:  true,
		skipCodesign:  true,
		waitTimeout:   time.Second,
	})
	if err == nil || !strings.Contains(err.Error(), "rolled back cleanly") {
		t.Fatalf("expected rollback error, got %v", err)
	}

	if _, err := os.Stat(lockFilePath); !os.IsNotExist(err) {
		t.Fatalf("expected lock file removed after rollback, err=%v", err)
	}

	gotVersion, readErr := os.ReadFile(filepath.Join(installDir, "version.txt"))
	if readErr != nil || string(gotVersion) != "1.0.0" {
		t.Fatalf("expected original v1 restored, got %q (err=%v)", string(gotVersion), readErr)
	}
	if _, err := os.Lstat(filepath.Join(installDir, "resources", "python-win")); err != nil {
		t.Fatalf("expected original link restored on rollback: %v", err)
	}

	rawReceipt, err := os.ReadFile(receiptPath)
	if err != nil {
		t.Fatal(err)
	}
	var receipt installReceipt
	if err := json.Unmarshal(rawReceipt, &receipt); err != nil {
		t.Fatal(err)
	}
	if receipt.Status != "failed" || receipt.Detail == nil || !strings.Contains(*receipt.Detail, "rolled back cleanly") {
		t.Fatalf("unexpected rollback receipt: %+v", receipt)
	}
}

func TestSwapRollsBackWhenRuntimeJunctionCreationFails(t *testing.T) {
	tmp := t.TempDir()
	targetA := filepath.Join(tmp, "runtimes", "a")
	targetB := filepath.Join(tmp, "runtimes", "b")
	for _, dir := range []string{targetA, targetB} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "keep.txt"), []byte("intact"), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	installDir := filepath.Join(tmp, "App")
	installResources := filepath.Join(installDir, "resources")
	if err := os.MkdirAll(installResources, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(installDir, "version.txt"), []byte("1.0.0"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(targetA, filepath.Join(installResources, "a-runtime")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(targetB, filepath.Join(installResources, "b-runtime")); err != nil {
		t.Fatal(err)
	}

	stagingDir := filepath.Join(tmp, "staging", "App")
	if err := os.MkdirAll(filepath.Join(stagingDir, "resources"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(stagingDir, "version.txt"), []byte("2.0.0"), 0o644); err != nil {
		t.Fatal(err)
	}

	ops := symlinkJunctionOps()
	calls := 0
	ops.createJunction = func(linkPath, targetPath string) error {
		calls++
		if calls == 2 {
			return errors.New("simulated mklink failure")
		}
		return os.Symlink(targetPath, linkPath)
	}

	origHook := preserveRuntimeLinksHook
	t.Cleanup(func() { preserveRuntimeLinksHook = origHook })
	preserveRuntimeLinksHook = func(backupDir, dstDir string, logger *fileLogger) error {
		return preserveResourceJunctions(backupDir, dstDir, ops, logger)
	}

	receiptPath := filepath.Join(tmp, "receipt.json")
	err := run(config{
		pid:           0,
		installDir:    installDir,
		stagingDir:    stagingDir,
		receiptPath:   receiptPath,
		targetVersion: "2.0.0",
		attemptID:     "attempt-create-fail",
		skipRelaunch:  true,
		skipCodesign:  true,
		waitTimeout:   time.Second,
	})
	if err == nil || !strings.Contains(err.Error(), "rolled back cleanly") {
		t.Fatalf("expected rollback error, got %v", err)
	}

	gotVersion, readErr := os.ReadFile(filepath.Join(installDir, "version.txt"))
	if readErr != nil || string(gotVersion) != "1.0.0" {
		t.Fatalf("expected original v1 restored, got %q (err=%v)", string(gotVersion), readErr)
	}
	// Ensure external runtime targets were never touched when cleaning up failedDir.
	for _, dir := range []string{targetA, targetB} {
		if data, err := os.ReadFile(filepath.Join(dir, "keep.txt")); err != nil || string(data) != "intact" {
			t.Fatalf("expected runtime target %s intact after rollback cleanup, got %q (err=%v)", dir, string(data), err)
		}
	}
}
