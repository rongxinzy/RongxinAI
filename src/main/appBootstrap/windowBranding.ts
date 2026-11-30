/** App icon resolution, Windows window icon and dev-mode taskbar branding. */
import fs from 'fs';
import path from 'path';
import { setImmediate as yieldToMain } from 'node:timers/promises';

import { app, shell, type BrowserWindow } from 'electron';

import { APP_USER_MODEL_ID } from '../appConstants';
import { getBranding } from '../../shared/branding';
import { runtimeAppName, WINDOWS_TASKBAR_APP_USER_MODEL_ID } from './appEnv';
import { findStaleTaskbarShortcuts, type StartMenuShortcut } from './windowsTaskbarShortcut';

export const PRELOAD_PATH = app.isPackaged
  ? path.join(__dirname, 'preload.js')
  : path.join(__dirname, '../dist-electron/preload.js');

// 获取应用图标路径（与安装包/桌面快捷方式保持一致，不复用系统托盘图标）
export const getAppIconPath = (): string | undefined => {
  if (process.platform !== 'win32' && process.platform !== 'linux') return undefined;
  if (app.isPackaged) {
    const packagedIconName = process.platform === 'win32' ? 'icon.ico' : 'icon.png';
    return path.join(process.resourcesPath, 'app-icons', packagedIconName);
  }

  // Custom editions keep their dev icons in build/icons-<edition>/.
  const edition = getBranding().editionId;
  const iconsDir =
    edition !== 'zhiyuan'
      ? path.join(__dirname, '..', 'build', `icons-${edition}`)
      : path.join(__dirname, '..', 'build', 'icons');

  // 2026/09/21 lixiang  开发态优先用 ico：任务栏按 Windows Shell 取图标，png 常仍显示 Electron 原子图。
  if (process.platform === 'win32') {
    const icoPath = path.join(iconsDir, 'win', 'icon.ico');
    if (fs.existsSync(icoPath)) return icoPath;
    const pngPath = path.join(iconsDir, 'png', '256x256.png');
    if (fs.existsSync(pngPath)) return pngPath;
    return undefined;
  }
  return path.join(iconsDir, 'png', '256x256.png');
};

export const applyWindowsWindowIcon = (window: BrowserWindow): void => {
  if (process.platform !== 'win32') return;
  const iconPath = getAppIconPath();
  if (!iconPath || !fs.existsSync(iconPath)) {
    console.warn('[Main] Windows app icon file is missing:', iconPath);
    return;
  }
  // Prefer path string — Electron updates both window and taskbar icons from it.
  window.setIcon(iconPath);
  console.log('[Main] Applied Windows window icon:', iconPath);
};

const START_MENU_MAX_DEPTH = 2;

const collectStartMenuShortcuts = async (programsDir: string): Promise<StartMenuShortcut[]> => {
  const shortcuts: StartMenuShortcut[] = [];
  const readDirectory = async (directory: string, depth: number): Promise<void> => {
    try {
      for await (const entry of await fs.promises.opendir(directory)) {
        const entryPath = path.join(directory, entry.name);
        // 旧版本地化目录（如「程序」）是 junction，isDirectory() 对它返回 false。
        if (entry.isDirectory()) {
          if (depth < START_MENU_MAX_DEPTH) await readDirectory(entryPath, depth + 1);
          continue;
        }
        if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.lnk')) continue;
        // Shell must run on Main, so give other startup work a turn between links.
        await yieldToMain();
        try {
          const details = shell.readShortcutLink(entryPath);
          shortcuts.push({
            shortcutPath: entryPath,
            appUserModelId: details.appUserModelId,
            target: details.target,
          });
        } catch {
          // 解析不了的快捷方式不归我们管。
        }
      }
    } catch {
      // The Start Menu folder can be missing or become unavailable during startup.
    }
  };
  await readDirectory(programsDir, 1);
  return shortcuts;
};

/**
 * 清理抢走任务栏身份的旧快捷方式：旧开发态写过一条指向 electron.exe、
 * 却使用产品 AUMID 的快捷方式（Electron.lnk），Windows 会把任务栏名称和
 * 图标解析到它，导致装好新版本后仍显示 Electron 原子图标。必须在创建窗口
 * 之前调用，任务栏才会按清理后的结果解析身份。
 */
export const prepareWindowsTaskbarIdentity = async (): Promise<void> => {
  if (process.platform !== 'win32') return;
  const programsDir = path.join(
    app.getPath('appData'),
    'Microsoft',
    'Windows',
    'Start Menu',
    'Programs',
  );
  try {
    // 打包态只用产品 AUMID；开发态连 .dev 一起清理，自己的开发快捷方式指向
    // 当前 electron.exe，不会被判定为残留。
    const appUserModelIds = app.isPackaged
      ? [WINDOWS_TASKBAR_APP_USER_MODEL_ID]
      : [WINDOWS_TASKBAR_APP_USER_MODEL_ID, APP_USER_MODEL_ID];
    const staleShortcuts = findStaleTaskbarShortcuts(await collectStartMenuShortcuts(programsDir), {
      execPath: process.execPath,
      appUserModelIds,
    });
    for (const shortcut of staleShortcuts) {
      await fs.promises.rm(shortcut.shortcutPath, { force: true });
      console.warn(
        '[Main] removed stale Start Menu shortcut claiming the taskbar identity:',
        shortcut.shortcutPath,
      );
    }
  } catch (error) {
    console.warn('[Main] failed to repair the Windows taskbar identity:', error);
  }
  if (!app.isPackaged) await writeDevelopmentTaskbarShortcut(programsDir);
};

/**
 * Windows 任务栏：开发态必须有一条「相同 AUMID + 知远 .ico」的开始菜单快捷方式。
 * 文件名只用 ASCII，避免控制台/文件系统编码把「知远 (开发).lnk」写成乱码后对不上。
 */
const writeDevelopmentTaskbarShortcut = async (programsDir: string): Promise<void> => {
  const iconPath = path.join(__dirname, '..', 'build', 'icons', 'win', 'icon.ico');
  try {
    await fs.promises.access(iconPath);
  } catch {
    console.warn('[Main] 知远 logo 不存在，无法绑定任务栏图标:', iconPath);
    return;
  }
  const shortcutPath = path.join(programsDir, 'ZhiYuan-Dev.lnk');
  try {
    await fs.promises.mkdir(programsDir, { recursive: true });
    // create：文件不存在时 replace 会失败且不抛错，快捷方式实际没写上，任务栏继续用原子图标缓存。
    const wrote = shell.writeShortcutLink(shortcutPath, 'create', {
      target: process.execPath,
      args: process.argv.slice(1).join(' '),
      cwd: process.cwd(),
      appUserModelId: WINDOWS_TASKBAR_APP_USER_MODEL_ID,
      icon: iconPath,
      iconIndex: 0,
      description: runtimeAppName,
    });
    if (!wrote) {
      console.warn('[Main] Failed to write Windows taskbar brand shortcut:', shortcutPath);
      return;
    }
    await fs.promises.access(shortcutPath);
    console.log('[Main] Windows taskbar brand shortcut ready:', shortcutPath, iconPath);
  } catch (error) {
    console.warn('[Main] Failed to write Windows taskbar brand shortcut:', error);
  }
};
