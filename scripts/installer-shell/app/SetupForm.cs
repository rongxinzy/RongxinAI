using System.Runtime.InteropServices;
using System.Diagnostics;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace ZhiYuan.Setup.Shell;

internal static class Program
{
    [STAThread]
    private static void Main(string[] args)
    {
        ApplicationConfiguration.Initialize();
        // Install and uninstall share a mutex: neither may mutate component
        // pointers or registration while the other operation is running.
        var uninstallMode = SetupForm.IsUninstallMode(args);
        try
        {
            IntegrityLevel.AssertAtLeastMediumProcessIntegrity();
        }
        catch (EngineException ex)
        {
            SetupForm.ReportEarlyError(args, ex);
            if (!SetupArguments.IsSilent(args))
            {
                MessageBox.Show(
                    ex.Message,
                    uninstallMode ? "知远智能体 卸载程序" : "知远智能体 安装程序",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
            }
            Environment.ExitCode = 2;
            return;
        }
        var mutexName = "ZhiYuanAgentSetup-" + InstallerEngine.AppGuid;
        var mutex = new Mutex(initiallyOwned: true, name: mutexName, out var createdNew);
        if (!createdNew)
        {
            try { mutex.Dispose(); } catch { }
            if (SetupArguments.IsSilent(args))
            {
                Environment.ExitCode = 1;
                return;
            }
            SetupForm.ActivateExistingWindow(uninstallMode);
            return;
        }
        try
        {
            // Silent uninstall runs headless: no window, no WebView2, engine
            // events mirrored to the same JSONL log the UI path writes.
            // Unknown arguments are ignored everywhere (ARP passes /S,
            // --updated, etc.).
            if (SetupArguments.IsSilent(args))
            {
                Environment.ExitCode = uninstallMode
                    ? SetupForm.RunSilentUninstall(args)
                    : SetupForm.RunSilentInstall(args);
                return;
            }
            Application.Run(new SetupForm(args));
        }
        finally
        {
            try { mutex.ReleaseMutex(); } catch { /* already released */ }
            mutex.Dispose();
        }
    }
}

/// <summary>
/// Borderless host window for the installer UI. The WebView2 surface fills the
/// client area; window chrome (drag, close) is negotiated with the page through
/// WebView2 host objects and web messages, so the visual design lives entirely
/// in HTML/CSS/JS and stays previewable in a plain browser.
///
/// Milestone A wiring: --payload &lt;dir&gt; points the real install engine at a
/// payload directory (SFX embedding is Milestone B), --install-dir overrides
/// the destination (headless verification), --auto-install starts immediately
/// with defaults, and engine events are pushed to the page as JSON messages.
/// Milestone C wiring: --uninstall (or being named uninstall.exe) opens the
/// uninstall confirmation page and drives the uninstall engine; --silent runs
/// it headless; unknown arguments are ignored (ARP passes /S, --updated, ...).
/// </summary>
public sealed class SetupForm : Form
{
    private const int WindowWidth = WindowFit.DesignWidth;
    private const int WindowHeight = WindowFit.DesignHeight;

    private readonly WebView2 webView = new();
    private readonly string? capturePreviewPath;
    private readonly int captureDelayMs;
    private readonly string? payloadDir;
    private readonly string? forcedInstallDir;
    private readonly string? runtimeRootOverride;
    private readonly string? appDataRootOverride;
    private readonly string? skipCleanupOf;
    private readonly bool skipRegistration;
    private readonly bool autoInstall;
    private readonly bool uninstallMode;
    private readonly bool autoUninstall;
    private readonly string[] rawArgs;
    private bool selfTestClose;

    private readonly SetupOperation operation = new();
    private bool operationActive => operation.IsActive;
    private bool closeRequested;
    private bool launchStarted;
    private bool completedUpgrade;
    private readonly string webViewDataDir = Path.Combine(Path.GetTempPath(), "zy-webview-" + Guid.NewGuid().ToString("n"));
    private string? materializedUiDir;
    private readonly Uri uiUri;
    private readonly string eventsLogPath;
    private string installState = "idle";
    private string? lastLaunchPath;
    private int lifecycleEvents;

    [DllImport("user32.dll")]
    private static extern bool ReleaseCapture();

    [DllImport("user32.dll")]
    private static extern IntPtr SendMessage(IntPtr hWnd, int msg, int wParam, int lParam);

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

    private const int WM_NCLBUTTONDOWN = 0xA1;
    private const int HTCAPTION = 0x2;
    private const int DWMWA_WINDOW_CORNER_PREFERENCE = 33;
    private const int DWMWCP_ROUNDED = 2;
    private const int DWMWA_USE_IMMERSIVE_DARK_MODE_BEFORE_20H1 = 19;
    private const int DWMWA_USE_IMMERSIVE_DARK_MODE = 20;
    private const int SW_RESTORE = 9;

    [DllImport("user32.dll")]
    private static extern IntPtr FindWindow(string? className, string? windowName);

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool ShowWindow(IntPtr hWnd, int command);

    /// <summary>Second-instance handoff: bring the running shell window to the
    /// front (the window title is unique per mode and set in the ctor).</summary>
    public static void ActivateExistingWindow(bool uninstallMode)
    {
        var title = uninstallMode ? "知远智能体 卸载程序" : "知远智能体 安装程序";
        var handle = FindWindow(null, title);
        if (handle == IntPtr.Zero) return;
        ShowWindow(handle, SW_RESTORE);
        SetForegroundWindow(handle);
    }

    public SetupForm(string[] args)
    {
        rawArgs = args;
        var captureIndex = Array.FindIndex(args, a => a == "--capture-preview");
        if (captureIndex >= 0 && captureIndex + 1 < args.Length)
        {
            capturePreviewPath = args[captureIndex + 1];
        }
        captureDelayMs = int.TryParse(ValueAfter(args, "--capture-delay"), out var delay) && delay >= 0
            ? delay
            : 1200;
        selfTestClose = args.Contains("--self-test-close");
        autoInstall = args.Contains("--auto-install");
        autoUninstall = args.Contains("--auto-uninstall");
        uninstallMode = IsUninstallMode(args);
        skipRegistration = args.Contains("--skip-registration");
        payloadDir = ValueAfter(args, "--payload");
        forcedInstallDir = SetupArguments.InstallDirectory(args);
        runtimeRootOverride = ValueAfter(args, "--runtime-root");
        appDataRootOverride = ValueAfter(args, "--app-data-root");
        skipCleanupOf = ValueAfter(args, "--skip-cleanup-of");
        eventsLogPath = SetupArguments.EventsLogPath(args);

        Text = uninstallMode ? "知远智能体 卸载程序" : "知远智能体 安装程序";
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.CenterScreen;
        var initialDpiScale = DeviceDpi > 0 ? DeviceDpi / 96f : 1f;
        ClientSize = new Size((int)(WindowWidth * initialDpiScale), (int)(WindowHeight * initialDpiScale));
        BackColor = Color.White;
        ShowInTaskbar = true;
        MaximizeBox = false;

        webView.Dock = DockStyle.Fill;
        webView.DefaultBackgroundColor = Color.White;
        webView.CoreWebView2InitializationCompleted += OnWebViewReady;
        webView.WebMessageReceived += OnWebMessage;
        webView.NavigationCompleted += async (_, e) =>
        {
            DebugLog($"navigation completed: IsSuccess={e.IsSuccess} WebErrorStatus={e.WebErrorStatus} Uri={webView.Source}");
            if (!e.IsSuccess)
            {
                Environment.ExitCode = 1;
                OnEngineEvent(new EngineEvent(Type: "ui-error", Message: "安装界面无法加载，请重新下载安装程序。", Detail: e.WebErrorStatus.ToString()));
                MessageBox.Show(this, "安装界面无法加载，请重新下载安装程序。\nSetup could not load its interface. Download the complete installer and try again.", Text, MessageBoxButtons.OK, MessageBoxIcon.Error);
                BeginInvoke(Close);
                return;
            }
            if (selfTestClose && webView.CoreWebView2 is not null)
            {
                await Task.Delay(800);
                await webView.CoreWebView2.ExecuteScriptAsync(
                    "document.querySelector('.titlebar').dispatchEvent(new PointerEvent('pointerdown',{button:0,bubbles:true}))");
                await Task.Delay(500);
                await webView.CoreWebView2.ExecuteScriptAsync(
                    "document.querySelector('.win-btn.close').click()");
                DebugLog("self-test: drag + close dispatched");
            }
            if (autoInstall && webView.CoreWebView2 is not null)
            {
                // Let the page settle, then drive the same path as the hero
                // page Install click: real events, no simulated timing.
                await Task.Delay(1200);
                bridge.StartInstall(forcedInstallDir ?? InstallerEngine.FindExistingInstallLocation() ?? DefaultInstallDir());
            }
            if (autoUninstall && webView.CoreWebView2 is not null)
            {
                // Same idea for uninstall screenshots: confirm automatically so
                // --capture-preview can grab the real in-progress page.
                await Task.Delay(1200);
                bridge.StartUninstall();
            }
            if (capturePreviewPath is not null && webView.CoreWebView2 is not null)
            {
                await Task.Delay(captureDelayMs);
                using var stream = new MemoryStream();
                await webView.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, stream);
                File.WriteAllBytes(capturePreviewPath, stream.ToArray());
                DebugLog($"preview captured to {capturePreviewPath}");
                BeginInvoke(Close);
            }
        };
        Controls.Add(webView);

        FormClosing += (_, e) =>
        {
            RecordLifecycle("form-closing");
            if (!operationActive) return;
            e.Cancel = true;
            closeRequested = true;
            RecordLifecycle("form-close-deferred");
            operation.Cancel();
            OnEngineEvent(new EngineEvent(Type: "phase", Label: "正在安全结束，请稍候"));
        };
        FormClosed += (_, _) =>
        {
            RecordLifecycle("form-closed");
            if (!webView.IsDisposed) webView.Dispose();
            operation.Dispose();
            foreach (var dir in new[] { materializedUiDir, webViewDataDir })
                if (dir is not null)
                    try { InstallDirectoryTransaction.DeleteTreeWithoutFollowingLinks(dir); } catch { }
            RecordLifecycle("form-cleanup-finished");
        };

        Load += async (_, _) =>
        {
            UpdateImmersiveDarkMode(IsSystemDarkMode());
            FitWindowToWorkArea();
            DebugLog("form load; ensuring CoreWebView2");
            try
            {
                var port = SetupArguments.AcceptanceDebugPort(args);
                var browserOptions = new CoreWebView2EnvironmentOptions();
                string? browserExecutableFolder = ValueAfter(args, "--webview2-runtime-path");
                if (port is not null)
                {
                    browserOptions.AdditionalBrowserArguments = $"--remote-debugging-address=127.0.0.1 --remote-debugging-port={port.Value}";
                }
                if (browserExecutableFolder is not null &&
                    !File.Exists(Path.Combine(browserExecutableFolder, "msedgewebview2.exe")))
                {
                    throw new FileNotFoundException(
                        "Specified WebView2 runtime path does not contain msedgewebview2.exe.",
                        browserExecutableFolder);
                }
                var environment = await CoreWebView2Environment.CreateAsync(browserExecutableFolder, webViewDataDir, browserOptions);
                await webView.EnsureCoreWebView2Async(environment);
                webView.Source = uiUri;
                DebugLog("CoreWebView2 ready");
            }
            catch (Exception ex)
            {
                DebugLog($"EnsureCoreWebView2 failed: {ex}");
                OnEngineEvent(new EngineEvent(Type: "webview2-error", Message: "Microsoft Edge WebView2 Runtime 无法加载", Detail: ex.GetType().Name));
                // Fallback to native WinForms UI when WebView2 runtime is missing or fails to initialize.
                // Ref: https://developer.microsoft.com/microsoft-edge/webview2/
                SwitchToNativeFallbackMode();
                return;
            }
            if (Environment.OSVersion.Version.Build >= 22000)
            {
                var preference = DWMWCP_ROUNDED;
                DwmSetWindowAttribute(Handle, DWMWA_WINDOW_CORNER_PREFERENCE, ref preference, sizeof(int));
            }
        };

        string uiPath = ResolveUiPath(args);
        var extraQueryIndex = Array.FindIndex(args, a => a == "--ui-query");
        var query = "shell=1";
        if (extraQueryIndex >= 0 && extraQueryIndex + 1 < args.Length)
        {
            query += "&" + args[extraQueryIndex + 1];
        }
        if (uninstallMode && !query.Contains("page=", StringComparison.Ordinal))
        {
            query += "&page=uninstall";
        }
        var uri = new UriBuilder("file", string.Empty)
        {
            Path = uiPath,
            Query = query,
        };
        uiUri = uri.Uri;
    }

    private ShellBridge bridge = null!;

    public string CurrentInstallState => installState;

    internal string GetPreferredInstallDir() => forcedInstallDir ??
        InstallerEngine.FindExistingInstallLocation() ?? DefaultInstallDir();

    public static string DefaultInstallDir()
    {
        var localPrograms = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs");
        // Must match the NSIS APP_FILENAME (package.json `name`): both
        // installers default to the same directory.
        return Path.Combine(localPrograms, InstallerProduct.InstallDirectoryName);
    }

    /// <summary>Uninstall mode comes from --uninstall or from being the copied
    /// uninstall.exe entry point the installer ships next to the app (ARP's
    /// UninstallString invokes it without any flag).</summary>
    public static bool IsUninstallMode(string[] args)
    {
        if (args.Contains("--uninstall")) return true;
        var processPath = Environment.ProcessPath;
        return processPath is not null
            && Path.GetFileName(processPath).Equals("uninstall.exe", StringComparison.OrdinalIgnoreCase);
    }

    private static string UninstallInstallDir(string[] args)
    {
        var forced = SetupArguments.InstallDirectory(args);
        if (forced is not null) return Path.GetFullPath(forced);
        var processDir = Environment.ProcessPath is null ? null : Path.GetDirectoryName(Environment.ProcessPath);
        return processDir ?? DefaultInstallDir();
    }

    /// <summary>Headless silent uninstall: the engine reports to the same JSONL
    /// event log the UI path mirrors, so e2e can poll it; exit code 0/1. The
    /// progress handler runs inline (Progress&lt;T&gt; would post to the thread
    /// pool and the process could exit before the done event is written).</summary>
    public static int RunSilentUninstall(string[] args)
    {
        var eventsLogPath = SetupArguments.EventsLogPath(args);
        var errorReported = false;
        var progress = new InlineProgress(evt =>
        {
            if (evt.Type == "error") errorReported = true;
            AppendEvent(eventsLogPath, evt);
        });
        try
        {
            var engine = new UninstallerEngine(
                UninstallInstallDir(args),
                ValueAfter(args, "--runtime-root"),
                ValueAfter(args, "--app-data-root"),
                ValueAfter(args, "--skip-cleanup-of"), progress);
            engine.UninstallAsync(CancellationToken.None).GetAwaiter().GetResult();
            return 0;
        }
        catch (Exception ex)
        {
            if (!errorReported)
                AppendEvent(eventsLogPath, new EngineEvent(Type: "error", Message: ex.Message, Detail: ex.GetType().Name));
            return 1;
        }
    }

    public static int RunSilentInstall(string[] args)
    {
        var logPath = SetupArguments.EventsLogPath(args);
        var errorReported = false;
        var progress = new InlineProgress(evt =>
        {
            if (evt.Type == "error") errorReported = true;
            AppendEvent(logPath, evt);
        });
        try
        {
            var engine = new InstallerEngine(ValueAfter(args, "--payload"),
                SetupArguments.InstallDirectory(args) ?? InstallerEngine.FindExistingInstallLocation() ?? DefaultInstallDir(),
                ValueAfter(args, "--runtime-root"), ValueAfter(args, "--app-data-root"),
                !args.Contains("--skip-registration"), progress);
            engine.RunAsync(CancellationToken.None).GetAwaiter().GetResult();
            return 0;
        }
        catch (Exception ex)
        {
            if (!errorReported)
                AppendEvent(logPath, new EngineEvent(Type: "error", Message: ex.Message, Detail: ex.GetType().Name));
            return 1;
        }
    }

    internal static string? ValueAfter(string[] args, string flag)
    {
        var index = Array.FindIndex(args, a => a == flag);
        return index >= 0 && index + 1 < args.Length ? args[index + 1] : null;
    }

    /// <summary>Synchronous IProgress so headless runs never lose the final
    /// events to a thread-pool race at process exit.</summary>
    private sealed class InlineProgress : IProgress<EngineEvent>
    {
        private readonly Action<EngineEvent> handler;

        public InlineProgress(Action<EngineEvent> handler) => this.handler = handler;

        public void Report(EngineEvent value) => handler(value);
    }

    private string ResolveUiPath(string[] args)
    {
        var flagsWithValue = new HashSet<string> { "--capture-preview", "--capture-delay", "--ui-query", "--payload", "--install-dir", "--runtime-root", "--app-data-root", "--skip-cleanup-of", "--events-log", "--acceptance-debug-port", "--webview2-runtime-path" };
        for (var i = 0; i < args.Length; i++)
        {
            if (args[i].StartsWith('-') || args[i].StartsWith('/') || args[i].StartsWith("_?=", StringComparison.Ordinal)) continue;
            if (i > 0 && flagsWithValue.Contains(args[i - 1])) continue;
            return Path.GetFullPath(args[i]);
        }
        var staged = Path.Combine(AppContext.BaseDirectory, "ui", "index.html");
        if (File.Exists(staged)) return staged;
        // Single-file SFX: no sidecar ui/ directory — materialize the embedded
        // page and brand assets into a temp dir for this process.
        var uiDir = Path.Combine(Path.GetTempPath(), "zhiyuan-setup-ui-" + Guid.NewGuid().ToString("n"));
        materializedUiDir = uiDir;
        try
        {
            Directory.CreateDirectory(Path.Combine(uiDir, "assets"));
            WriteEmbeddedResource("ui.index.html", Path.Combine(uiDir, "index.html"));
            WriteEmbeddedResource("ui.assets.logo", Path.Combine(uiDir, "assets", "zhiyuan-logo-light-1600.png"));
            WriteEmbeddedResource("ui.assets.logo.dark", Path.Combine(uiDir, "assets", "zhiyuan-logo-dark-1600.png"));
            WriteEmbeddedResource("ui.assets.icon", Path.Combine(uiDir, "assets", "256x256.png"));
            return Path.Combine(uiDir, "index.html");
        }
        catch
        {
            return staged;
        }
    }

    private static void WriteEmbeddedResource(string name, string target)
    {
        var assembly = typeof(SetupForm).Assembly;
        using var stream = assembly.GetManifestResourceStream(name)
            ?? throw new InvalidOperationException($"embedded resource missing: {name}");
        using var output = new FileStream(target, FileMode.Create, FileAccess.Write, FileShare.None);
        stream.CopyTo(output);
    }

    private ProgressBar? fallbackProgressBar;
    private Label? fallbackStatusLabel;
    private TextBox? fallbackPathBox;
    private Button? fallbackActionButton;
    private Button? fallbackCancelButton;
    private Button? fallbackBrowseButton;
    private bool isNativeFallbackMode;

    internal static bool IsSystemDarkMode()
    {
        try
        {
            using var key = Microsoft.Win32.RegistryKey.OpenBaseKey(Microsoft.Win32.RegistryHive.CurrentUser, Microsoft.Win32.RegistryView.Registry64);
            using var subKey = key.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize");
            var value = subKey?.GetValue("AppsUseLightTheme");
            return value is int i && i == 0;
        }
        catch { return false; }
    }

    internal void UpdateImmersiveDarkMode(bool isDark)
    {
        if (InvokeRequired) { BeginInvoke(() => UpdateImmersiveDarkMode(isDark)); return; }
        int attrValue = isDark ? 1 : 0;
        if (DwmSetWindowAttribute(Handle, DWMWA_USE_IMMERSIVE_DARK_MODE, ref attrValue, sizeof(int)) != 0)
        {
            DwmSetWindowAttribute(Handle, DWMWA_USE_IMMERSIVE_DARK_MODE_BEFORE_20H1, ref attrValue, sizeof(int));
        }
        BackColor = isDark ? Color.FromArgb(10, 10, 11) : Color.White;
        if (webView is not null && !webView.IsDisposed)
        {
            webView.DefaultBackgroundColor = BackColor;
        }
    }

    private bool IsEnglishUi()
    {
        var query = ValueAfter(rawArgs, "--ui-query");
        if (query is not null && query.Contains("lang=en", StringComparison.OrdinalIgnoreCase)) return true;
        var explicitLang = Array.Find(rawArgs, a => a.StartsWith("--lang=", StringComparison.OrdinalIgnoreCase))?.Substring(7);
        if (explicitLang is not null) return explicitLang.StartsWith("en", StringComparison.OrdinalIgnoreCase);
        return !System.Globalization.CultureInfo.CurrentUICulture.Name.StartsWith("zh", StringComparison.OrdinalIgnoreCase);
    }

    private void SwitchToNativeFallbackMode()
    {
        isNativeFallbackMode = true;
        var isEnglish = IsEnglishUi();
        SuspendLayout();
        Controls.Remove(webView);
        if (!webView.IsDisposed) webView.Dispose();

        Text = uninstallMode
            ? (isEnglish ? "ZhiYuan Agent Uninstaller" : "知远智能体 卸载程序")
            : (isEnglish ? "ZhiYuan Agent Setup" : "知远智能体 安装程序");
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        MinimizeBox = true;
        StartPosition = FormStartPosition.CenterScreen;
        var dpiScale = DeviceDpi > 0 ? DeviceDpi / 96f : 1f;
        ClientSize = new Size((int)(520 * dpiScale), (int)(320 * dpiScale));
        BackColor = Color.White;
        ForeColor = Color.FromArgb(10, 10, 11);
        AutoValidate = AutoValidate.Disable;

        var panel = new Panel
        {
            Dock = DockStyle.Fill,
            Padding = new Padding((int)(24 * dpiScale)),
            BackColor = Color.White,
        };

        var titleLabel = new Label
        {
            Text = Text,
            Font = new Font("Microsoft YaHei UI", 13f, FontStyle.Bold),
            ForeColor = Color.FromArgb(10, 10, 11),
            AutoSize = true,
            Location = new Point((int)(24 * dpiScale), (int)(20 * dpiScale)),
        };
        panel.Controls.Add(titleLabel);

        if (!uninstallMode)
        {
            var descLabel = new Label
            {
                Text = isEnglish ? "Install directory:" : "目标安装目录：",
                Font = new Font("Microsoft YaHei UI", 9f),
                ForeColor = Color.FromArgb(82, 82, 91),
                AutoSize = true,
                Location = new Point((int)(24 * dpiScale), (int)(60 * dpiScale)),
            };
            panel.Controls.Add(descLabel);

            fallbackPathBox = new TextBox
            {
                Text = GetPreferredInstallDir(),
                Font = new Font("Microsoft YaHei UI", 9f),
                Location = new Point((int)(24 * dpiScale), (int)(85 * dpiScale)),
                Size = new Size((int)(360 * dpiScale), (int)(26 * dpiScale)),
                ReadOnly = false,
            };
            panel.Controls.Add(fallbackPathBox);

            fallbackBrowseButton = new Button
            {
                Text = isEnglish ? "Browse..." : "浏览...",
                Font = new Font("Microsoft YaHei UI", 9f),
                Location = new Point((int)(395 * dpiScale), (int)(84 * dpiScale)),
                Size = new Size((int)(80 * dpiScale), (int)(28 * dpiScale)),
                UseVisualStyleBackColor = true,
            };
            fallbackBrowseButton.Click += (_, _) =>
            {
                var chosen = BrowseInstallDir(fallbackPathBox.Text);
                if (!string.IsNullOrEmpty(chosen)) fallbackPathBox.Text = chosen;
            };
            panel.Controls.Add(fallbackBrowseButton);
        }
        else
        {
            var warnLabel = new Label
            {
                Text = isEnglish
                    ? "Uninstall ZhiYuan Agent? Your personal data will be kept."
                    : "确定要卸载知远智能体吗？个人数据将保留。",
                Font = new Font("Microsoft YaHei UI", 10f),
                ForeColor = Color.FromArgb(10, 10, 11),
                AutoSize = true,
                Location = new Point((int)(24 * dpiScale), (int)(70 * dpiScale)),
            };
            panel.Controls.Add(warnLabel);
        }

        fallbackStatusLabel = new Label
        {
            Text = uninstallMode
                ? (isEnglish ? "Ready. Click Start Uninstall to continue." : "准备就绪，点击开始卸载")
                : (isEnglish ? "WebView2 unavailable (native mode). Click Install to continue." : "未检测到 WebView2，已切换原生安装模式，点击开始安装"),
            Font = new Font("Microsoft YaHei UI", 9f),
            ForeColor = Color.FromArgb(113, 113, 122),
            AutoEllipsis = true,
            Location = new Point((int)(24 * dpiScale), (int)(135 * dpiScale)),
            Size = new Size((int)(450 * dpiScale), (int)(20 * dpiScale)),
        };
        panel.Controls.Add(fallbackStatusLabel);

        fallbackProgressBar = new ProgressBar
        {
            Location = new Point((int)(24 * dpiScale), (int)(165 * dpiScale)),
            Size = new Size((int)(450 * dpiScale), (int)(18 * dpiScale)),
            Minimum = 0,
            Maximum = 100,
            Value = 0,
        };
        panel.Controls.Add(fallbackProgressBar);

        fallbackCancelButton = new Button
        {
            Text = uninstallMode ? (isEnglish ? "Cancel" : "取消") : (isEnglish ? "Exit" : "退出"),
            Font = new Font("Microsoft YaHei UI", 9f),
            Location = new Point((int)(380 * dpiScale), (int)(220 * dpiScale)),
            Size = new Size((int)(95 * dpiScale), (int)(32 * dpiScale)),
            UseVisualStyleBackColor = true,
        };
        fallbackCancelButton.Click += (_, _) =>
        {
            if (operationActive) CancelInstall();
            else Close();
        };
        panel.Controls.Add(fallbackCancelButton);

        fallbackActionButton = new Button
        {
            Text = uninstallMode ? (isEnglish ? "Uninstall" : "开始卸载") : (isEnglish ? "Install" : "开始安装"),
            Font = new Font("Microsoft YaHei UI", 9f, FontStyle.Bold),
            Location = new Point((int)(270 * dpiScale), (int)(220 * dpiScale)),
            Size = new Size((int)(95 * dpiScale), (int)(32 * dpiScale)),
            UseVisualStyleBackColor = true,
        };
        fallbackActionButton.Click += (_, _) =>
        {
            if (installState == "done")
            {
                if (!uninstallMode) LaunchApp();
                Close();
                return;
            }
            fallbackActionButton.Enabled = false;
            if (fallbackBrowseButton is not null) fallbackBrowseButton.Enabled = false;
            if (fallbackPathBox is not null) fallbackPathBox.Enabled = false;
            fallbackCancelButton.Text = isEnglish ? "Cancel" : "取消";

            if (uninstallMode)
            {
                StartUninstall();
            }
            else
            {
                var targetDir = fallbackPathBox?.Text ?? GetPreferredInstallDir();
                StartInstall(targetDir);
            }
        };
        panel.Controls.Add(fallbackActionButton);

        Controls.Add(panel);
        ResumeLayout(performLayout: true);
        CenterToScreen();
        if (!Visible) Show();
        Activate();
        BringToFront();
        DebugLog("native fallback mode ready");
    }

    private void OnEngineEvent(EngineEvent evt)
    {
        if (InvokeRequired) { BeginInvoke(() => OnEngineEvent(evt)); return; }
        if (evt.Type == "done") { installState = "done"; lastLaunchPath = evt.LaunchPath; completedUpgrade = evt.IsUpgrade == true; }
        else if (evt.Type == "error") { installState = "error"; }
        var json = evt.ToJson();
        try
        {
            AppendEvent(eventsLogPath, evt);
        }
        catch { /* diagnostics only */ }
        DebugLog($"engine event: {json}");

        if (isNativeFallbackMode)
        {
            if (evt.Type == "phase" && fallbackStatusLabel is not null)
            {
                fallbackStatusLabel.Text = evt.Label ?? "";
            }
            else if (evt.Type == "progress" && fallbackProgressBar is not null && evt.Percent.HasValue)
            {
                fallbackProgressBar.Value = Math.Clamp(evt.Percent.Value, 0, 100);
            }
            else if (evt.Type == "done")
            {
                if (fallbackProgressBar is not null) fallbackProgressBar.Value = 100;
                if (fallbackStatusLabel is not null) fallbackStatusLabel.Text = uninstallMode ? "卸载完成。" : "安装完成。";
                if (fallbackActionButton is not null)
                {
                    fallbackActionButton.Text = uninstallMode ? "已完成" : "启动应用";
                    fallbackActionButton.Enabled = !uninstallMode;
                }
                if (fallbackCancelButton is not null)
                {
                    fallbackCancelButton.Text = "完成";
                    fallbackCancelButton.Enabled = true;
                }
            }
            else if (evt.Type == "error")
            {
                if (fallbackStatusLabel is not null) fallbackStatusLabel.Text = "错误: " + (evt.Message ?? "未知错误");
                if (fallbackBrowseButton is not null) fallbackBrowseButton.Enabled = true;
                if (fallbackPathBox is not null) fallbackPathBox.Enabled = true;
                if (fallbackActionButton is not null)
                {
                    fallbackActionButton.Text = IsEnglishUi() ? "Retry" : "重试";
                    fallbackActionButton.Enabled = true;
                }
                if (fallbackCancelButton is not null)
                {
                    fallbackCancelButton.Text = IsEnglishUi() ? "Exit" : "退出";
                    fallbackCancelButton.Enabled = true;
                }
            }
            return;
        }

        var core = webView.CoreWebView2;
        if (core is null) return;
        try
        {
            core.PostWebMessageAsJson(json);
        }
        catch (Exception postEx) { DebugLog($"post to webview failed: {postEx}"); }
    }

    private void OnWebViewReady(object? sender, CoreWebView2InitializationCompletedEventArgs e)
    {
        DebugLog($"initialization completed: IsSuccess={e.IsSuccess} Error={(e.IsSuccess ? null : e.InitializationException)}");
        if (!e.IsSuccess) return;
        webView.CoreWebView2.Settings.AreDefaultContextMenusEnabled = false;
        webView.CoreWebView2.Settings.IsStatusBarEnabled = false;
        bridge = new ShellBridge(this);
        webView.CoreWebView2.AddHostObjectToScript("shell", bridge);
        var trustedPath = uiUri.LocalPath;
        webView.CoreWebView2.NavigationStarting += (_, navigation) =>
        {
            if (!Uri.TryCreate(navigation.Uri, UriKind.Absolute, out var target) || !target.IsFile ||
                !string.Equals(target.LocalPath, trustedPath, StringComparison.OrdinalIgnoreCase)) navigation.Cancel = true;
        };
        webView.CoreWebView2.NewWindowRequested += (_, navigation) => navigation.Handled = true;
    }

    private void OnWebMessage(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        var message = e.WebMessageAsJson;
        DebugLog($"web message: {message}");
        string? messageType;
        try
        {
            using var parsed = System.Text.Json.JsonDocument.Parse(message);
            if (!parsed.RootElement.TryGetProperty("type", out var type)) return;
            messageType = type.GetString();
        }
        catch (Exception ex) when (ex is System.Text.Json.JsonException or InvalidOperationException) { return; }
        if (messageType == "drag")
        {
            BeginInvoke(() =>
            {
                ReleaseCapture();
                SendMessage(Handle, WM_NCLBUTTONDOWN, HTCAPTION, 0);
            });
        }
        else if (messageType == "close")
        {
            BeginInvoke(Close);
        }
        else if (messageType == "theme")
        {
            try
            {
                using var parsed = System.Text.Json.JsonDocument.Parse(message);
                if (parsed.RootElement.TryGetProperty("dark", out var darkProp))
                {
                    UpdateImmersiveDarkMode(darkProp.GetBoolean());
                }
            }
            catch { }
        }
    }

    internal void StartInstall(string engineInstallDir)
    {
        // The host-object Promise acknowledges admission, not engine completion.
        // Never return while the UI admission is still queued: Cancel awaits this
        // acknowledgement and must see the exact token captured below.
        if (InvokeRequired) { Invoke(new Action(() => StartInstall(engineInstallDir))); return; }
        if (uninstallMode || installState == "done") return;
        // A retry during the previous worker's final cleanup must reject its
        // admission Promise, rather than report success without starting work.
        var cancellationToken = operation.Begin();
        installState = "installing";
        RecordLifecycle("operation-admitted");
        if (!isNativeFallbackMode && !webView.IsDisposed)
        {
            var core = webView.CoreWebView2;
            if (core is not null)
            {
                try { BeginInvoke(() => core.PostWebMessageAsJson("{\"type\":\"install-started\"}")); } catch { }
            }
        }
        // The engine pins its install dir at construction, so build it here
        // from the page-supplied path: a Browse-confirmed directory takes
        // effect exactly as displayed on the hero page.
        var errorReported = false;
        var progress = new InlineProgress(evt =>
        {
            if (evt.Type == "error") errorReported = true;
            OnEngineEvent(evt);
        });
        _ = Task.Run(async () =>
        {
            try
            {
                var runEngine = new InstallerEngine(payloadDir, engineInstallDir,
                    runtimeRootOverride, appDataRootOverride, !skipRegistration, progress);
                await runEngine.RunAsync(cancellationToken);
            }
            catch (Exception ex)
            {
                // Constructor/path failures happen before the engine can report.
                if (!errorReported)
                    progress.Report(new EngineEvent(Type: "error", Message: ex.Message, Detail: ex.GetType().Name));
            }
            finally { BeginInvoke(FinishOperation); }
        });
    }

    private void FinishOperation()
    {
        operation.Complete();
        RecordLifecycle("operation-finished");
        if (closeRequested) Close();
    }

    // Use the same host-object transport as StartInstall. Queue shutdown outside
    // the COM callback; FormClosing still cancels active work and waits for
    // FinishOperation/rollback before the window may close.
    internal void RequestClose() => BeginInvoke(() =>
    {
        RecordLifecycle("bridge-close-dispatched");
        Close();
    });

    // Fixed metadata only, bounded per process. Never send diagnostics back to
    // the WebView or include paths, message payloads, or user content.
    private void RecordLifecycle(string stage)
    {
        if (lifecycleEvents++ >= 64) return;
        AppendEvent(eventsLogPath, new EngineEvent(Type: "lifecycle", Label: stage,
            Detail: $"operationActive={operationActive}; closeRequested={closeRequested}"));
    }

    /// <summary>
    /// 14-inch laptops report less than the design size in logical pixels once
    /// display scaling is applied (1280x720 at 150% leaves ~853x480). A fixed
    /// 860x560 client area then exceeds the screen, Windows clamps the window and
    /// the page grows scrollbars. Fit the client area to the work area instead so
    /// the UI always renders as one panel; the page has height media queries that
    /// compact the layout down to this minimum.
    /// </summary>
    private void FitWindowToWorkArea()
    {
        var screen = Screen.FromControl(this) ?? Screen.PrimaryScreen;
        if (screen is null) return;
        var dpiScale = DeviceDpi > 0 ? DeviceDpi / 96f : 1f;
        var size = WindowFit.Fit(
            screen.WorkingArea.Width,
            screen.WorkingArea.Height,
            dpiScale);
        var targetWidth = (int)(size.Width * dpiScale);
        var targetHeight = (int)(size.Height * dpiScale);
        if (targetWidth == ClientSize.Width && targetHeight == ClientSize.Height) return;
        ClientSize = new Size(targetWidth, targetHeight);
        CenterToScreen();
        RecordLifecycle($"window-fitted-{size.Width}x{size.Height}");
    }

    internal void CancelInstall()
    {
        if (InvokeRequired) { Invoke(new Action(CancelInstall)); return; }
        RecordLifecycle("cancel-received");
        if (!operationActive || installState == "done") return;
        operation.Cancel();
    }

    /// <summary>Native folder picker behind the hero page's 「更改…」: returns
    /// the confirmed directory, or null when the user cancels. Runs on the UI
    /// thread because host-object calls arrive on a WebView2 worker thread.</summary>
    internal string? BrowseInstallDir(string currentPath)
    {
        if (IsDisposed) return null;
        return (string?)Invoke(new Func<string?>(() =>
        {
            using var dialog = new FolderBrowserDialog
            {
                SelectedPath = currentPath,
                Description = "选择安装目录",
            };
            return dialog.ShowDialog(this) == DialogResult.OK ? dialog.SelectedPath : null;
        }));
    }

    internal void StartUninstall()
    {
        if (InvokeRequired) { Invoke(new Action(StartUninstall)); return; }
        if (!uninstallMode || installState == "done") return;
        var cancellationToken = operation.Begin();
        installState = "uninstalling";
        RecordLifecycle("operation-admitted");
        if (!isNativeFallbackMode && !webView.IsDisposed)
        {
            var core = webView.CoreWebView2;
            if (core is not null)
            {
                try { BeginInvoke(() => core.PostWebMessageAsJson("{\"type\":\"uninstall-started\"}")); } catch { }
            }
        }
        var errorReported = false;
        var progress = new InlineProgress(evt =>
        {
            if (evt.Type == "error") errorReported = true;
            OnEngineEvent(evt);
        });
        _ = Task.Run(async () =>
        {
            try
            {
                var uninstaller = new UninstallerEngine(UninstallInstallDir(rawArgs),
                    runtimeRootOverride, appDataRootOverride, skipCleanupOf, progress);
                await uninstaller.UninstallAsync(cancellationToken);
            }
            catch (Exception ex)
            {
                if (!errorReported)
                    progress.Report(new EngineEvent(Type: "error", Message: ex.Message, Detail: ex.GetType().Name));
            }
            finally { BeginInvoke(FinishOperation); }
        });
    }

    internal bool LaunchApp()
    {
        if (InvokeRequired) return (bool)Invoke(new Func<bool>(LaunchApp));
        if (launchStarted) return true;
        if (installState != "done" || uninstallMode) return false;
        try
        {
            if (lastLaunchPath is null || !File.Exists(lastLaunchPath))
                throw new FileNotFoundException("Installed application executable is missing");
            // Break installer process lineage by launching through the Windows Shell.
            using var launched = Process.Start(new ProcessStartInfo
            {
                FileName = lastLaunchPath,
                WorkingDirectory = Path.GetDirectoryName(lastLaunchPath)!,
                Arguments = completedUpgrade ? "--updated" : string.Empty,
                UseShellExecute = true,
            });
            if (launched is null) throw new InvalidOperationException("Application did not start");
            launchStarted = true;
            OnEngineEvent(new EngineEvent(Type: "launched", LaunchPath: lastLaunchPath));
            return true;
        }
        catch (Exception ex)
        {
            DebugLog($"launch failed: {ex}");
            OnEngineEvent(new EngineEvent(Type: "launch-error", Message: "无法启动应用，请重试，或关闭安装程序后从开始菜单打开。", Detail: ex.GetType().Name));
            return false;
        }
    }

    internal static string? FindExistingProductVersion()
    {
        try
        {
            using (var hkcu = Microsoft.Win32.RegistryKey.OpenBaseKey(Microsoft.Win32.RegistryHive.CurrentUser, Microsoft.Win32.RegistryView.Registry64))
            {
                using var key = hkcu.OpenSubKey($@"Software\Microsoft\Windows\CurrentVersion\Uninstall\{InstallerProduct.AppGuid}");
                if (key?.GetValue("DisplayVersion") is string ver && !string.IsNullOrWhiteSpace(ver)) return ver;
            }
            foreach (var view in new[] { Microsoft.Win32.RegistryView.Registry64, Microsoft.Win32.RegistryView.Registry32 })
            {
                using var hklm = Microsoft.Win32.RegistryKey.OpenBaseKey(Microsoft.Win32.RegistryHive.LocalMachine, view);
                using var key = hklm.OpenSubKey($@"Software\Microsoft\Windows\CurrentVersion\Uninstall\{InstallerProduct.AppGuid}");
                if (key?.GetValue("DisplayVersion") is string ver && !string.IsNullOrWhiteSpace(ver)) return ver;
            }
        }
        catch { }
        return null;
    }

    internal string GetTargetVersion()
    {
        if (payloadDir is not null)
        {
            var versionPath = Path.Combine(payloadDir, "version.txt");
            if (File.Exists(versionPath))
            {
                var v = File.ReadAllText(versionPath).Trim();
                if (!string.IsNullOrEmpty(v)) return v;
            }
        }
        var asmVer = typeof(SetupForm).Assembly.GetName().Version;
        return asmVer is not null ? $"{asmVer.Major}.{asmVer.Minor}.{asmVer.Build}" : "1.1.0";
    }

    internal string GetInstallContextJson()
    {
        var existingDir = forcedInstallDir ?? InstallerEngine.FindExistingInstallLocation();
        var installedVer = FindExistingProductVersion();
        var hasInstalledExe = existingDir is not null &&
            File.Exists(Path.Combine(existingDir, InstallerProduct.AppExeName));
        var isUpgrade = !uninstallMode && existingDir is not null &&
            (hasInstalledExe || (installedVer is not null && Directory.Exists(existingDir)));
        var targetVer = GetTargetVersion();
        var defaultDir = GetPreferredInstallDir();
        var currentLang = IsEnglishUi() ? "en" : "zh";

        var payload = new
        {
            isUpgrade,
            installedVersion = installedVer ?? (isUpgrade ? "1.0.0" : ""),
            targetVersion = targetVer,
            defaultInstallDir = defaultDir,
            lang = currentLang
        };
        return System.Text.Json.JsonSerializer.Serialize(payload);
    }

    internal void OpenLogDirectory()
    {
        try
        {
            var logDir = Path.GetDirectoryName(eventsLogPath);
            if (string.IsNullOrEmpty(logDir) || !Directory.Exists(logDir))
            {
                logDir = Path.GetTempPath();
            }
            Process.Start(new ProcessStartInfo
            {
                FileName = "explorer.exe",
                Arguments = $"\"{logDir}\"",
                UseShellExecute = true,
            });
        }
        catch (Exception ex)
        {
            DebugLog($"OpenLogDirectory failed: {ex}");
        }
    }

    internal string GetLicenseText()
    {
        using var resource = typeof(SetupForm).Assembly.GetManifestResourceStream("ui.license")
            ?? throw new InvalidOperationException("Embedded license is missing");
        using var reader = new StreamReader(resource);
        return reader.ReadToEnd();
    }

    internal static void ReportEarlyError(string[] args, EngineException ex) =>
        AppendEvent(
            SetupArguments.EventsLogPath(args),
            new EngineEvent(Type: "error", Message: ex.Message, Detail: ex.Detail ?? ex.GetType().Name));

    private static void AppendEvent(string path, EngineEvent evt)
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            File.AppendAllText(path, evt.ToJson() + Environment.NewLine);
        }
        catch { /* diagnostics only */ }
    }

    private static void DebugLog(string message)
    {
        try
        {
            File.AppendAllText(
                Path.Combine(Path.GetTempPath(), "zy-shell.log"),
                $"[{DateTime.Now:HH:mm:ss.fff}] {message}{Environment.NewLine}");
        }
        catch
        {
            // diagnostics only
        }
    }
}

/// <summary>
/// Host object exposed to the page as window.chrome.webview.hostObjects.shell.
/// Must live OUTSIDE SetupForm: COM visibility of a nested class is limited by
/// its enclosing type, and AddHostObjectToScript rejects non-COM-visible types
/// with ArgumentException.
/// </summary>
[ComVisible(true)]
public sealed class ShellBridge
{
    private readonly SetupForm form;

    public ShellBridge(SetupForm form) => this.form = form;

    public void RequestClose() => form.RequestClose();

    public void MinimizeWindow() => form.BeginInvoke(() =>
    {
        form.WindowState = FormWindowState.Minimized;
    });

    public void StartInstall(string installPath) => form.StartInstall(installPath);

    public void StartUninstall() => form.StartUninstall();

    public void CancelInstall() => form.CancelInstall();

    public string GetInstallState() => form.CurrentInstallState;

    public string GetDefaultInstallDir() => form.GetPreferredInstallDir();

    public string? BrowseInstallDir(string currentPath) => form.BrowseInstallDir(currentPath);

    public bool LaunchApp() => form.LaunchApp();

    public string GetLicenseText() => form.GetLicenseText();

    public string GetInstallContext() => form.GetInstallContextJson();

    public void OpenLogDirectory() => form.OpenLogDirectory();
}
