package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

type config struct {
	pid           int
	installDir    string
	stagingDir    string
	relaunchPath  string
	receiptPath   string
	handoffPath   string
	lockFile      string
	logPath       string
	targetVersion string
	attemptID     string
	skipRelaunch  bool
	skipCodesign  bool
	waitTimeout   time.Duration
}

type installReceipt struct {
	SchemaVersion int     `json:"schemaVersion"`
	AttemptID     string  `json:"attemptId"`
	TargetVersion string  `json:"targetVersion"`
	Status        string  `json:"status"`
	Detail        *string `json:"detail"`
	RecordedAt    int64   `json:"recordedAt"`
}

func main() {
	cfg := parseFlags()
	if err := run(cfg); err != nil {
		fmt.Fprintf(os.Stderr, "update-helper error: %v\n", err)
		os.Exit(1)
	}
}

func parseFlags() config {
	var cfg config
	flag.IntVar(&cfg.pid, "pid", 0, "Parent application PID to wait for")
	flag.StringVar(&cfg.installDir, "install-dir", "", "Existing installation directory to replace")
	flag.StringVar(&cfg.stagingDir, "staging-dir", "", "Staged new application directory")
	flag.StringVar(&cfg.relaunchPath, "relaunch-path", "", "Executable or .app bundle path to relaunch")
	flag.StringVar(&cfg.receiptPath, "receipt-path", "", "Path for the atomic JSON install receipt")
	flag.StringVar(&cfg.handoffPath, "handoff-path", "", "Marker file written as soon as the helper starts")
	flag.StringVar(&cfg.lockFile, "lock-file", "", "Path to update-install-in-progress.json to clean up upon completion")
	flag.StringVar(&cfg.logPath, "log-path", "", "Log file path")
	flag.StringVar(&cfg.targetVersion, "target-version", "", "Target SemVer version")
	flag.StringVar(&cfg.attemptID, "attempt-id", "", "Attempt UUID for the install receipt")
	flag.BoolVar(&cfg.skipRelaunch, "skip-relaunch", false, "Skip relaunching the application (for tests)")
	flag.BoolVar(&cfg.skipCodesign, "skip-codesign", false, "Skip codesign verification (for tests)")
	flag.DurationVar(&cfg.waitTimeout, "wait-timeout", 120*time.Second, "Maximum duration to wait for parent PID exit")
	flag.Parse()
	return cfg
}

func run(cfg config) error {
	logger := newFileLogger(cfg.logPath)
	defer logger.Close()

	defer func() {
		if cfg.lockFile != "" {
			if err := os.Remove(cfg.lockFile); err != nil && !os.IsNotExist(err) {
				logger.Printf("warning: failed to remove lock file %s: %v", cfg.lockFile, err)
			} else {
				logger.Printf("cleaned up lock file: %s", cfg.lockFile)
			}
		}
	}()

	if cfg.handoffPath != "" {
		if err := os.WriteFile(cfg.handoffPath, []byte("started"), 0o644); err != nil {
			logger.Printf("failed to write handoff marker: %v", err)
			return err
		}
	}
	logger.Printf("update helper started (pid=%d, targetVersion=%s, os=%s)", cfg.pid, cfg.targetVersion, runtime.GOOS)

	var swapErr error
	if cfg.installDir == "" || cfg.stagingDir == "" {
		swapErr = errors.New("install-dir and staging-dir are required")
	} else {
		if cfg.pid > 0 {
			logger.Printf("waiting for parent process %d to exit", cfg.pid)
			if err := waitForProcessExit(cfg.pid, cfg.waitTimeout); err != nil {
				logger.Printf("warning: wait for parent pid %d ended with: %v", cfg.pid, err)
			}
		}

		if !cfg.skipCodesign {
			if err := verifyStagedSignature(cfg.stagingDir); err != nil {
				swapErr = fmt.Errorf("staged bundle signature verification failed: %w", err)
			}
		}

		if swapErr == nil {
			logger.Printf("cleaning up residual processes under %s", cfg.installDir)
			terminateProcessesInDirectory(cfg.installDir, logger)

			logger.Printf("swapping %s -> %s", cfg.stagingDir, cfg.installDir)
			swapErr = swapDirectories(cfg.installDir, cfg.stagingDir, logger)
		}

		if swapErr == nil {
			if err := postSwapHook(cfg.installDir, cfg.relaunchPath, cfg.targetVersion, logger); err != nil {
				logger.Printf("warning: post-swap hook failed: %v", err)
			}
		}
	}

	if swapErr != nil {
		logger.Printf("ERROR: %v", swapErr)
		detail := swapErr.Error()
		if err := writeReceipt(cfg.receiptPath, installReceipt{
			SchemaVersion: 1,
			AttemptID:     cfg.attemptID,
			TargetVersion: cfg.targetVersion,
			Status:        "failed",
			Detail:        &detail,
			RecordedAt:    time.Now().UnixMilli(),
		}); err != nil {
			logger.Printf("warning: failed to write failure receipt: %v", err)
		}
	} else {
		logger.Printf("directory swap succeeded for version %s", cfg.targetVersion)
		if err := writeReceipt(cfg.receiptPath, installReceipt{
			SchemaVersion: 1,
			AttemptID:     cfg.attemptID,
			TargetVersion: cfg.targetVersion,
			Status:        "succeeded",
			Detail:        nil,
			RecordedAt:    time.Now().UnixMilli(),
		}); err != nil {
			logger.Printf("warning: failed to write success receipt: %v", err)
		}
	}

	if !cfg.skipRelaunch && cfg.relaunchPath != "" {
		if err := relaunchApp(cfg.relaunchPath); err != nil {
			logger.Printf("warning: failed to relaunch %s: %v", cfg.relaunchPath, err)
		} else {
			logger.Printf("relaunched application: %s", cfg.relaunchPath)
		}
	}

	return swapErr
}

func swapDirectories(installDir, stagingDir string, logger *fileLogger) error {
	cleanInstall := filepath.Clean(installDir)
	cleanStaging := filepath.Clean(stagingDir)

	info, err := os.Stat(cleanStaging)
	if err != nil || !info.IsDir() {
		return fmt.Errorf("staging directory is invalid: %s", cleanStaging)
	}

	parent := filepath.Dir(cleanInstall)
	base := filepath.Base(cleanInstall)
	stamp := time.Now().UnixNano()
	backupDir := filepath.Join(parent, fmt.Sprintf("%s.old.%d", base, stamp))

	// Safe cross-device move:
	// If staging and install are on different volumes, copy staging to a temporary incoming directory
	// on the destination volume FIRST, before detaching the existing installation directory!
	sourceToSwap := cleanStaging
	isCrossVolume := isDifferentVolume(cleanStaging, cleanInstall)
	var crossVolumeTmp string
	if isCrossVolume {
		crossVolumeTmp = filepath.Join(parent, fmt.Sprintf(".%s.incoming.%d", base, stamp))
		logger.Printf("cross-volume staging detected; copying %s to %s first", cleanStaging, crossVolumeTmp)
		if err := copyDirectory(cleanStaging, crossVolumeTmp); err != nil {
			_ = os.RemoveAll(crossVolumeTmp)
			return fmt.Errorf("failed cross-volume staging copy: %w", err)
		}
		sourceToSwap = crossVolumeTmp
	}

	// Move current install out of the way (retry up to 30 times with 500ms intervals for Windows AV/handle release).
	var moveOldErr error
	for attempt := 0; attempt < 30; attempt++ {
		moveOldErr = os.Rename(cleanInstall, backupDir)
		if moveOldErr == nil {
			break
		}
		time.Sleep(500 * time.Millisecond)
	}
	if moveOldErr != nil {
		if crossVolumeTmp != "" {
			_ = os.RemoveAll(crossVolumeTmp)
		}
		return fmt.Errorf("unable to move current installation to backup: %w", moveOldErr)
	}

	// Move staged directory (or sibling incoming dir) into place.
	if err := moveDirectory(sourceToSwap, cleanInstall); err != nil {
		logger.Printf("move into place failed (%v); rolling back from %s", err, backupDir)
		if rbErr := rollbackDirectory(backupDir, cleanInstall, logger); rbErr != nil {
			return fmt.Errorf("swap failed (%v) and rollback failed (%v)", err, rbErr)
		}
		if crossVolumeTmp != "" {
			_ = os.RemoveAll(crossVolumeTmp)
		}
		return fmt.Errorf("swap failed (rolled back cleanly): %w", err)
	}

	// Preserve runtime directory junctions from backupDir before deleting it.
	if err := preserveRuntimeLinksHook(backupDir, cleanInstall, logger); err != nil {
		logger.Printf("runtime link preservation failed (%v); rolling back from %s", err, backupDir)
		failedDir := filepath.Join(parent, fmt.Sprintf("%s.failed.%d", base, time.Now().UnixNano()))
		var mvErr error
		for attempt := 0; attempt < 30; attempt++ {
			mvErr = os.Rename(cleanInstall, failedDir)
			if mvErr == nil {
				break
			}
			time.Sleep(500 * time.Millisecond)
		}
		if mvErr != nil {
			return fmt.Errorf("runtime link preservation failed (%v) and moving failed install aside failed (%v)", err, mvErr)
		}
		if rbErr := rollbackDirectory(backupDir, cleanInstall, logger); rbErr != nil {
			return fmt.Errorf("runtime link preservation failed (%v) and rollback failed (%v)", err, rbErr)
		}
		// Go's os.RemoveAll removes Windows NTFS mount points via RemoveDirectory without recursing into external targets.
		_ = os.RemoveAll(failedDir)
		return fmt.Errorf("runtime link preservation failed (rolled back cleanly): %w", err)
	}

	// Clean up original staging directory if cross-volume temporary copy was used
	if isCrossVolume {
		_ = os.RemoveAll(cleanStaging)
	}

	// Preserve uninstaller files from backup directory before removing it (U-P0-1)
	preserveUninstaller(backupDir, cleanInstall, logger)

	// Best-effort cleanup of the backup directory. On Windows, Go's os.RemoveAll removes
	// NTFS mount points (IO_REPARSE_TAG_MOUNT_POINT) directly via RemoveDirectory
	// without recursing into external runtime targets.
	if err := os.RemoveAll(backupDir); err != nil {
		logger.Printf("warning: could not remove backup directory %s: %v", backupDir, err)
	}
	return nil
}

type runtimeJunctionOps struct {
	isJunction     func(path string) (bool, error)
	readTarget     func(path string) (string, error)
	createJunction func(linkPath, targetPath string) error
}

// preserveRuntimeLinksHook allows tests to exercise junction preservation and rollback on any OS.
var preserveRuntimeLinksHook = preserveRuntimeLinks

func preserveResourceJunctions(backupDir, installDir string, ops runtimeJunctionOps, logger *fileLogger) error {
	backupResources := filepath.Join(backupDir, "resources")
	entries, err := os.ReadDir(backupResources)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return fmt.Errorf("read backup resources %s: %w", backupResources, err)
	}

	installResources := filepath.Join(installDir, "resources")
	for _, entry := range entries {
		srcPath := filepath.Join(backupResources, entry.Name())
		isJunc, err := ops.isJunction(srcPath)
		if err != nil {
			return fmt.Errorf("inspect %s: %w", srcPath, err)
		}
		if !isJunc {
			continue
		}

		dstPath := filepath.Join(installResources, entry.Name())
		if _, err := os.Lstat(dstPath); err == nil {
			logger.Printf("resource entry already present in new installation, skipping junction: %s", entry.Name())
			continue
		} else if !os.IsNotExist(err) {
			return fmt.Errorf("stat destination resource %s: %w", dstPath, err)
		}

		target, err := ops.readTarget(srcPath)
		if err != nil {
			return fmt.Errorf("read junction target %s: %w", srcPath, err)
		}
		if !filepath.IsAbs(target) {
			target = filepath.Clean(filepath.Join(filepath.Dir(srcPath), target))
		}
		targetInfo, err := os.Stat(target)
		if err != nil {
			return fmt.Errorf("runtime junction target missing for %s -> %s: %w", entry.Name(), target, err)
		}
		if !targetInfo.IsDir() {
			return fmt.Errorf("runtime junction target is not a directory for %s -> %s", entry.Name(), target)
		}

		if err := os.MkdirAll(installResources, 0o755); err != nil {
			return fmt.Errorf("create install resources dir %s: %w", installResources, err)
		}
		if err := ops.createJunction(dstPath, target); err != nil {
			return fmt.Errorf("recreate runtime junction %s -> %s: %w", dstPath, target, err)
		}
		logger.Printf("preserved runtime junction %s -> %s", dstPath, target)
	}
	return nil
}

func rollbackDirectory(backupDir, installDir string, logger *fileLogger) error {
	var rbErr error
	for attempt := 0; attempt < 30; attempt++ {
		rbErr = os.Rename(backupDir, installDir)
		if rbErr == nil {
			logger.Printf("successfully rolled back installation from backup directory on attempt %d", attempt+1)
			return nil
		}
		time.Sleep(500 * time.Millisecond)
	}
	return fmt.Errorf("rollback failed after 30 attempts: %w", rbErr)
}

func preserveUninstaller(backupDir, cleanInstall string, logger *fileLogger) {
	entries, err := os.ReadDir(backupDir)
	if err != nil {
		logger.Printf("warning: cannot read backup directory for uninstaller preservation: %v", err)
		return
	}

	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		name := entry.Name()
		lower := strings.ToLower(name)
		if strings.HasPrefix(lower, "uninstall") && strings.HasSuffix(lower, ".exe") {
			src := filepath.Join(backupDir, name)
			dst := filepath.Join(cleanInstall, name)
			if _, statErr := os.Stat(dst); statErr == nil {
				logger.Printf("uninstaller already present in new installation, skipping backup copy: %s", name)
				continue
			}
			if err := copyFile(src, dst, 0o755); err != nil {
				logger.Printf("warning: failed to preserve uninstaller %s: %v", name, err)
			} else {
				logger.Printf("preserved uninstaller: %s", name)
			}
		}
	}

	// Also preserve scripts/uninstall-cleanup.ps1 when absent from the staged payload
	backupPs1 := filepath.Join(backupDir, "scripts", "uninstall-cleanup.ps1")
	if info, err := os.Stat(backupPs1); err == nil && !info.IsDir() {
		dstScriptsDir := filepath.Join(cleanInstall, "scripts")
		dstPs1 := filepath.Join(dstScriptsDir, "uninstall-cleanup.ps1")
		if _, statErr := os.Stat(dstPs1); statErr == nil {
			logger.Printf("uninstall script already present in new installation, skipping backup copy: %s", dstPs1)
			return
		}
		if err := os.MkdirAll(dstScriptsDir, 0o755); err == nil {
			if err := copyFile(backupPs1, dstPs1, 0o644); err != nil {
				logger.Printf("warning: failed to preserve %s: %v", backupPs1, err)
			} else {
				logger.Printf("preserved uninstall script: %s", dstPs1)
			}
		}
	}
}

func moveDirectory(src, dst string) error {
	if err := os.Rename(src, dst); err == nil {
		return nil
	}
	// Cross-device fallback: copy into a sibling temp dir on dst's volume, then atomically rename.
	parent := filepath.Dir(dst)
	tmpDst := filepath.Join(parent, fmt.Sprintf(".%s.incoming.%d", filepath.Base(dst), time.Now().UnixNano()))
	if err := copyDirectory(src, tmpDst); err != nil {
		_ = os.RemoveAll(tmpDst)
		return err
	}
	if err := os.Rename(tmpDst, dst); err != nil {
		_ = os.RemoveAll(tmpDst)
		return err
	}
	_ = os.RemoveAll(src)
	return nil
}

func copyDirectory(src, dst string) error {
	srcInfo, err := os.Lstat(src)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dst, srcInfo.Mode().Perm()); err != nil {
		return err
	}
	entries, err := os.ReadDir(src)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		srcPath := filepath.Join(src, entry.Name())
		dstPath := filepath.Join(dst, entry.Name())
		info, err := os.Lstat(srcPath)
		if err != nil {
			return err
		}
		mode := info.Mode()
		switch {
		case mode&os.ModeSymlink != 0:
			linkTarget, err := os.Readlink(srcPath)
			if err != nil {
				return err
			}
			if err := os.Symlink(linkTarget, dstPath); err != nil {
				return err
			}
		case info.IsDir():
			if err := copyDirectory(srcPath, dstPath); err != nil {
				return err
			}
		default:
			if err := copyFile(srcPath, dstPath, mode.Perm()); err != nil {
				return err
			}
		}
	}
	return nil
}

func copyFile(src, dst string, perm os.FileMode) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()

	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, perm)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		return err
	}
	return out.Close()
}

func writeReceipt(receiptPath string, receipt installReceipt) error {
	if receiptPath == "" {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(receiptPath), 0o755); err != nil {
		return err
	}
	data, err := json.Marshal(receipt)
	if err != nil {
		return err
	}
	tmpPath := receiptPath + ".tmp"
	if err := os.WriteFile(tmpPath, data, 0o644); err != nil {
		return err
	}
	return os.Rename(tmpPath, receiptPath)
}

func waitForProcessExit(pid int, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if !isProcessAlive(pid) {
			return nil
		}
		time.Sleep(150 * time.Millisecond)
	}
	return fmt.Errorf("timed out waiting for process %d after %s", pid, timeout)
}

type fileLogger struct {
	file *os.File
}

func newFileLogger(logPath string) *fileLogger {
	if logPath == "" {
		return &fileLogger{}
	}
	_ = os.MkdirAll(filepath.Dir(logPath), 0o755)
	f, err := os.OpenFile(logPath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return &fileLogger{}
	}
	return &fileLogger{file: f}
}

func (l *fileLogger) Printf(format string, args ...any) {
	if l.file == nil {
		return
	}
	ts := time.Now().Format("2006-01-02 15:04:05.000")
	_, _ = fmt.Fprintf(l.file, "[%s] %s\n", ts, fmt.Sprintf(format, args...))
}

func (l *fileLogger) Close() {
	if l.file != nil {
		_ = l.file.Close()
	}
}
