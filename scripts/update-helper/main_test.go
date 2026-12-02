package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestRunSwapsDirectoryAndWritesSuccessReceipt(t *testing.T) {
	tmp := t.TempDir()
	installDir := filepath.Join(tmp, "App")
	stagingDir := filepath.Join(tmp, "staging", "App")
	receiptPath := filepath.Join(tmp, "receipt.json")
	handoffPath := filepath.Join(tmp, "handoff.started")
	logPath := filepath.Join(tmp, "update.log")

	if err := os.MkdirAll(installDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(installDir, "version.txt"), []byte("1.0.0"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(stagingDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(stagingDir, "version.txt"), []byte("2.0.0"), 0o644); err != nil {
		t.Fatal(err)
	}

	err := run(config{
		pid:           0,
		installDir:    installDir,
		stagingDir:    stagingDir,
		receiptPath:   receiptPath,
		handoffPath:   handoffPath,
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

	gotVersion, err := os.ReadFile(filepath.Join(installDir, "version.txt"))
	if err != nil {
		t.Fatal(err)
	}
	if string(gotVersion) != "2.0.0" {
		t.Fatalf("expected swapped content 2.0.0, got %q", string(gotVersion))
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

	if err := os.MkdirAll(installDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(installDir, "version.txt"), []byte("1.0.0"), 0o644); err != nil {
		t.Fatal(err)
	}

	err := run(config{
		pid:           0,
		installDir:    installDir,
		stagingDir:    missingStaging,
		receiptPath:   receiptPath,
		targetVersion: "2.0.0",
		attemptID:     "attempt-fail",
		skipRelaunch:  true,
		skipCodesign:  true,
		waitTimeout:   time.Second,
	})
	if err == nil {
		t.Fatal("expected error for missing staging dir")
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
