import path from 'node:path';
import { describe, expect, test } from 'vitest';

import {
  resolveAppResourcesDir,
  resolveDefaultToolchainsRoot,
  resolveOfflineSeedsDir,
  resolveToolchainsRoot,
} from './appPaths';

describe('appPaths', () => {
  test('resolves packaged vs development resources and offline seeds consistently', () => {
    const packagedRes = resolveAppResourcesDir({
      isPackaged: true,
      resourcesPath: '/opt/ZhiYuan/resources',
      appPath: '/opt/ZhiYuan/resources/app.asar',
    });
    expect(packagedRes).toBe('/opt/ZhiYuan/resources');
    expect(
      resolveOfflineSeedsDir({
        isPackaged: true,
        resourcesPath: '/opt/ZhiYuan/resources',
        appPath: '/opt/ZhiYuan/resources/app.asar',
      }),
    ).toBe(path.join('/opt/ZhiYuan/resources', 'offline-seeds'));

    const devRes = resolveAppResourcesDir({
      isPackaged: false,
      resourcesPath: '/electron/resources',
      appPath: '/repo/zhiyuan-agent',
    });
    expect(devRes).toBe(path.resolve('/repo/zhiyuan-agent', 'resources'));
  });

  test('isolates Standard, Enterprise, and Dev default toolchains roots on Windows', () => {
    const standard = resolveDefaultToolchainsRoot({
      isPackaged: true,
      platform: 'win32',
      isEnterprise: false,
      env: { LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local' },
      homeDir: 'C:\\Users\\Alice',
      userDataPath: 'C:\\Users\\Alice\\AppData\\Roaming\\ZhiYuanAgent',
    });
    const enterprise = resolveDefaultToolchainsRoot({
      isPackaged: true,
      platform: 'win32',
      isEnterprise: true,
      env: { LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local' },
      homeDir: 'C:\\Users\\Alice',
      userDataPath: 'C:\\Users\\Alice\\AppData\\Roaming\\ZhiYuanAgentEnterprise',
    });
    const dev = resolveDefaultToolchainsRoot({
      isPackaged: false,
      platform: 'win32',
      isEnterprise: false,
      env: { LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local' },
      homeDir: 'C:\\Users\\Alice',
      userDataPath: 'C:\\Users\\Alice\\AppData\\Roaming\\ZhiYuanAgentDev',
    });

    expect(standard).toBe(
      path.join('C:\\Users\\Alice\\AppData\\Local', 'ZhiYuanAgentData', 'toolchains'),
    );
    expect(enterprise).toBe(
      path.join('C:\\Users\\Alice\\AppData\\Local', 'ZhiYuanAgentEnterpriseData', 'toolchains'),
    );
    expect(dev).toContain('ZhiYuanAgentDev');
    expect(standard).not.toBe(enterprise);
    expect(standard).not.toBe(dev);
  });

  test('validates custom toolchains root and rejects filesystem root', () => {
    const custom = resolveToolchainsRoot('/tmp/custom-toolchains', {
      platform: 'darwin',
      userDataPath: '/Users/alice/Library/Application Support/ZhiYuanAgent',
      env: {},
    });
    expect(custom).toBe(path.resolve('/tmp/custom-toolchains'));

    expect(() =>
      resolveToolchainsRoot('/', {
        platform: 'darwin',
        userDataPath: '/Users/alice/Library/Application Support/ZhiYuanAgent',
        env: {},
      }),
    ).toThrow(/drive root/);
  });
});
