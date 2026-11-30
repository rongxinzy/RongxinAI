import { describe, expect, it, vi } from 'vitest';

import { prewarmWorkspacePythonIfEligible } from './piRuntimeSessionLaunch';

describe('prewarmWorkspacePythonIfEligible', () => {
  it('triggers background prepare for Work sessions with file tools enabled outside test env', async () => {
    const prepare = vi.fn().mockResolvedValue({
      pythonPath: '/venv/bin/python',
      environmentId: 'env-1',
      runtimeId: 'rt-1',
    });

    prewarmWorkspacePythonIfEligible(
      '/workspace/project',
      { chatMode: false, fileToolsEnabled: true },
      { env: {}, getService: () => ({ prepare, hasPreinstalledRuntime: () => true }) },
    );

    expect(prepare).toHaveBeenCalledTimes(1);
    expect(prepare).toHaveBeenCalledWith({ workspace: '/workspace/project' });
  });

  it('skips pre-warm when no bundled Python runtime is configured', () => {
    const prepare = vi.fn();

    prewarmWorkspacePythonIfEligible(
      '/workspace/project',
      { chatMode: false, fileToolsEnabled: true },
      { env: {}, getService: () => ({ prepare, hasPreinstalledRuntime: () => false }) },
    );

    expect(prepare).not.toHaveBeenCalled();
  });

  it('skips Chat sessions, text-only sessions, and empty workspaces', () => {
    const prepare = vi.fn();
    const getService = vi.fn(() => ({ prepare }));

    prewarmWorkspacePythonIfEligible(
      '/workspace/project',
      { chatMode: true, fileToolsEnabled: true },
      { env: {}, getService },
    );
    prewarmWorkspacePythonIfEligible(
      '/workspace/project',
      { chatMode: false, fileToolsEnabled: false },
      { env: {}, getService },
    );
    prewarmWorkspacePythonIfEligible(
      '',
      { chatMode: false, fileToolsEnabled: true },
      { env: {}, getService },
    );

    expect(getService).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
  });

  it('skips when VITEST or NODE_ENV=test is set', () => {
    const prepare = vi.fn();
    const getService = vi.fn(() => ({ prepare }));

    prewarmWorkspacePythonIfEligible(
      '/workspace/project',
      { chatMode: false, fileToolsEnabled: true },
      { env: { VITEST: 'true' }, getService },
    );
    prewarmWorkspacePythonIfEligible(
      '/workspace/project',
      { chatMode: false, fileToolsEnabled: true },
      { env: { NODE_ENV: 'test' }, getService },
    );

    expect(getService).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
  });

  it('catches rejected prepare promises and synchronous errors without throwing', async () => {
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
    try {
      const prepare = vi.fn().mockRejectedValue(new Error('venv boom'));
      prewarmWorkspacePythonIfEligible(
        '/workspace/project',
        { chatMode: false, fileToolsEnabled: true },
        { env: {}, getService: () => ({ prepare }) },
      );

      await Promise.resolve();
      await Promise.resolve();

      expect(debugSpy).toHaveBeenCalledWith(
        expect.stringContaining('background workspace Python pre-warm failed'),
        expect.any(Error),
      );

      expect(() =>
        prewarmWorkspacePythonIfEligible(
          '/workspace/project',
          { chatMode: false, fileToolsEnabled: true },
          {
            env: {},
            getService: () => {
              throw new Error('service init failed');
            },
          },
        ),
      ).not.toThrow();

      expect(debugSpy).toHaveBeenCalledWith(
        expect.stringContaining('background workspace Python pre-warm skipped'),
        expect.any(Error),
      );
    } finally {
      debugSpy.mockRestore();
    }
  });
});
