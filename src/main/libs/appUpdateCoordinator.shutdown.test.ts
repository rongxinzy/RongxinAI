import { generateKeyPairSync } from 'node:crypto';
import { afterEach, expect, test, vi } from 'vitest';
import { APP_UPDATE_TRUSTED_KEYS } from '../../shared/appUpdate/trustedKeys';
import type { SqliteStore } from '../sqliteStore';
import { AppUpdateCoordinator } from './appUpdateCoordinator';
import { type AppUpdateDownloader, DownloadInterruptedError } from './appUpdateDesyncDownloader';
import { manifestFetch, MemoryStore, signedManifest } from './appUpdateCoordinator.testHarness';

vi.mock('electron', () => ({
  app: { getVersion: () => '2026.7.1', getAppPath: () => process.cwd(), isPackaged: false },
  BrowserWindow: { getAllWindows: () => [] },
  net: { fetch: (...args: Parameters<typeof fetch>) => fetch(...args) },
}));
vi.mock('./appUpdateInstallReceipt', () => ({ readInstallResult: () => null }));

const platform = process.platform;
const arch = process.arch;
const trustedKeys = APP_UPDATE_TRUSTED_KEYS as Record<string, string>;

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform });
  Object.defineProperty(process, 'arch', { value: arch });
  delete trustedKeys['test-release-key'];
  vi.unstubAllGlobals();
});

test('shutdown pauses an active desync download and resolves promptly', async () => {
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  Object.defineProperty(process, 'arch', { value: 'arm64' });
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  trustedKeys['test-release-key'] = publicKey
    .export({ format: 'der', type: 'spki' })
    .toString('base64');
  vi.stubGlobal(
    'fetch',
    manifestFetch(
      signedManifest(privateKey, {
        version: '2026.7.2',
        platform: 'darwin',
        arch: 'arm64',
        variant: 'cpu',
      }),
    ),
  );

  const pauseSpy = vi.fn();
  const downloader: AppUpdateDownloader = {
    startDownload: () => {
      let rejectDownload!: (err: Error) => void;
      const promise = new Promise<never>((_res, rej) => {
        rejectDownload = rej;
      });
      return {
        promise,
        pause: () => {
          pauseSpy();
          rejectDownload(new DownloadInterruptedError('paused'));
        },
        cancel: () => {
          rejectDownload(new DownloadInterruptedError('cancelled'));
        },
      };
    },
    cleanupAfterSuccess: vi.fn(async () => undefined),
  };

  const coordinator = new AppUpdateCoordinator(
    new MemoryStore() as unknown as SqliteStore,
    downloader,
  );
  await coordinator.checkNow();
  await coordinator.shutdown();
  expect(pauseSpy).toHaveBeenCalledOnce();
});
