using System.Text.Json;

namespace ZhiYuan.Setup.Shell;

/// <summary>Owns only the application directory. A durable sibling journal
/// makes a killed upgrade recoverable without reading or deleting user data.</summary>
internal sealed class InstallDirectoryTransaction
{
    private readonly string installDir;
    private readonly string journalPath;
    private readonly string? appDataRoot;
    private TransactionState? state;

    internal sealed record TransactionState(string InstallDir, string? BackupDir, bool Committed);

    public InstallDirectoryTransaction(string installDir, string? appDataRoot = null)
    {
        this.installDir = Path.TrimEndingDirectorySeparator(Path.GetFullPath(installDir));
        journalPath = this.installDir + ".setup-state.json";
        this.appDataRoot = appDataRoot is null ? null : Path.TrimEndingDirectorySeparator(Path.GetFullPath(appDataRoot));
    }

    private string? GetLegacyStateFilePath()
    {
        if (appDataRoot is not null)
        {
            return Path.Combine(appDataRoot, "old-install-path.txt");
        }
        var appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        if (!string.IsNullOrEmpty(appData))
        {
            return Path.Combine(appData, InstallerProduct.AppDataDirectoryName, "old-install-path.txt");
        }
        return null;
    }

    public bool HasPendingState
    {
        get
        {
            if (File.Exists(journalPath)) return true;
            var legacyFile = GetLegacyStateFilePath();
            if (legacyFile is not null && File.Exists(legacyFile))
            {
                try
                {
                    var backup = File.ReadAllText(legacyFile).Trim();
                    var expectedPrefix = installDir + ".old.";
                    if (backup.StartsWith(expectedPrefix, StringComparison.OrdinalIgnoreCase) &&
                        Guid.TryParseExact(backup[expectedPrefix.Length..], "n", out _) &&
                        Directory.Exists(backup))
                    {
                        return true;
                    }
                }
                catch { }
            }
            return false;
        }
    }
    public bool IsCommitted => ReadState()?.Committed == true;
    public string? BackupDir => state?.BackupDir;

    public void ValidateOwnership(bool requireInstalled = false)
    {
        // Reading a journal validates its directory binding without mutation.
        // It also permits an interrupted partial extraction to be recovered.
        if (!requireInstalled && ReadState() is not null) return;
        if (!requireInstalled) CheckProgramFilesWritePermission(installDir);
        if (requireInstalled || (Directory.Exists(installDir) && Directory.EnumerateFileSystemEntries(installDir).Any()))
            ValidatePhysicalInstallation(installDir);
    }

    private static void ValidatePhysicalInstallation(string directory)
    {
        var resources = Path.Combine(directory, "resources");
        foreach (var path in new[] { directory, resources, Path.Combine(directory, InstallerEngine.AppExeName),
            Path.Combine(resources, "app.asar") })
        {
            var isDirectory = path == directory || path == resources;
            if ((isDirectory ? !Directory.Exists(path) : !File.Exists(path)) ||
                (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
                throw new EngineException("所选目录包含其他文件或链接，请选择空目录或已有的知远安装目录。");
        }
    }

    public void Begin(CancellationToken cancellationToken = default)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (HasPendingState) throw new EngineException("上次安装尚未恢复，请重试安装。");
        ValidateOwnership();
        var exists = Directory.Exists(installDir);
        var backup = exists ? installDir + ".old." + Guid.NewGuid().ToString("n") : null;
        state = new TransactionState(installDir, backup, false);
        WriteState(); // Persist before the rename so a crash never loses the old tree.
        if (backup is not null) MoveDirectory(installDir, backup, cancellationToken);
    }

    public void MarkCommitted()
    {
        state = (state ?? throw new InvalidOperationException("No install transaction")) with { Committed = true };
        WriteState();
    }

    public void Finish()
    {
        if (File.Exists(journalPath)) File.Delete(journalPath);
        var legacyFile = GetLegacyStateFilePath();
        if (legacyFile is not null && File.Exists(legacyFile))
        {
            try { File.Delete(legacyFile); } catch { }
        }
        state = null;
    }

    public void Rollback(bool preserveJournal = false)
    {
        var pending = ReadState();
        if (pending is null || pending.Committed) return;
        if (pending.BackupDir is null)
        {
            DeleteTreeWithoutFollowingLinks(installDir);
        }
        else if (Directory.Exists(pending.BackupDir))
        {
            // Extraction creates a new directory at the original path. Remove
            // that partial tree before moving the previous installation back.
            DeleteTreeWithoutFollowingLinks(installDir);
            MoveDirectory(pending.BackupDir, installDir);
        }
        // With no backup, the rename never happened: leave the original alone.
        if (!preserveJournal) Finish();
    }

    private static void MoveDirectory(string source, string destination, CancellationToken cancellationToken = default)
    {
        // Process exit can precede the release of directory handles on Windows.
        for (var attempt = 0; ; attempt++)
        {
            cancellationToken.ThrowIfCancellationRequested();
            try { Directory.Move(source, destination); return; }
            catch (Exception ex) when (attempt < 49 &&
                (ex is IOException or UnauthorizedAccessException) &&
                ((ex.HResult & 0xffff) is 5 or 32 or 33) &&
                Directory.Exists(source) && !Directory.Exists(destination))
            {
                if (cancellationToken.WaitHandle.WaitOne(100)) cancellationToken.ThrowIfCancellationRequested();
            }
        }
    }

    private TransactionState? ReadState()
    {
        if (state is not null) return state;
        if (File.Exists(journalPath))
        {
            if ((File.GetAttributes(journalPath) & FileAttributes.ReparsePoint) != 0)
                throw new EngineException("安装恢复记录不能是文件链接。");
            var pending = JsonSerializer.Deserialize<TransactionState>(File.ReadAllText(journalPath))
                ?? throw new EngineException("安装恢复记录损坏，请保留现有文件并重新运行安装程序。");
            var expectedPrefix = installDir + ".old.";
            if (!string.Equals(pending.InstallDir, installDir, StringComparison.OrdinalIgnoreCase) ||
                (pending.BackupDir is not null &&
                 (!pending.BackupDir.StartsWith(expectedPrefix, StringComparison.OrdinalIgnoreCase) ||
                  !Guid.TryParseExact(pending.BackupDir[expectedPrefix.Length..], "n", out _))))
                throw new EngineException("安装恢复记录不属于所选目录，未修改任何安装文件。");
            if (!pending.Committed && pending.BackupDir is not null)
            {
                try
                {
                    var attributes = File.GetAttributes(pending.BackupDir);
                    if ((attributes & FileAttributes.ReparsePoint) != 0)
                        throw new EngineException("安装备份不能是目录链接。");
                    if ((attributes & FileAttributes.Directory) == 0)
                        throw new EngineException("安装备份必须是文件夹。");
                    if (Directory.EnumerateFileSystemEntries(pending.BackupDir).Any())
                        ValidatePhysicalInstallation(pending.BackupDir);
                }
                catch (FileNotFoundException) { /* Rename may not have happened yet. */ }
                catch (DirectoryNotFoundException) { /* Rename may not have happened yet. */ }
            }
            state = pending;
            return state;
        }

        // Dual-path recovery: check legacy old-install-path.txt
        var legacyPath = GetLegacyStateFilePath();
        if (legacyPath is not null && File.Exists(legacyPath))
        {
            if ((File.GetAttributes(legacyPath) & FileAttributes.ReparsePoint) != 0)
                throw new EngineException("安装恢复记录不能是文件链接。");
            var backup = File.ReadAllText(legacyPath).Trim();
            var expectedPrefix = installDir + ".old.";
            if (!backup.StartsWith(expectedPrefix, StringComparison.OrdinalIgnoreCase) ||
                !Guid.TryParseExact(backup[expectedPrefix.Length..], "n", out _))
                throw new EngineException("安装恢复记录不属于所选目录，未修改任何安装文件。");
            if (!Directory.Exists(backup)) return null;
            var attributes = File.GetAttributes(backup);
            if ((attributes & FileAttributes.ReparsePoint) != 0)
                throw new EngineException("安装备份不能是目录链接。");
            if ((attributes & FileAttributes.Directory) == 0)
                throw new EngineException("安装备份必须是文件夹。");
            if (Directory.EnumerateFileSystemEntries(backup).Any())
                ValidatePhysicalInstallation(backup);
            state = new TransactionState(installDir, backup, false);
            return state;
        }
        return null;
    }

    private void WriteState()
    {
        Directory.CreateDirectory(Path.GetDirectoryName(journalPath)!);
        var temporary = journalPath + ".tmp." + Guid.NewGuid().ToString("n");
        try
        {
            using (var file = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                JsonSerializer.Serialize(file, state);
                file.Flush(flushToDisk: true);
            }
            File.Move(temporary, journalPath, overwrite: true);
        }
        finally { if (File.Exists(temporary)) File.Delete(temporary); }
    }

    internal static void ValidateRoots(string installDir, string runtimeRoot, string appDataRoot)
    {
        var full = Path.TrimEndingDirectorySeparator(Path.GetFullPath(installDir));
        if (string.Equals(full, Path.GetPathRoot(full), StringComparison.OrdinalIgnoreCase) ||
            full.StartsWith(@"\\", StringComparison.Ordinal) ||
            full.Contains('"') || full.Contains('\r') || full.Contains('\n'))
            throw new EngineException("请选择本机的独立应用安装目录。");
        foreach (var protectedRoot in new[] { appDataRoot, runtimeRoot })
        {
            if (ContainsPath(full, protectedRoot) || ContainsPath(protectedRoot, full))
                throw new EngineException("安装目录不能与个人数据或运行环境目录重叠。");
        }
        foreach (var checkedRoot in new[] { full, runtimeRoot, appDataRoot })
        {
        if (Path.GetFullPath(checkedRoot).TrimEnd(Path.DirectorySeparatorChar) == Path.GetPathRoot(checkedRoot)?.TrimEnd(Path.DirectorySeparatorChar))
            throw new EngineException("安装与数据目录不能是磁盘根目录。");
        foreach (var folder in new[] { Environment.SpecialFolder.Windows,
            Environment.SpecialFolder.System, Environment.SpecialFolder.SystemX86 })
        {
            var systemRoot = Environment.GetFolderPath(folder);
            if (!string.IsNullOrEmpty(systemRoot) && ContainsPath(systemRoot, checkedRoot))
                throw new EngineException("安装与数据目录不能位于 Windows 系统目录内。");
        }
        foreach (var folder in new[] { Environment.SpecialFolder.UserProfile,
            Environment.SpecialFolder.DesktopDirectory, Environment.SpecialFolder.MyDocuments,
            Environment.SpecialFolder.ApplicationData, Environment.SpecialFolder.LocalApplicationData,
            Environment.SpecialFolder.Windows, Environment.SpecialFolder.ProgramFiles,
            Environment.SpecialFolder.ProgramFilesX86, Environment.SpecialFolder.CommonApplicationData })
        {
            var protectedRoot = Environment.GetFolderPath(folder);
            if (!string.IsNullOrEmpty(protectedRoot) && ContainsPath(checkedRoot, protectedRoot))
                throw new EngineException("请选择独立的应用文件夹，不要选择系统或个人文件根目录。");
        }
        }
        foreach (var root in new[] { full, runtimeRoot, appDataRoot })
        for (var dir = new DirectoryInfo(root); dir is not null; dir = dir.Parent)
        {
            FileAttributes attributes;
            try { attributes = File.GetAttributes(dir.FullName); }
            catch (FileNotFoundException) { continue; }
            catch (DirectoryNotFoundException) { continue; }
            if ((attributes & FileAttributes.ReparsePoint) != 0)
                throw new EngineException("安装目录不能通过目录链接指向其他位置。");
            if ((attributes & FileAttributes.Directory) == 0)
                throw new EngineException("安装路径的上级必须是文件夹。");
        }
    }

    internal static void CheckProgramFilesWritePermission(string installDir)
    {
        if (!IsInProgramFiles(installDir)) return;
        try
        {
            Directory.CreateDirectory(installDir);
            var probeFile = Path.Combine(installDir, ".write-probe-" + Guid.NewGuid().ToString("n"));
            using (var fs = new FileStream(probeFile, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                fs.WriteByte(0);
            }
            File.Delete(probeFile);
        }
        catch (UnauthorizedAccessException ex)
        {
            throw new EngineException(
                "安装到 Program Files 目录需要管理员权限，请以管理员身份运行安装程序。",
                InstallerEngine.DescribeFailure(ex));
        }
        catch (Exception ex) when (ex is IOException && (ex.HResult & 0xffff) == 5)
        {
            throw new EngineException(
                "安装到 Program Files 目录需要管理员权限，请以管理员身份运行安装程序。",
                InstallerEngine.DescribeFailure(ex));
        }
    }

    internal static bool IsInProgramFiles(string path)
    {
        var normalized = Path.TrimEndingDirectorySeparator(Path.GetFullPath(path));
        foreach (var folder in new[] { Environment.SpecialFolder.ProgramFiles, Environment.SpecialFolder.ProgramFilesX86 })
        {
            var pf = Environment.GetFolderPath(folder);
            if (!string.IsNullOrEmpty(pf))
            {
                var normPf = Path.TrimEndingDirectorySeparator(Path.GetFullPath(pf));
                if (normalized.Equals(normPf, StringComparison.OrdinalIgnoreCase) ||
                    normalized.StartsWith(normPf + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                {
                    return true;
                }
            }
        }
        return false;
    }

    internal static bool ContainsPath(string parent, string child)
    {
        var normalized = Path.TrimEndingDirectorySeparator(Path.GetFullPath(parent));
        var candidate = Path.TrimEndingDirectorySeparator(Path.GetFullPath(child));
        return candidate.Equals(normalized, StringComparison.OrdinalIgnoreCase) ||
            candidate.StartsWith(normalized + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase);
    }

    internal static void DeleteTreeWithoutFollowingLinks(string root)
    {
        if (!Directory.Exists(root)) return;
        if ((File.GetAttributes(root) & FileAttributes.ReparsePoint) != 0)
        {
            Directory.Delete(root);
            return;
        }
        foreach (var file in Directory.EnumerateFiles(root)) File.Delete(file);
        foreach (var child in Directory.EnumerateDirectories(root)) DeleteTreeWithoutFollowingLinks(child);
        Directory.Delete(root);
    }
}
