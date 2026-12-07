import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

const installerScriptPath = path.resolve('scripts/nsis-installer.nsh');

describe('NSIS upgrade, detach, rollback, and process stop flow', () => {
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
    expect(failureBlock).toContain('SetOutPath "${ZY_APPDATA_DIR}\\installer-tmp"');
    expect(failureBlock).toContain('[IO.FileAttributes]::ReparsePoint');
    expect(failureBlock).toContain(
      'System::Call \'kernel32::MoveFileExW(w "$detachedOldInstallDir", w "$INSTDIR", i 0) i .r0 ?e\'',
    );
    expect(failureBlock).toContain('Pop $R8\n        ${If} $0 == 0');
    expect(failureBlock).toContain('Delete "${ZY_APPDATA_DIR}\\old-install-path.txt"');
    expect(failureBlock.indexOf('RestoreDetachedInstallRetry:')).toBeLessThan(
      failureBlock.indexOf('Abort'),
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
    expect(macroBlock).toContain('-RuntimeRoot "${ZY_RUNTIME_DIR}"');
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
    // Interactive installs defer PrepareExistingInstallForExtraction to
    // MUI_PAGE_INSTFILES SHOW (after instFilesPre finalizes $INSTDIR).
    const afterChangeStart = installerScript.indexOf('!macro customPageAfterChangeDir');
    const afterChangeBlock = installerScript.slice(
      afterChangeStart,
      installerScript.indexOf('!macroend', afterChangeStart),
    );
    expect(afterChangeBlock).toContain('Function ZYPrepareForInstall');
    expect(afterChangeBlock).toContain(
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

    // Messages go through ZY_LangString, which ships an entry for every
    // bundled NSIS language (zh-CN and zh-TW translated, the rest English).
    for (const message of ['ZY_APP_UNCLOSABLE', 'ZY_DIR_OCCUPIED']) {
      expect(installerScript).toContain(`!insertmacro ZY_LangString ${message}`);
    }
    const langMacroStart = installerScript.indexOf('!macro ZY_LangStringEn NAME VALUE');
    const langMacroBlock = installerScript.slice(
      langMacroStart,
      installerScript.indexOf('!macroend', langMacroStart),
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
      expect(langMacroBlock).toContain(`LangString \${NAME} ${lcid} `);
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
});
