package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestUninstallerPreservationEdgeCases(t *testing.T) {
	tmp := t.TempDir()
	installDir := filepath.Join(tmp, "App")
	stagingDir := filepath.Join(tmp, "staging", "App")
	receiptPath := filepath.Join(tmp, "receipt.json")
	logPath := filepath.Join(tmp, "update.log")

	if err := os.MkdirAll(installDir, 0o755); err != nil {
		t.Fatal(err)
	}

	// 1. Multiple uninstallers with various casing
	uninstaller1 := filepath.Join(installDir, "Uninstall ZhiYuan.exe")
	uninstaller2 := filepath.Join(installDir, "uninstall-tool.EXE")
	uninstaller3 := filepath.Join(installDir, "UNINSTALL_LEGACY.Exe")
	notAnExe := filepath.Join(installDir, "uninstall-notes.txt")
	subDirExe := filepath.Join(installDir, "uninstall-folder.exe")

	if err := os.WriteFile(uninstaller1, []byte("payload-1"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(uninstaller2, []byte("payload-2"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(uninstaller3, []byte("payload-3"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(notAnExe, []byte("text-notes"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(subDirExe, 0o755); err != nil {
		t.Fatal(err)
	}

	// 2. scripts/uninstall-cleanup.ps1
	if err := os.MkdirAll(filepath.Join(installDir, "scripts"), 0o755); err != nil {
		t.Fatal(err)
	}
	cleanupPs1 := filepath.Join(installDir, "scripts", "uninstall-cleanup.ps1")
	if err := os.WriteFile(cleanupPs1, []byte("# powershell-cleanup-code"), 0o644); err != nil {
		t.Fatal(err)
	}

	// Create staging directory (without uninstaller or scripts dir)
	if err := os.MkdirAll(stagingDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(stagingDir, "app.exe"), []byte("new-app"), 0o755); err != nil {
		t.Fatal(err)
	}

	err := run(config{
		pid:           0,
		installDir:    installDir,
		stagingDir:    stagingDir,
		receiptPath:   receiptPath,
		logPath:       logPath,
		targetVersion: "3.0.0",
		attemptID:     "attempt-edge-uninstaller",
		skipRelaunch:  true,
		skipCodesign:  true,
		waitTimeout:   time.Second,
	})
	if err != nil {
		t.Fatalf("expected nil error, got %v", err)
	}

	// Verify all 3 uninstaller EXEs were preserved
	for _, expected := range []struct {
		name    string
		content string
	}{
		{"Uninstall ZhiYuan.exe", "payload-1"},
		{"uninstall-tool.EXE", "payload-2"},
		{"UNINSTALL_LEGACY.Exe", "payload-3"},
	} {
		p := filepath.Join(installDir, expected.name)
		content, err := os.ReadFile(p)
		if err != nil {
			t.Errorf("missing preserved uninstaller %s: %v", expected.name, err)
		} else if string(content) != expected.content {
			t.Errorf("unexpected content for %s: got %q, want %q", expected.name, string(content), expected.content)
		}
	}

	// Non-exe should NOT be copied into installDir if not in staging
	if _, err := os.Stat(filepath.Join(installDir, "uninstall-notes.txt")); !os.IsNotExist(err) {
		t.Errorf("expected uninstall-notes.txt to NOT be preserved, but it exists")
	}

	// Directory named uninstall-folder.exe should NOT be copied as a file
	if info, err := os.Stat(filepath.Join(installDir, "uninstall-folder.exe")); err == nil && !info.IsDir() {
		t.Errorf("directory uninstall-folder.exe was incorrectly copied as a file")
	}

	// Verify cleanup script was preserved
	preservedScript := filepath.Join(installDir, "scripts", "uninstall-cleanup.ps1")
	scriptContent, err := os.ReadFile(preservedScript)
	if err != nil {
		t.Fatalf("missing preserved scripts/uninstall-cleanup.ps1: %v", err)
	}
	if string(scriptContent) != "# powershell-cleanup-code" {
		t.Fatalf("unexpected content for scripts/uninstall-cleanup.ps1: got %q", string(scriptContent))
	}
}

func TestCopyDirectoryWithSymlinksAndNestedDirs(t *testing.T) {
	tmp := t.TempDir()
	src := filepath.Join(tmp, "source")
	dst := filepath.Join(tmp, "dest")

	if err := os.MkdirAll(filepath.Join(src, "sub1", "sub2"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(src, "file1.txt"), []byte("content1"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(src, "sub1", "sub2", "file2.txt"), []byte("content2"), 0o755); err != nil {
		t.Fatal(err)
	}

	// Symlink test
	symlinkPath := filepath.Join(src, "link_to_file1")
	if err := os.Symlink("file1.txt", symlinkPath); err != nil {
		t.Logf("skipping symlink creation on this platform: %v", err)
	}

	if err := copyDirectory(src, dst); err != nil {
		t.Fatalf("copyDirectory failed: %v", err)
	}

	// Verify files
	content1, err := os.ReadFile(filepath.Join(dst, "file1.txt"))
	if err != nil || string(content1) != "content1" {
		t.Fatalf("failed reading copied file1.txt: %v (content=%q)", err, string(content1))
	}
	content2, err := os.ReadFile(filepath.Join(dst, "sub1", "sub2", "file2.txt"))
	if err != nil || string(content2) != "content2" {
		t.Fatalf("failed reading copied sub1/sub2/file2.txt: %v (content=%q)", err, string(content2))
	}

	// Check symlink if created
	if _, err := os.Lstat(symlinkPath); err == nil {
		dstLink, err := os.Readlink(filepath.Join(dst, "link_to_file1"))
		if err != nil {
			t.Fatalf("failed reading copied symlink: %v", err)
		}
		if dstLink != "file1.txt" {
			t.Fatalf("unexpected symlink target: got %q, want 'file1.txt'", dstLink)
		}
	}
}

func TestRollbackDirectory(t *testing.T) {
	tmp := t.TempDir()
	installDir := filepath.Join(tmp, "App")
	backupDir := filepath.Join(tmp, "App.old.12345")
	logger := newFileLogger(filepath.Join(tmp, "test.log"))
	defer logger.Close()

	if err := os.MkdirAll(backupDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(backupDir, "original.txt"), []byte("backup-data"), 0o644); err != nil {
		t.Fatal(err)
	}

	// Rollback should move backupDir to installDir
	if err := rollbackDirectory(backupDir, installDir, logger); err != nil {
		t.Fatalf("rollbackDirectory failed: %v", err)
	}

	if _, err := os.Stat(backupDir); !os.IsNotExist(err) {
		t.Fatalf("expected backupDir to be gone after rollback")
	}

	data, err := os.ReadFile(filepath.Join(installDir, "original.txt"))
	if err != nil || string(data) != "backup-data" {
		t.Fatalf("expected original.txt in installDir: %v (data=%q)", err, string(data))
	}
}

func TestStagingDirIsFileNotDirectory(t *testing.T) {
	tmp := t.TempDir()
	installDir := filepath.Join(tmp, "App")
	stagingFile := filepath.Join(tmp, "not-a-dir")
	receiptPath := filepath.Join(tmp, "receipt.json")
	lockFilePath := filepath.Join(tmp, "lock.json")

	if err := os.MkdirAll(installDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(stagingFile, []byte("regular file"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(lockFilePath, []byte(`{"helperPid":123}`), 0o644); err != nil {
		t.Fatal(err)
	}

	err := run(config{
		pid:           0,
		installDir:    installDir,
		stagingDir:    stagingFile,
		receiptPath:   receiptPath,
		lockFile:      lockFilePath,
		targetVersion: "4.0.0",
		attemptID:     "attempt-file-staging",
		skipRelaunch:  true,
		skipCodesign:  true,
		waitTimeout:   time.Second,
	})
	if err == nil {
		t.Fatal("expected error when staging-dir is a file")
	}

	// Lock file must be cleaned up
	if _, err := os.Stat(lockFilePath); !os.IsNotExist(err) {
		t.Fatalf("lock file was not removed after staging failure: %v", err)
	}

	// Failed receipt must be written
	receiptBytes, err := os.ReadFile(receiptPath)
	if err != nil {
		t.Fatalf("failed reading receipt: %v", err)
	}
	var receipt installReceipt
	if err := json.Unmarshal(receiptBytes, &receipt); err != nil {
		t.Fatal(err)
	}
	if receipt.Status != "failed" || !strings.Contains(receipt.TargetVersion, "4.0.0") {
		t.Fatalf("unexpected receipt: %+v", receipt)
	}
}
