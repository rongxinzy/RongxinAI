import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

const installerScriptPath = path.resolve('scripts/nsis-installer.nsh');
const installerSmokeScriptPath = path.resolve('scripts/ci/windows-installer-smoke.ps1');
const elevatedActionsScriptPath = path.resolve('scripts/nsis-elevated-actions.ps1');
const offlineComponentsPath = path.resolve('scripts/nsis-offline-components.json');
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
      installerScript.match(/-TimingLogPath "\$\{ZY_APPDATA_DIR\}\\install-timing\.log"/g),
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
      '-File "$PLUGINSDIR\\activate-components.ps1" -PluginDir "$PLUGINSDIR" -RuntimeRoot "${ZY_RUNTIME_DIR}"',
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
      '-File "$PLUGINSDIR\\uninstall-cleanup.ps1" -InstallDir "$INSTDIR" -RuntimeRoot "${ZY_RUNTIME_DIR}"',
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
        '  FileOpen ${HANDLE} "${ZY_APPDATA_DIR}\\install-timing.log" a\n' +
        '  FileSeek ${HANDLE} 0 END\n' +
        '!macroend',
    );
    expect(installerScript).not.toMatch(
      /^\s*FileOpen \$\d+ "\$\{ZY_APPDATA_DIR\}\\install-timing\.log" a$/m,
    );
    expect(installerScript.match(/!insertmacro OpenTimingLogForAppend \$[28]/g)).toHaveLength(15);
  });

  test('keeps local inference fully in-app instead of an installer option', () => {
    const installerScript = fs.readFileSync(installerScriptPath, 'utf8');

    // The only installer-side touch is cleaning a stale marker from older
    // installers so it never redirects a fresh install's first launch.
    expect(installerScript).toContain(
      'Delete "${ZY_APPDATA_DIR}\\pending-local-inference-install"',
    );
    expect(installerScript).not.toContain(
      'FileOpen $2 "${ZY_APPDATA_DIR}\\pending-local-inference-install"',
    );
    expect(installerScript).not.toContain('Var /GLOBAL installLocalInference');
    expect(installerScript).not.toContain('MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2');
    expect(installerScript).not.toContain('install-llamacpp-backend-nsis.cjs');
    expect(installerScript).not.toContain('llamacpp-backends\\manifest.json');

    // Interactive installs invoke PrepareExistingInstallForExtraction on
    // entering MUI_PAGE_INSTFILES (after stock directory selection).
    expect(installerScript).toContain('Function ZYPrepareForInstall');
    expect(installerScript).toContain(
      '!insertmacro PrepareExistingInstallForExtraction INTERACTIVE',
    );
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
  });

  test('uninstall preserves userData unless deletion is explicitly requested', () => {
    const installerScript = fs.readFileSync(installerScriptPath, 'utf8');

    const unInstallStart = installerScript.indexOf('!macro customUnInstall\n');
    const unInstallBlock = installerScript.slice(
      unInstallStart,
      installerScript.indexOf('!macroend', unInstallStart),
    );
    expect(unInstallBlock).toContain('RMDir /r "${ZY_APPDATA_DIR}"');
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
      '-Source "$INSTDIR\\resources\\SKILLs" -Destination "${ZY_APPDATA_DIR}\\SKILLs"',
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
      '-File "$PLUGINSDIR\\uninstall-cleanup.ps1" -InstallDir "$INSTDIR" -RuntimeRoot "${ZY_RUNTIME_DIR}"',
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

describe('NSIS lean native uninstaller & retired GDI UI', () => {
  const installerScript = fs.readFileSync(path.resolve('scripts/nsis-installer.nsh'), 'utf8');

  test('isolates Standard and Enterprise AppData and Runtime paths across NSIS macros', () => {
    expect(installerScript).toContain('!if "${APP_ID}" == "com.zhiyuanagent.enterprise"');
    expect(installerScript).toContain('!define ZY_APPDATA_DIR "$APPDATA\\ZhiYuanAgentEnterprise"');
    expect(installerScript).toContain(
      '!define ZY_RUNTIME_DIR "$LOCALAPPDATA\\ZhiYuanAgentEnterprise\\runtimes"',
    );
    expect(installerScript).toContain('!define ZY_APPDATA_DIR "$APPDATA\\ZhiYuanAgent"');
    expect(installerScript).toContain(
      '!define ZY_RUNTIME_DIR "$LOCALAPPDATA\\ZhiYuanAgent\\runtimes"',
    );
  });

  test('retires the legacy NSIS custom GDI UI and bitmap assets while keeping native uninstall logic', () => {
    expect(fs.existsSync(path.resolve('scripts/installer-ui'))).toBe(false);
    expect(fs.existsSync(path.resolve('scripts/generate-nsis-brand-assets.cjs'))).toBe(false);
    expect(fs.existsSync(path.resolve('build/installer-assets'))).toBe(false);
    expect(installerScript).not.toContain('zy-theme.nsh');
    expect(installerScript).not.toContain('zy-pages.nsh');
    expect(installerScript).not.toContain('ZYHeroCreate');
    expect(installerScript).not.toContain('ZYFinishCreate');
    expect(installerScript).not.toContain('ZYUnWelcomeCreate');
    expect(installerScript).not.toContain('ZY_StageUiAssets');
    expect(installerScript).not.toContain('ZY_ProgressPhase');
    expect(installerScript).toContain('!macro customInstallMode');
    expect(installerScript).toContain('StrCpy $isForceCurrentInstall "1"');
    expect(installerScript).toContain('!macro customUnInit');
    expect(installerScript).toContain('!macro customUnInstall');
  });

  test('keeps UI code out of the silent execution paths', () => {
    for (const macro of ['!macro customInit', '!macro customUnInit']) {
      const start = installerScript.indexOf(macro);
      const block = installerScript.slice(start, installerScript.indexOf('!macroend', start));
      for (const gui of ['nsDialogs::Create', 'CreateWindowEx', 'BgImage::', 'nsDialogs::Show']) {
        expect(block, `${macro} must not contain ${gui}`).not.toContain(gui);
      }
    }
  });

  test('ships an entry for every bundled language on NSIS safety strings', () => {
    const enBlock = installerScript.slice(
      installerScript.indexOf('!macro ZY_LangStringEn NAME VALUE'),
      installerScript.indexOf(
        '!macroend',
        installerScript.indexOf('!macro ZY_LangStringEn NAME VALUE'),
      ),
    );
    const zhBlock = installerScript.slice(
      installerScript.indexOf('!macro ZY_LangString NAME ZHCN ZHTW EN'),
      installerScript.indexOf(
        '!macroend',
        installerScript.indexOf('!macro ZY_LangString NAME ZHCN ZHTW EN'),
      ),
    );
    for (const lcid of [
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
    ]) {
      expect(enBlock).toContain(`LangString \${NAME} ${lcid} `);
    }
    expect(zhBlock).toContain('LangString ${NAME} 2052 ');
    expect(zhBlock).toContain('LangString ${NAME} 1028 ');
    expect(enBlock).not.toContain('${NAME} 2052 ');
    expect(enBlock).not.toContain('${NAME} 1028 ');
  });

  test('drops the legacy MUI chrome bitmaps from the packaging config', () => {
    const builderConfig = fs.readFileSync(path.resolve('electron-builder.json'), 'utf8');
    expect(builderConfig).not.toContain('installerHeader');
    expect(builderConfig).not.toContain('installerSidebar');
    expect(builderConfig).not.toContain('uninstallerSidebar');
    expect(builderConfig).toContain('"include": "scripts/nsis-installer.nsh"');
  });

  test('hardens NSIS installs against Low Mandatory Level via pure native Win32 System::Call', () => {
    const integrityHelper = fs.readFileSync(
      path.resolve('scripts/installer/nsis-integrity.nsh'),
      'utf8',
    );
    const integrityHelperCode = integrityHelper.replace(/;[^\n]*/g, '');
    expect(integrityHelper).toContain('!ifndef BUILD_UNINSTALLER');
    expect(integrityHelper).toContain('Function ZY_CheckProcessIntegrity');
    expect(integrityHelper).toContain('Function ZY_SetMediumIntegrity');
    expect(integrityHelper).toContain('Function ZY_VerifyMediumIntegrity');
    expect(integrityHelper).toContain(
      'advapi32::SetNamedSecurityInfoW(w r3, i 1, i 0x10, p 0, p 0, p 0, p r6)',
    );
    expect(integrityHelper).toContain(
      'advapi32::GetNamedSecurityInfoW(w r2, i 1, i 0x10, p 0, p 0, p 0, *p .r4, *p .r3)',
    );
    expect(integrityHelper).toContain('IntOp $7 $7 & 0x08');
    expect(integrityHelper).toContain('kernel32::LocalFree(p r4)');
    expect(integrityHelper).toContain('kernel32::LocalFree(p r3)');
    expect(integrityHelperCode).not.toMatch(/0x40000000|PROTECTED_SACL_SECURITY_INFORMATION/i);
    expect(integrityHelperCode).not.toMatch(/Add-Type|powershell/i);

    expect(installerScript).toContain(
      '!include "${PROJECT_DIR}\\scripts\\installer\\nsis-integrity.nsh"',
    );
    expect(installerScript).toContain('!insertmacro ZY_LangString ZY_INTEGRITY_VERIFY_FAILED');

    const customInit = installerScript.slice(
      installerScript.indexOf('!macro customInit'),
      installerScript.indexOf('!macroend', installerScript.indexOf('!macro customInit')),
    );
    expect(customInit).toContain('Call ZY_CheckProcessIntegrity');

    const prepareStart = installerScript.indexOf('!macro PrepareExistingInstallForExtraction');
    const prepare = installerScript.slice(
      prepareStart,
      installerScript.indexOf('!macroend', prepareStart),
    );
    expect(prepare.indexOf('Call ZY_SetMediumIntegrity')).toBeGreaterThan(0);
    expect(prepare.indexOf('Call ZY_VerifyMediumIntegrity')).toBeGreaterThan(
      prepare.indexOf('Call ZY_SetMediumIntegrity'),
    );
    expect(prepare.indexOf('Call ZY_VerifyMediumIntegrity')).toBeLessThan(
      prepare.indexOf('!insertmacro ForgetOldInstallRegistry ${TOKEN}'),
    );
    expect(prepare).toContain('Delete "${ZY_APPDATA_DIR}\\old-install-path.txt"');

    const customInstallStart = installerScript.indexOf('!macro customInstall\n');
    const customInstall = installerScript.slice(
      customInstallStart,
      installerScript.indexOf('!macroend', customInstallStart),
    );
    expect(customInstall).toContain('Push "$INSTDIR"\n  Push "S:(ML;OICI;NW;;;ME)"');
    expect(customInstall).toContain('Push "${ZY_RUNTIME_DIR}"\n  Push "S:(ML;OICI;NW;;;ME)"');
    expect(customInstall).toContain(
      'Push "$INSTDIR\\${PRODUCT_FILENAME}.exe"\n  Push "S:(ML;;NW;;;ME)"',
    );
    expect(customInstall).toContain(
      'Push "$INSTDIR\\Uninstall ${PRODUCT_FILENAME}.exe"\n    Push "S:(ML;;NW;;;ME)"',
    );
    expect(customInstall).toContain('StrCpy $R9 "$(ZY_INTEGRITY_VERIFY_FAILED) $1"');
  });
});
