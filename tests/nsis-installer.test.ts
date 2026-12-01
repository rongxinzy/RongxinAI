import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

const installerScriptPath = path.resolve('scripts/nsis-installer.nsh');
const installerSmokeScriptPath = path.resolve('scripts/ci/windows-installer-smoke.ps1');
const elevatedActionsScriptPath = path.resolve('scripts/nsis-elevated-actions.ps1');
const offlineComponentsPath = path.resolve('scripts/nsis-offline-components.json');
const brandAssetScriptPath = path.resolve('scripts/generate-nsis-brand-assets.cjs');
const offlineComponentValidatorPath = path.resolve(
  'scripts/installer/validate-offline-components.ps1',
);

describe('NSIS offline resource and local inference flow', () => {
  test('declares the installer as DPI-aware for high-DPI displays', () => {
    const installerScript = fs.readFileSync(installerScriptPath, 'utf8');

    expect(installerScript).toContain('ManifestDPIAware true');
  });

  test('batches component validation while keeping archive payloads conditional on cache misses', () => {
    const installerScript = fs.readFileSync(installerScriptPath, 'utf8');

    const cacheMissIndex = installerScript.indexOf('ComponentCacheMiss_${TOKEN}:');
    const payloadIndex = installerScript.indexOf(
      'File /oname=component-${KEY}.7z "${PROJECT_DIR}\\build-tar\\windows-components\\${KEY}.7z"',
    );
    expect(cacheMissIndex).toBeGreaterThan(-1);
    expect(payloadIndex).toBeGreaterThan(cacheMissIndex);
    expect(installerScript).toContain('!insertmacro QueueEditionComponents');
    expect(installerScript).toContain('phase=component-cache-hit');
    expect(installerScript).toContain('component-${KEY}.sentinel-sha256');
    expect(installerScript).toContain('File /oname=7za.exe');
    expect(installerScript).toContain('component-${KEY}.7z');
    expect(installerScript).not.toContain('Nsis7z::Extract "$PLUGINSDIR');
    expect(installerScript).toContain('SetCompress off');
    expect(installerScript).toContain('SetCompress auto');
    expect(installerScript).toContain('File /oname=validate-offline-components.ps1');
    expect(
      installerScript.match(/-File "\$PLUGINSDIR\\validate-offline-components\.ps1"/g),
    ).toHaveLength(2);
    expect(
      installerScript.match(/-TimingLogPath "\$APPDATA\\ZhiYuanAgent\\install-timing\.log"/g),
    ).toHaveLength(2);
    expect(installerScript).toContain('-Mode cache');
    expect(installerScript).toContain('-Mode expand');
    expect(installerScript).toContain('component-${KEY}.cache-valid');
    expect(installerScript).not.toContain('ComponentBatchHashFailed');
    expect(installerScript).not.toContain('Get-FileHash -LiteralPath \\"$R2\\${SENTINEL}\\"');
    expect(installerScript).not.toContain('validate-component-archive.ps1');
    expect(installerScript).not.toContain('File /oname=win-resources.tar');
  });

  test('validates each batched archive path before extracting it', () => {
    const validatorScript = fs.readFileSync(offlineComponentValidatorPath, 'utf8');

    expect(validatorScript).toContain("$Value.Replace('\\', '/')");
    expect(validatorScript).toContain('"Missing ${Description}: ${Path}"');
    expect(validatorScript).toContain('"Invalid ${Description}: ${Value}"');
    expect(validatorScript).not.toContain('"Missing $Description: $Path"');
    expect(validatorScript).toContain(
      '$normalizedEntry.StartsWith("$normalizedPrefix/", [System.StringComparison]::Ordinal)',
    );
    expect(validatorScript).toContain("$normalized -match '(^|/)\\.\\.(/|$)'");
    expect(validatorScript).toContain("$value -and $value -ne '-'");
    expect(validatorScript).toContain("[ValidateSet('cache', 'expand')]");
    expect(validatorScript).toContain('Get-FileHash -LiteralPath $sentinel');
    // Full-archive hashing was removed: staged archives come from the
    // installer payload and 7z verifies per-entry CRCs during extraction,
    // while the sentinel hash plus manifest binding pin the content.
    expect(validatorScript).not.toContain('Get-FileHash -LiteralPath $archivePath');
    expect(validatorScript).not.toContain('hash-mismatch:');
  });

  test('measures component trees with long-path-safe enumeration', () => {
    const validatorScript = fs.readFileSync(offlineComponentValidatorPath, 'utf8');

    // Get-ChildItem is not long-path aware under Windows PowerShell 5.1 and
    // throws DirectoryNotFoundException on trees deeper than 260 characters,
    // so the measurement must go through .NET with an extended-length path.
    expect(validatorScript).not.toContain('Get-ChildItem -LiteralPath $Root -Recurse');
    expect(validatorScript).toContain(
      '[System.IO.DirectoryInfo]::new((ConvertTo-LongPath $rootFull))',
    );
    expect(validatorScript).toContain(
      "EnumerateFiles('*', [System.IO.SearchOption]::AllDirectories)",
    );
    expect(validatorScript).toContain(
      "if ($Path.StartsWith('\\\\')) { return '\\\\?\\UNC\\' + $Path.Substring(2) }",
    );
    expect(validatorScript).toContain("return '\\\\?\\' + $Path");
    // The completion record must stay excluded from the measurement.
    expect(validatorScript).toContain('if ($file.FullName -eq $completeFull) { continue }');
    expect(validatorScript.match(/Measure-ComponentTree \$target/g)).toHaveLength(2);
    // The full audit is opt-in: re-walking every cached file on each upgrade
    // costs minutes under real-time scanners, while the cheap checks already
    // reject anything an interrupted install can produce.
    expect(validatorScript).toContain('[switch]$DeepAudit');
    expect(validatorScript).toContain(
      '$measured = Measure-ComponentTree $target\n          if ($measured.FileCount',
    );
    // NSIS relays stdout into a single-line dialog and log field.
    expect(validatorScript).toContain("Write-Output ($Message -replace '[\\r\\n]+', ' ')");
  });

  test('reports the failing component when offline component extraction fails', () => {
    const installerScript = fs.readFileSync(installerScriptPath, 'utf8');
    const failureBlock = installerScript.slice(
      installerScript.indexOf('ComponentBatchExtractFailed:'),
      installerScript.indexOf('ComponentBatchVerificationFailed:'),
    );

    expect(failureBlock).not.toContain('StrTrimNewLines');
    expect(failureBlock).toContain('离线组件展开失败：$1。请检查磁盘空间或安全软件后重试。');
    expect(failureBlock).not.toContain('"离线组件展开失败。请检查磁盘空间或安全软件后重试。"');
    expect(failureBlock).toContain('Goto OfflineComponentInstallFailed');
  });

  test('uses per-user installation and rolls back pointer changes after normal failures', () => {
    const installerScript = fs.readFileSync(installerScriptPath, 'utf8');
    const activateScript = fs.readFileSync(
      path.resolve('scripts/installer/activate-components.ps1'),
      'utf8',
    );
    const uninstallCleanupScript = fs.readFileSync(
      path.resolve('scripts/installer/uninstall-cleanup.ps1'),
      'utf8',
    );

    expect(installerScript).toContain('RequestExecutionLevel user');
    expect(installerScript).not.toContain('RequestExecutionLevel admin');
    expect(installerScript).toContain('current.previous');
    // current.next only remains in the shared uninstall cleanup script.
    expect(installerScript).toContain('component-manifest.json');
    expect(installerScript).not.toContain('component-targets.txt');
    // The switch/link/cleanup PowerShell moved into shared scripts (also used
    // by the WebView2 shell); the NSIS side only stages and -File-invokes them.
    expect(installerScript).toContain(
      '-File "$PLUGINSDIR\\activate-components.ps1" -PluginDir "$PLUGINSDIR" -RuntimeRoot "$LOCALAPPDATA\\ZhiYuanAgent\\runtimes"',
    );
    expect(installerScript).toContain(
      '-File "$PLUGINSDIR\\link-runtime-junctions.ps1" -ResourceRoot "$INSTDIR\\resources"',
    );
    expect(installerScript).toContain(
      '-File "$PLUGINSDIR\\cleanup-after-install.ps1" -InstallDir "$INSTDIR"',
    );
    // The uninstall cleanup PowerShell moved into a shared script (also used
    // by the WebView2 shell); the NSIS side only stages and -File-invokes it.
    expect(installerScript).toContain(
      'File /oname=uninstall-cleanup.ps1 "${PROJECT_DIR}\\scripts\\installer\\uninstall-cleanup.ps1"',
    );
    expect(installerScript).toContain(
      '-File "$PLUGINSDIR\\uninstall-cleanup.ps1" -InstallDir "$INSTDIR" -RuntimeRoot "$LOCALAPPDATA\\ZhiYuanAgent\\runtimes"',
    );
    expect(uninstallCleanupScript).toContain('current.next');
    expect(uninstallCleanupScript).toContain('current.previous');
    expect(uninstallCleanupScript).toContain('Remove-TreeWithoutFollowingLinks');
    expect(uninstallCleanupScript).toContain('Assert-PhysicalPath $RuntimeRoot');
    expect(uninstallCleanupScript).not.toContain('cmd /d /c rd /s /q');
    for (const moved of [
      '$$ErrorActionPreference = \\"Stop\\"',
      'Set-StrictMode -Version Latest',
      'Missing prepared component target:',
      'New-Item -ItemType Junction -Path $$next -Target $$target -Force -ErrorAction Stop',
      'New-Item -ItemType Junction -Path $$link -Target $$target -Force -ErrorAction Stop',
    ]) {
      expect(installerScript, `inline block must no longer contain ${moved}`).not.toContain(moved);
    }
    // The rollback protocol itself is unchanged, now in the shared script.
    expect(activateScript).toContain("$ErrorActionPreference = 'Stop'");
    expect(activateScript).toContain('Set-StrictMode -Version Latest');
    expect(activateScript).toContain('Missing prepared component target:');
    expect(activateScript).toContain(
      'New-LiteralDirectoryJunction -LinkPath $next -TargetPath $target',
    );
    expect(activateScript).toContain('component-switch-state.txt');
    expect(installerScript).toContain('component-switch-state.txt');
    expect(installerScript).toContain('Keep the journal in the persistent cache');
    expect(installerScript).toContain('^[^=|]+\\\\|(?:True|False)\\\\z');
    expect(installerScript).not.toContain('(?:True|False)$$');
    expect(installerScript).toContain('phase=component-set-rollback');
    expect(installerScript).toContain('phase=component-cleanup-complete');
    expect(installerScript).not.toContain('离线组件原子切换失败');
  });

  test('uses an embedded component manifest instead of NSIS-generated routing rows', () => {
    const installerScript = fs.readFileSync(installerScriptPath, 'utf8');
    const offlineComponents = JSON.parse(fs.readFileSync(offlineComponentsPath, 'utf8'));

    expect(installerScript).toContain(
      'File /oname=component-targets.json "${PROJECT_DIR}\\build-tar\\windows-components\\nsis-targets.json"',
    );
    expect(installerScript).not.toContain('component-targets.txt');
    expect(installerScript).not.toContain('FileWrite $2 "${KEY}|${PREFIX}');
    // The manifest binding check moved into the shared activation script.
    const activateScript = fs.readFileSync(
      path.resolve('scripts/installer/activate-components.ps1'),
      'utf8',
    );
    expect(installerScript).not.toContain(
      'Get-Content -LiteralPath $$idPath -Raw -ErrorAction Stop',
    );
    expect(activateScript).toContain('Get-Content -LiteralPath $idPath -Raw -ErrorAction Stop');
    expect(activateScript).toContain('^[0-9a-f]{64}\\z');
    expect(activateScript).not.toContain('^[0-9a-f]{64}$');
    expect(activateScript).toContain(
      'New-LiteralDirectoryJunction -LinkPath $next -TargetPath $target',
    );
    expect(offlineComponents).toEqual([
      {
        key: 'channel-runtime',
        prefix: 'channel-runtime',
        sentinel: 'channel-runtime\\cc-connect-sidecar.exe',
      },
      {
        key: 'skills',
        prefix: 'SKILLs',
        sentinel: 'SKILLs\\skills.config.json',
      },
      {
        key: 'mcps',
        prefix: 'MCPs',
        sentinel: 'MCPs\\compatibility-review.md',
      },
      {
        key: 'python',
        prefix: 'python-win',
        sentinel: 'python-win\\python.exe',
      },
      {
        key: 'skill-python',
        prefix: 'skill-python',
        sentinel: 'skill-python\\layers\\shared\\Scripts\\python.exe',
      },
      { key: 'uv', prefix: 'uv-win', sentinel: 'uv-win\\uv.exe' },
    ]);
  });

  test('does not show a blocking failure dialog during silent installs', () => {
    const installerScript = fs.readFileSync(installerScriptPath, 'utf8');
    const failureBlock = installerScript.slice(
      installerScript.indexOf('OfflineComponentInstallFailed:'),
      installerScript.indexOf('OfflineComponentsReady:'),
    );

    expect(failureBlock).toContain('IfSilent OfflineComponentInstallFailedSilent 0');
    expect(failureBlock.indexOf('IfSilent OfflineComponentInstallFailedSilent 0')).toBeLessThan(
      failureBlock.indexOf('MessageBox MB_OK|MB_ICONSTOP'),
    );
    expect(failureBlock).toContain('SetErrorLevel 1');
  });

  test('restores a detached previous installation when offline component install fails', () => {
    const installerScript = fs.readFileSync(installerScriptPath, 'utf8');
    const failureBlock = installerScript.slice(
      installerScript.indexOf('OfflineComponentInstallFailed:'),
      installerScript.indexOf('OfflineComponentsReady:'),
    );

    expect(installerScript).toContain('Var /GLOBAL detachedOldInstallDir');
    expect(failureBlock).toContain('${If} $detachedOldInstallDir != ""');
    // Must leave $INSTDIR as CWD before removing/restoring it, and never follow
    // runtime directory junctions while deleting the half-installed tree.
    expect(failureBlock).toContain('SetOutPath "$APPDATA\\ZhiYuanAgent\\installer-tmp"');
    expect(failureBlock).toContain('[IO.FileAttributes]::ReparsePoint');
    expect(failureBlock).toContain(
      'System::Call \'kernel32::MoveFileExW(w "$detachedOldInstallDir", w "$INSTDIR", i 0) i .r0 ?e\'',
    );
    expect(failureBlock).toContain('Pop $R8\n        ${If} $0 == 0');
    expect(failureBlock).toContain('Delete "$APPDATA\\ZhiYuanAgent\\old-install-path.txt"');
    expect(failureBlock.indexOf('RestoreDetachedInstallRetry:')).toBeLessThan(
      failureBlock.indexOf('Abort'),
    );
  });

  test('does not stop a silent install on the VC runtime notice', () => {
    const installerScript = fs.readFileSync(installerScriptPath, 'utf8');
    const noticeIndex = installerScript.indexOf(
      'MessageBox MB_OK|MB_ICONEXCLAMATION "Microsoft Visual C++ Runtime',
    );

    expect(noticeIndex).toBeGreaterThan(-1);
    // Silent updates run through the auto-updater; a blocking dialog there
    // would leave the installer alive with no window and never finish.
    expect(installerScript.slice(0, noticeIndex).trimEnd()).toMatch(/IfSilent \+2$/);
  });

  test('seeks to the end before appending installer timing records', () => {
    const installerScript = fs.readFileSync(installerScriptPath, 'utf8');
    const normalizedInstallerScript = installerScript.replace(/\r\n/g, '\n');

    expect(normalizedInstallerScript).toContain(
      '!macro OpenTimingLogForAppend HANDLE\n' +
        '  ; NSIS append mode preserves existing data but starts at offset zero.\n' +
        '  FileOpen ${HANDLE} "$APPDATA\\ZhiYuanAgent\\install-timing.log" a\n' +
        '  FileSeek ${HANDLE} 0 END\n' +
        '!macroend',
    );
    expect(installerScript).not.toMatch(
      /^\s*FileOpen \$\d+ "\$APPDATA\\ZhiYuanAgent\\install-timing\.log" a$/m,
    );
    expect(installerScript.match(/!insertmacro OpenTimingLogForAppend \$[28]/g)).toHaveLength(15);
  });

  test('keeps local inference fully in-app instead of an installer option', () => {
    const installerScript = fs.readFileSync(installerScriptPath, 'utf8');
    const themeScript = fs.readFileSync(path.resolve('scripts/installer-ui/zy-pages.nsh'), 'utf8');

    // The only installer-side touch is cleaning a stale marker from older
    // installers so it never redirects a fresh install's first launch.
    expect(installerScript).toContain(
      'Delete "$APPDATA\\ZhiYuanAgent\\pending-local-inference-install"',
    );
    expect(installerScript).not.toContain(
      'FileOpen $2 "$APPDATA\\ZhiYuanAgent\\pending-local-inference-install"',
    );
    expect(installerScript).not.toContain('Var /GLOBAL installLocalInference');
    expect(themeScript).not.toContain('$heroInference');
    expect(themeScript).not.toContain('ZY_UI_LOCAL_INFERENCE');
    expect(installerScript).not.toContain('MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2');
    expect(installerScript).not.toContain('install-llamacpp-backend-nsis.cjs');
    expect(installerScript).not.toContain('llamacpp-backends\\manifest.json');

    // The hero page hosts the license checkbox; leaving it commits the install
    // and runs the destructive pre-extraction steps. Layout positions come from
    // the ZY_HERO_* constants in zy-theme.nsh.
    expect(themeScript).toContain('Function ZYHeroCreate');
    expect(themeScript).toContain('Function ZYHeroLeave');
    const heroLeaveBlock = themeScript.slice(
      themeScript.indexOf('Function ZYHeroLeave'),
      themeScript.indexOf('FunctionEnd', themeScript.indexOf('Function ZYHeroLeave')),
    );
    expect(heroLeaveBlock).toContain(
      '!insertmacro PrepareExistingInstallForExtraction INTERACTIVE',
    );
    expect(installerScript).toContain('Page custom ZYHeroCreate ZYHeroLeave');
  });

  test('does not request or manage Microsoft Defender exclusions', () => {
    const installerScript = fs.readFileSync(installerScriptPath, 'utf8');
    const elevatedActionsScript = fs.readFileSync(elevatedActionsScriptPath, 'utf8');

    expect(installerScript).toContain('ExecShellWait "runas"');
    expect(installerScript).toContain('-ExecutionPolicy Bypass -File');
    expect(installerScript).toContain('!insertmacro RunElevatedAction INSTALL_VC');
    expect(installerScript).not.toContain('!insertmacro RunElevatedAction ADD_DEFENDER');
    expect(installerScript).not.toContain('!insertmacro RunElevatedAction REMOVE_DEFENDER');
    expect(installerScript).not.toContain('defender-exclusion-managed');
    expect(installerScript).not.toContain('Get-MpPreference');
    expect(installerScript).not.toContain('Defender');
    expect(installerScript).not.toContain('Defender exclusion');
    expect(installerScript).not.toContain("''");
    expect(installerScript).not.toContain('Start-Process -FilePath powershell.exe -Verb RunAs');
    expect(elevatedActionsScript).not.toContain('Add-MpPreference');
    expect(elevatedActionsScript).not.toContain('Remove-MpPreference');
    expect(elevatedActionsScript).toContain('-ArgumentList @(');
    expect(elevatedActionsScript).toContain("'/install'");
    expect(elevatedActionsScript).toContain("'/quiet'");
    expect(elevatedActionsScript).toContain("'/norestart'");
    expect(elevatedActionsScript).toContain('$exitCode -notin @(0, 1638, 3010)');
    expect(elevatedActionsScript).not.toMatch(/Add-MpPreference[^\n]*compile-cache/);
    expect(elevatedActionsScript).not.toMatch(/Add-MpPreference[^\n]*app\.asar\.unpacked/);
  });

  test('refuses destructive prepare steps before root safety and ownership validation', () => {
    const installerScript = fs.readFileSync(installerScriptPath, 'utf8');
    const themeScript = fs.readFileSync(path.resolve('scripts/installer-ui/zy-pages.nsh'), 'utf8');

    // A browsed drive root must never reach the process-kill / detach steps:
    // "C:\" would prefix-match every process on the machine.
    const prepareStart = installerScript.indexOf('!macro PrepareExistingInstallForExtraction');
    const prepareBlock = installerScript.slice(
      prepareStart,
      installerScript.indexOf('!macroend', prepareStart),
    );
    expect(prepareBlock).toContain('!insertmacro ValidateInstallRoot install');
    expect(prepareBlock.indexOf('!insertmacro ValidateInstallRoot install')).toBeLessThan(
      prepareBlock.indexOf('!insertmacro StopAppProcesses'),
    );
    expect(prepareBlock).not.toContain('StrLen $R8 $INSTDIR');

    // Mirror electron-builder's stock behavior: a browsed folder becomes the
    // parent unless it already ends with the product directory.
    const browseBlock = themeScript.slice(
      themeScript.indexOf('Function ZYHeroBrowse'),
      themeScript.indexOf('FunctionEnd', themeScript.indexOf('Function ZYHeroBrowse')),
    );
    expect(browseBlock).toContain('StrCpy $INSTDIR "$INSTDIR\\${APP_FILENAME}"');
  });

  test('uninstall preserves userData unless deletion is explicitly requested', () => {
    const installerScript = fs.readFileSync(installerScriptPath, 'utf8');

    // electron-builder's app-data list only covers product-name variants; the
    // real userData (%APPDATA%\ZhiYuanAgent) must go through the same
    // delete-app-data decision as the WebView2 shell uninstaller.
    const unInstallStart = installerScript.indexOf('!macro customUnInstall\n');
    const unInstallBlock = installerScript.slice(
      unInstallStart,
      installerScript.indexOf('!macroend', unInstallStart),
    );
    expect(unInstallBlock).toContain('RMDir /r "$APPDATA\\ZhiYuanAgent"');
    expect(unInstallBlock).toContain('--delete-app-data');
    expect(unInstallBlock).not.toContain('DELETE_APP_DATA_ON_UNINSTALL');
    expect(unInstallBlock).toContain('${ifNot} ${Errors}');
    const config = JSON.parse(fs.readFileSync(path.resolve('electron-builder.json'), 'utf8'));
    expect(config.nsis.deleteAppDataOnUninstall).toBe(false);
    // The decision is recomputed because customUnInstall runs before
    // uninstaller.nsh declares its own $isDeleteAppData variable, and the
    // macro must not rely on customUnInstallSection (file scope, where
    // runtime instructions are invalid).
    expect(installerScript).toContain('Var /GLOBAL zyDeleteRealAppData');
    expect(installerScript).not.toContain('customUnInstallSection');
  });

  test('delays old version cleanup until runtime links are ready', () => {
    const installerScript = fs.readFileSync(installerScriptPath, 'utf8');
    const cleanupScript = fs.readFileSync(
      path.resolve('scripts/installer/cleanup-after-install.ps1'),
      'utf8',
    );

    expect(installerScript.indexOf('Scheduling previous version cleanup')).toBeGreaterThan(
      installerScript.indexOf('RuntimeLinksReady:'),
    );
    expect(installerScript).toContain(
      '-File "$PLUGINSDIR\\cleanup-after-install.ps1" -InstallDir "$INSTDIR"',
    );
    expect(installerScript).not.toContain('Get-ChildItem -Path "$$INSTDIR.old*"');
    expect(installerScript).not.toContain('Get-ChildItem -Path "$INSTDIR.old*"');
    expect(cleanupScript).not.toContain('Get-ChildItem -Path "$InstallDir.old*"');
    expect(cleanupScript).toContain('[switch]$UseExactOldInstallPath');
    expect(cleanupScript).toContain('[regex]::Escape($installFull)');
    expect(cleanupScript).toContain('Assert-PhysicalDirectoryPath $backup');
    expect(cleanupScript).toContain('Remove-TreeWithoutFollowingLinks $target');
  });

  test('stages resumable user-Skill migration and stops before detach if preservation fails', () => {
    const installer = fs.readFileSync(installerScriptPath, 'utf8');
    const prepareStart = installer.indexOf('!macro PrepareExistingInstallForExtraction');
    const prepare = installer.slice(prepareStart, installer.indexOf('!macroend', prepareStart));
    const migration = prepare.indexOf('-File "$PLUGINSDIR\\migrate-user-skills.ps1"');
    const detach = prepare.indexOf('Detaching previous application version');
    expect(migration).toBeGreaterThan(0);
    expect(detach).toBeGreaterThan(migration);
    expect(prepare.slice(migration, detach)).toContain('${If} $0 != "0"');
    expect(prepare.slice(migration, detach)).toContain('SetErrorLevel 1');
    expect(prepare.slice(migration, detach)).toContain('Quit');
    expect(prepare).not.toContain('Copy-Item');
    expect(prepare).toContain(
      '-Source "$INSTDIR\\resources\\SKILLs" -Destination "$APPDATA\\ZhiYuanAgent\\SKILLs"',
    );
    const init = installer.slice(
      installer.indexOf('!macro customInit'),
      installer.indexOf('!macro StageOfflineComponentMetadata'),
    );
    expect(init.indexOf('File /oname=migrate-user-skills.ps1')).toBeGreaterThan(0);
    expect(init.indexOf('File /oname=migrate-user-skills.ps1')).toBeLessThan(
      init.indexOf('!insertmacro PrepareExistingInstallForExtraction SILENT'),
    );
  });

  test('stops processes by install-root path prefix so orphaned sidecars cannot block setup', () => {
    const installerScript = fs.readFileSync(installerScriptPath, 'utf8');

    expect(installerScript.indexOf('!macro StopAppProcesses')).toBeGreaterThan(-1);
    expect(installerScript.indexOf('!macro StopAppProcesses')).toBeLessThan(
      installerScript.indexOf('!macro customInit'),
    );
    expect(installerScript.match(/!insertmacro StopAppProcesses/g)).toHaveLength(4);

    const macroStart = installerScript.indexOf('!macro StopAppProcesses');
    const macroBlock = installerScript.slice(
      macroStart,
      installerScript.indexOf('!macroend', macroStart),
    );
    expect(macroBlock).toContain('-File "$PLUGINSDIR\\manage-install-processes.ps1"');
    expect(macroBlock).toContain('-InstallDir "$INSTDIR"');
    expect(macroBlock).toContain('$LOCALAPPDATA\\ZhiYuanAgent\\runtimes');
    expect(macroBlock).not.toContain('-Command');
    expect(macroBlock).toContain('GetCurrentProcessId');
    expect(macroBlock).toContain('-SelfPid $9 -Mode stop');
    const processScript = fs.readFileSync(
      path.resolve('scripts/installer/manage-install-processes.ps1'),
      'utf8',
    );
    expect(processScript).toContain('Get-CimInstance Win32_Process');
    expect(processScript).toContain('TrimEnd([char]0x5c) + [char]0x5c');
    expect(processScript).toContain('OrdinalIgnoreCase');
    expect(processScript).toContain('Stop-Process -Id $process.ProcessId -Force');
    expect(processScript).toContain('$_.ProcessId -ne $SelfPid');

    const customInitBlock = installerScript.slice(
      installerScript.indexOf('!macro customInit'),
      installerScript.indexOf('!macroend', installerScript.indexOf('!macro customInit')),
    );
    expect(customInitBlock).not.toContain('!insertmacro StopAppProcesses');
    const prepareMacroStart = installerScript.indexOf('!macro PrepareExistingInstallForExtraction');
    const prepareMacroBlock = installerScript.slice(
      prepareMacroStart,
      installerScript.indexOf('!macroend', prepareMacroStart),
    );
    expect(prepareMacroBlock).toContain('!insertmacro StopAppProcesses');
    // Silent installs never show pages, so the committed-work macro must run
    // straight from .onInit; interactive installs defer it to the page leave.
    expect(customInitBlock).toContain('${If} ${Silent}');
    expect(customInitBlock).toContain('!insertmacro PrepareExistingInstallForExtraction SILENT');
    const customUnInitBlock = installerScript.slice(
      installerScript.indexOf('!macro customUnInit'),
      installerScript.indexOf('!macroend', installerScript.indexOf('!macro customUnInit')),
    );
    expect(customUnInitBlock).toContain('!insertmacro ValidateInstallRoot uninstall');
    expect(customUnInitBlock).not.toContain('!insertmacro StopAppProcesses');
    // The interactive page leave callback lives in the UI include; it must run
    // the same committed-work macro.
    const pagesScript = fs.readFileSync(path.resolve('scripts/installer-ui/zy-pages.nsh'), 'utf8');
    const pageLeaveStart = pagesScript.indexOf('Function ZYHeroLeave');
    const pageLeaveBlock = pagesScript.slice(
      pageLeaveStart,
      pagesScript.indexOf('FunctionEnd', pageLeaveStart),
    );
    expect(pageLeaveBlock).toContain(
      '!insertmacro PrepareExistingInstallForExtraction INTERACTIVE',
    );
    // Re-preparing only when the directory changed keeps the guard useful when
    // the user goes back, changes $INSTDIR and leaves again.
    expect(prepareMacroBlock).toContain('${If} $preparedInstallRoot != $INSTDIR');

    expect(installerScript).not.toContain('Stop-Process -Name 知远');
    expect(installerScript).not.toContain('Get-Process node');

    // Null-ExecutablePath fallback (elevated/protected processes) must include
    // app-specific nested sidecars without blindly matching generic tools.
    for (const sidecar of [
      'magpie.exe',
      'engram.exe',
      'job-runner.exe',
      'cc-connect-sidecar.exe',
    ]) {
      expect(processScript).toContain(`'${sidecar}'`);
    }
    expect(processScript).not.toContain("'python.exe'");
    expect(processScript).not.toContain("'node.exe'");
  });

  test('keeps every destructive pre-flight step out of the interactive init path', () => {
    const installerScript = fs.readFileSync(installerScriptPath, 'utf8');
    const customInitBlock = installerScript.slice(
      installerScript.indexOf('!macro customInit'),
      installerScript.indexOf('!macroend', installerScript.indexOf('!macro customInit')),
    );

    // Cancelling at any wizard page must leave the running application and
    // its installation directory untouched; those steps only run once the
    // user commits (see PrepareExistingInstallForExtraction).
    for (const destructive of ['StopAppProcesses', 'Detaching previous application version']) {
      expect(customInitBlock).not.toContain(destructive);
    }
    expect(customInitBlock).not.toContain('skill-migration-complete');

    // The timing log appends across runs with an explicit run marker, and the
    // previously uninstrumented application-files span gets its own marker.
    expect(customInitBlock).toContain('phase=run-start');
    expect(customInitBlock).toContain('!insertmacro OpenTimingLogForAppend $8');
    expect(installerScript).not.toMatch(
      /FileOpen \$8 "\$APPDATA\\ZhiYuanAgent\\install-timing\.log" w/,
    );
    const customInstallBlock = installerScript.slice(
      installerScript.indexOf('!macro customInstall'),
      installerScript.indexOf('CustomInstallStartMarked:'),
    );
    expect(customInstallBlock).toContain('phase=custom-install-start app_files_ms=$R6');
    // Long nsExec spans must stay visible to the user instead of freezing
    // the progress page.
    expect(installerScript).toContain('ShowInstDetails show');
    expect(installerScript).not.toContain('ShowInstDetails nevershow');
  });

  test('distinguishes a locked install directory from a running app with translated messages', () => {
    const installerScript = fs.readFileSync(installerScriptPath, 'utf8');

    // A failed detach must be diagnosed: processes are counted first, and the
    // retry dialog uses cause-specific LangStrings instead of the misleading
    // electron-builder "cannot be closed" message. Labels carry the macro
    // token because the macro is compiled once per invocation mode.
    expect(installerScript).toContain('!macro CountInstallDirProcesses RESULT');
    expect(installerScript).toContain('OldInstallDetachRetry_${TOKEN}');
    expect(installerScript).toContain('!insertmacro CountInstallDirProcesses $R0');
    expect(installerScript).toContain(
      'MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(ZY_APP_UNCLOSABLE)"',
    );
    expect(installerScript).toContain(
      'MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(ZY_DIR_OCCUPIED)"',
    );
    // Cancelling must leave the installer outright with a non-zero exit code;
    // Abort inside a page-leave callback would only cancel the page change.
    const detachStart = installerScript.indexOf('Detaching previous application version');
    const detachBlock = installerScript.slice(
      detachStart,
      installerScript.indexOf('!insertmacro ForgetOldInstallRegistry', detachStart),
    );
    expect(detachBlock).toContain(
      'System::Call \'kernel32::MoveFileExW(w "$INSTDIR", w "$3", i 0) i .r0 ?e\'',
    );
    // MoveFileExW writes its BOOL result into $0 (.r0), never $R0. Checking $R0
    // made the entire retry & abort path dead code and caused in-place overwrites.
    expect(detachBlock).toContain('Pop $R8\n      ${If} $0 == 0');
    expect(detachBlock).not.toContain('${If} $R0 == 0');
    expect(detachBlock).toContain('SetErrorLevel 1\n        Quit');
    expect(detachBlock).toContain('StrCpy $detachedOldInstallDir "$3"');

    // Messages ship an entry for every bundled NSIS language: zh-CN and
    // zh-TW translated, the rest on English fallback (makensis promotes an
    // unset-per-language LangString to a build error).
    const bundledLcids = [
      '1033',
      '1031',
      '1036',
      '3082',
      '2052',
      '1028',
      '1041',
      '1042',
      '1040',
      '1043',
      '1030',
      '1053',
      '1044',
      '1035',
      '1049',
      '2070',
      '1046',
      '1045',
      '1058',
      '1029',
      '1051',
      '1038',
      '1025',
      '1055',
      '1054',
      '1066',
    ];
    for (const message of ['ZY_APP_UNCLOSABLE', 'ZY_DIR_OCCUPIED']) {
      for (const lcid of bundledLcids) {
        expect(installerScript).toContain(`LangString ${message} ${lcid} `);
      }
    }

    // The detached previous version is unregistered so electron-builder skips
    // the legacy uninstaller whose exit code 2 caused the misleading dialog;
    // any uninstaller it still launches must not abort the installation.
    expect(installerScript).toContain('!macro ForgetOldInstallRegistry');
    expect(installerScript).toContain('!insertmacro ForgetOldInstallRegistry');
    expect(installerScript).toContain('DeleteRegKey HKCU "${UNINSTALL_REGISTRY_KEY}"');
    // The install-info key must survive: its InstallLocation is the only way
    // the next installer run rediscovers a custom directory. The macro runs
    // before extraction while electron-builder rewrites the key only after a
    // successful install, so deleting it lets an interrupted install strand
    // the path memory and silently revert to the default Programs directory.
    expect(installerScript).not.toContain('DeleteRegKey HKCU "${INSTALL_REGISTRY_KEY}"');
    expect(installerScript).not.toContain('DeleteRegKey HKLM "${INSTALL_REGISTRY_KEY}"');
    expect(installerScript).toContain('!macro customUnInstallCheck');
    expect(installerScript).toContain('!macro customUnInstallCheckCurrentUser');
  });

  test('removes only owned component caches without following directory links', () => {
    const installerScript = fs.readFileSync(installerScriptPath, 'utf8');
    const uninstallBlock = installerScript.slice(
      installerScript.indexOf('!macro customUnInstall\n'),
    );
    const uninstallCleanupScript = fs.readFileSync(
      path.resolve('scripts/installer/uninstall-cleanup.ps1'),
      'utf8',
    );

    // The NSIS macro now only stages and -File-invokes the shared script.
    expect(uninstallBlock).toContain(
      '-File "$PLUGINSDIR\\uninstall-cleanup.ps1" -InstallDir "$INSTDIR" -RuntimeRoot "$LOCALAPPDATA\\ZhiYuanAgent\\runtimes"',
    );
    expect(uninstallBlock).toContain('SetOutPath "$TEMP"');
    expect(uninstallBlock).toContain('Pop $0');
    expect(uninstallBlock.indexOf('SetOutPath "$TEMP"')).toBeLessThan(
      uninstallBlock.indexOf("nsExec::ExecToLog 'powershell"),
    );
    // Unknown/retired folders are not application-owned. Reclaim only current
    // components with a matching completion record and never traverse links.
    expect(uninstallCleanupScript).toContain('Assert-PhysicalPath $RuntimeRoot');
    expect(uninstallCleanupScript).toContain('Remove-TreeWithoutFollowingLinks');
    expect(uninstallCleanupScript).toContain("$version.Name -cnotmatch '^[0-9a-f]{64}\\z'");
    expect(uninstallCleanupScript).toContain('-cne $version.Name');
    expect(uninstallCleanupScript).toContain('[IO.FileAttributes]::ReparsePoint');
    for (const key of [
      'channel-runtime',
      'skills',
      'mcps',
      'portable-git',
      'python',
      'skill-python',
      'uv',
    ]) {
      expect(uninstallCleanupScript).toContain(`'${key}'`);
    }
    expect(uninstallCleanupScript).not.toContain('cmd /d /c rd /s /q');
    expect(uninstallCleanupScript).not.toContain(
      'Remove-Item -LiteralPath $RuntimeRoot -Recurse -Force',
    );
    expect(uninstallCleanupScript).not.toContain(
      'Remove-Item -LiteralPath $legacyRoot -Recurse -Force',
    );
  });

  test('waits for the spawned NSIS uninstaller to remove managed roots', () => {
    const smokeScript = fs.readFileSync(installerSmokeScriptPath, 'utf8');

    expect(smokeScript).toContain('function Wait-ForUninstallCompletion');
    expect(smokeScript).toContain("$_.Name -like 'Un_*.exe'");
    expect(smokeScript).toContain('Wait-ForUninstallCompletion $installRoot $runtimeRoot 300');
    expect(
      smokeScript.indexOf('Wait-ForUninstallCompletion $installRoot $runtimeRoot 300'),
    ).toBeGreaterThan(
      smokeScript.indexOf("Invoke-Installer $uninstallers[0].FullName 'uninstall'"),
    );
  });
});

describe('NSIS visual assets', () => {
  test('generates every branded bitmap the custom UI references', () => {
    const brandAssetScript = fs.readFileSync(brandAssetScriptPath, 'utf8');
    const themeScript = fs.readFileSync(path.resolve('scripts/installer-ui/zy-theme.nsh'), 'utf8');
    const pagesScript = fs.readFileSync(path.resolve('scripts/installer-ui/zy-pages.nsh'), 'utf8');
    const assetDir = path.resolve('build/installer-assets');

    // The generator owns all artwork; no MUI chrome bitmap helpers remain.
    for (const legacy of ['drawAppIcon(', 'sidebarIconPath', 'headerIconPath']) {
      expect(brandAssetScript).not.toContain(legacy);
    }
    for (const generatorFn of [
      'drawBackground',
      'drawBar',
      'drawWordmark',
      'drawDoneGlyph',
      'drawSide',
      'FLAT_ZONE_TOP',
    ]) {
      expect(brandAssetScript).toContain(generatorFn);
    }

    // Every asset referenced by the theme/pages exists on disk and is
    // produced by the generator (license.txt is a straight LICENSE copy).
    const referenced = new Set<string>();
    for (const script of [themeScript, pagesScript]) {
      for (const match of script.matchAll(/\$\{ZY_ASSET_([A-Z_]+)\}/g)) {
        referenced.add(match[1]);
      }
    }
    const fileByKey: Record<string, string> = {
      BAND: 'zy-band.bmp',
      BG: 'zy-bg.bmp',
      WORDMARK: 'zy-wordmark.bmp',
      BAR_FILL: 'zy-bar-fill.bmp',
      BAR_DONE: 'zy-bar-complete.bmp',
      BAR_TRACK: 'zy-bar-track.bmp',
      DONE: 'zy-done.bmp',
      LICENSE: 'license.txt',
    };
    expect([...referenced].sort()).toEqual(Object.keys(fileByKey).sort());
    for (const [key, file] of Object.entries(fileByKey)) {
      expect(fs.existsSync(path.join(assetDir, file)), `${key} -> ${file}`).toBe(true);
      if (key !== 'LICENSE') {
        expect(brandAssetScript).toContain(`'${file}'`);
      }
    }
    expect(brandAssetScript).toContain('copyFileSync(licenseSource, licenseTarget)');
  });
});

describe('NSIS custom installer UI wiring', () => {
  const installerScript = fs.readFileSync(path.resolve('scripts/nsis-installer.nsh'), 'utf8');
  const themeScript = fs.readFileSync(path.resolve('scripts/installer-ui/zy-theme.nsh'), 'utf8');
  const pagesScript = fs.readFileSync(path.resolve('scripts/installer-ui/zy-pages.nsh'), 'utf8');

  test('replaces the native directory page and wires the custom pages', () => {
    // The native directory page is withdrawn; the hero page hosts the
    // install-location row instead.
    expect(installerScript).toContain('!undef allowToChangeInstallationDirectory');
    expect(installerScript).not.toContain('MUI_PAGE_DIRECTORY');
    expect(installerScript).not.toContain('MUI_PAGE_WELCOME');
    expect(installerScript).not.toContain('LocalInferencePageCreate');

    // Page hook macros consumed by the assisted template.
    expect(installerScript).toContain('Page custom ZYHeroCreate ZYHeroLeave');
    expect(installerScript).toContain('Page custom ZYFinishCreate ZYFinishLeave');
    // Uninstaller page callbacks carry the un. prefix in the uninstaller
    // build via ZY_UNPREFIX.
    expect(installerScript).toContain(
      'UninstPage custom ${ZY_UNPREFIX}ZYUnWelcomeCreate ${ZY_UNPREFIX}ZYUnWelcomeLeave',
    );
    // The old options page is gone; its hook only injects the instfiles
    // page callbacks now (MUI undefines MUI_PAGE_CUSTOMFUNCTION_* after each
    // page insertion, so the SHOW/LEAVE defines must be re-created at every
    // insertion point).
    const afterChangeDirStart = installerScript.indexOf('!macro customPageAfterChangeDir');
    const afterChangeDir = installerScript.slice(
      afterChangeDirStart,
      installerScript.indexOf('!macroend', afterChangeDirStart),
    );
    expect(afterChangeDir).toContain(
      '!define MUI_PAGE_CUSTOMFUNCTION_SHOW ${ZY_UNPREFIX}ZY_MuiPageShow',
    );
    expect(afterChangeDir).toContain('!define MUI_PAGE_CUSTOMFUNCTION_LEAVE ZY_MuiPageLeave');
    expect(afterChangeDir).not.toContain('Page custom');
    // Install-mode page: skipped unless a per-machine installation exists.
    expect(installerScript).toContain('!macro customInstallMode');
    expect(installerScript).toContain('StrCpy $isForceCurrentInstall "1"');
    // The native uninstaller finish page gets the branded side art.
    expect(installerScript).toContain('!define MUI_UNWELCOMEFINISHPAGE_BITMAP');
    expect(installerScript).toContain('!macro customUninstallPage');
  });

  test('declares one progress phase per customInstall stage boundary', () => {
    expect(installerScript.match(/!insertmacro ZY_ProgressPhase /g)).toHaveLength(10);
    for (const phase of [
      'VALIDATING',
      'STAGING',
      'EXPANDING',
      'ACTIVATING',
      'CONNECTING',
      'VERIFYING',
      'VC',
      'CLEANUP',
      'FINALIZING',
      'DONE',
    ]) {
      expect(installerScript).toContain(`!insertmacro ZY_ProgressPhase ${phase} `);
      expect(pagesScript).toContain(`ZY_LangString ZY_PHASE_${phase}`);
    }
    // The macro no-ops under /S and swaps in the complete art at 100%.
    const phaseMacro = themeScript.slice(
      themeScript.indexOf('!macro ZY_ProgressPhase TOKEN TEXT'),
      themeScript.indexOf('!macroend', themeScript.indexOf('!macro ZY_ProgressPhase TOKEN TEXT')),
    );
    expect(phaseMacro).toContain('${IfNot} ${Silent}');
    expect(phaseMacro).toContain('ShowWindow $zyComplete ${SW_SHOW}');
  });

  test('keeps UI code out of the silent execution paths', () => {
    // customInit/customUnInit also run for /S: only file staging is allowed.
    for (const macro of ['!macro customInit', '!macro customUnInit']) {
      const start = installerScript.indexOf(macro);
      const block = installerScript.slice(start, installerScript.indexOf('!macroend', start));
      for (const gui of [
        'nsDialogs::Create',
        'CreateWindowEx',
        'ZY_BgInit',
        'BgImage::',
        'ZY_ProgressPhase',
        'nsDialogs::Show',
      ]) {
        expect(block, `${macro} must not contain ${gui}`).not.toContain(gui);
      }
      expect(block).toContain('!insertmacro ZY_StageUiAssets');
    }
    // Staging must leave $OUTDIR (and with it the process CWD) at $PLUGINSDIR:
    // customInit runs before PrepareExistingInstallForExtraction, and a
    // SetOutPath $INSTDIR there would create-and-lock the install root, which
    // trips the detach check on cold installs ("$INSTDIR\*.*" matches an
    // empty directory) and breaks the detach rename (CI cold-install exit 2).
    const stageMacro = themeScript.slice(
      themeScript.indexOf('!macro ZY_StageUiAssets'),
      themeScript.indexOf('!macroend', themeScript.indexOf('!macro ZY_StageUiAssets')),
    );
    expect(stageMacro).toContain('SetOutPath "$PLUGINSDIR"');
    expect(stageMacro).not.toContain('SetOutPath $INSTDIR');
    // The phase macro itself no-ops under /S (it lives in the theme file).
    expect(themeScript).toContain('${IfNot} ${Silent}');
    // The license text is guarded at compile time and the link degrades to a
    // notice when it was not staged.
    expect(themeScript).toContain(
      '!if /fileexists "${PROJECT_DIR}\\build\\installer-assets\\license.txt"',
    );
    expect(pagesScript).toContain('$(ZY_LICENSE_MISSING)');
  });

  test('ships an entry for every bundled language on the new strings', () => {
    // The string table is emitted through ZY_LangString helpers: three
    // translated LCIDs inline plus one shared English block that must list
    // every remaining bundled LCID, so verify the macro bodies instead of
    // expanded lines.
    const enBlock = pagesScript.slice(
      pagesScript.indexOf('!macro ZY_LangStringEn NAME VALUE'),
      pagesScript.indexOf('!macroend', pagesScript.indexOf('!macro ZY_LangStringEn NAME VALUE')),
    );
    const zhBlock = pagesScript.slice(
      pagesScript.indexOf('!macro ZY_LangString NAME ZHCN ZHTW EN'),
      pagesScript.indexOf(
        '!macroend',
        pagesScript.indexOf('!macro ZY_LangString NAME ZHCN ZHTW EN'),
      ),
    );
    const englishFallbackLcids = [
      '1033',
      '1031',
      '1036',
      '3082',
      '1041',
      '1042',
      '1040',
      '1043',
      '1030',
      '1053',
      '1044',
      '1035',
      '1049',
      '2070',
      '1046',
      '1045',
      '1058',
      '1029',
      '1038',
      '1025',
      '1055',
      '1054',
      '1066',
      '1051',
    ];
    for (const lcid of englishFallbackLcids) {
      expect(enBlock).toContain(`LangString \${NAME} ${lcid} `);
    }
    expect(zhBlock).toContain('LangString ${NAME} 2052 ');
    expect(zhBlock).toContain('LangString ${NAME} 1028 ');
    // 2052/1028 must not be duplicated in the English fallback block.
    expect(enBlock).not.toContain('${NAME} 2052 ');
    expect(enBlock).not.toContain('${NAME} 1028 ');
    // Every UI key goes through the trilingual macro.
    expect(pagesScript.match(/!insertmacro ZY_LangString ZY_/g)!.length).toBeGreaterThanOrEqual(25);
  });

  test('registers the vendored StdUtils plugin bundle only for preview compiles', () => {
    // Packaged builds (installer AND uninstaller passes) must NOT register the
    // vendored bundle themselves: electron-builder already pins its plugin dir
    // to the same bundle via ELECTRON_BUILDER_NSIS_RESOURCES_DIR, and makensis
    // 3 aborts with "Plugin command ... conflicts with a plugin in another
    // directory" when StdUtils.dll is reachable through two differently
    // spelled paths (the uninstaller pass lacks PROJECT_DIR, so the relative
    // fallback below resolves differently from electron-builder's absolute
    // registration). Standalone preview compiles have no electron-builder
    // header, so they register the vendored bundle behind ZY_PREVIEW, before
    // the first plugin call. This ordering alone does not make packaged builds
    // safe — electron-builder's own registration races the include of this
    // file; see the body-time emission test below.
    const firstPluginCall = Math.min(
      pagesScript.indexOf('${if} ${isUpdated}'),
      pagesScript.indexOf('${StdUtils.ExecShellAsUser} $1'),
    );
    const pluginDir = pagesScript.indexOf(
      '!addplugindir /x86-unicode "${PROJECT_DIR}\\build\\nsis-resources\\plugins\\x86-unicode"',
    );
    expect(pluginDir).toBeGreaterThanOrEqual(0);
    expect(firstPluginCall).toBeGreaterThan(pluginDir);
    expect(pagesScript.indexOf('!ifdef ZY_PREVIEW')).toBeLessThan(pluginDir);
    expect(pagesScript.indexOf('!endif', pluginDir)).toBeGreaterThan(pluginDir);
    expect(
      fs.existsSync(path.resolve('build/nsis-resources/plugins/x86-unicode/StdUtils.dll')),
    ).toBe(true);
  });

  test('emits the only plugin-calling page callback from body-time code', () => {
    // ZYFinishLeave is the only page callback that reaches the StdUtils plugin
    // (${isUpdated} and ${StdUtils.ExecShellAsUser}). electron-builder
    // registers that plugin's directory from a task concurrent with the
    // header-time !include of zy-pages.nsh (NsisTarget.js
    // computeCommonInstallerScriptHeader), so the !addplugindir line can land
    // after this file has been compiled and makensis aborts the packaged build
    // with "Plugin not found, cannot call StdUtils::TestParameter".
    // Re-registering the vendored bundle from here is not an option (duplicate
    // plugin directory), so the definition must be emitted through
    // customFinishPage — installer body, once the header is complete. That is
    // where electron-builder defines its own equivalent StartApp function.
    const code = pagesScript.replace(/^\s*;.*$/gm, '');
    const macroStart = code.indexOf('!macro ZY_DefineFinishLeave');
    const functionStart = code.indexOf('Function ZYFinishLeave');
    const macroEnd = code.indexOf('!macroend', functionStart);
    expect(macroStart).toBeGreaterThanOrEqual(0);
    expect(functionStart).toBeGreaterThan(macroStart);
    expect(macroEnd).toBeGreaterThan(functionStart);
    // No header-time plugin call may survive anywhere above the macro.
    for (const marker of ['${StdUtils.', '${if} ${isUpdated}']) {
      expect(code.indexOf(marker)).toBeGreaterThan(macroStart);
    }

    const hookStart = installerScript.indexOf('!macro customFinishPage');
    const hookEnd = installerScript.indexOf('!macroend', hookStart);
    const insertion = installerScript.indexOf('!insertmacro ZY_DefineFinishLeave');
    const page = installerScript.indexOf('Page custom ZYFinishCreate ZYFinishLeave');
    expect(hookStart).toBeGreaterThanOrEqual(0);
    expect(insertion).toBeGreaterThan(hookStart);
    expect(page).toBeGreaterThan(insertion);
    expect(page).toBeLessThan(hookEnd);

    // The preview harness mirrors the production insertion sequence.
    expect(fs.readFileSync(path.resolve('scripts/installer-ui/preview.nsi'), 'utf8')).toContain(
      '!insertmacro ZY_DefineFinishLeave',
    );
  });

  test('drops the legacy MUI chrome bitmaps from the packaging config', () => {
    const builderConfig = fs.readFileSync(path.resolve('electron-builder.json'), 'utf8');
    expect(builderConfig).not.toContain('installerHeader');
    expect(builderConfig).not.toContain('installerSidebar');
    expect(builderConfig).not.toContain('uninstallerSidebar');
    expect(builderConfig).toContain('"include": "scripts/nsis-installer.nsh"');
    for (const legacy of [
      'installerHeader.bmp',
      'installerSidebar.bmp',
      'uninstallerSidebar.bmp',
    ]) {
      expect(fs.existsSync(path.resolve('build/installer-assets', legacy))).toBe(false);
    }
  });
});
