import { expect, test, vi } from 'vitest';
import { listLlamaCppRuntimeDevices } from './llamacppRuntimeDeviceProbe';

const input = { executablePath: 'C:\\tools\\llama-server.exe', platform: 'win32' as const };
const killed = Object.assign(new Error('command terminated'), {
  killed: true,
  signal: 'SIGTERM',
  code: null,
});

test('retries a Windows cold timeout once and accepts both devices', async () => {
  using time = vi.spyOn(performance, 'now').mockReturnValueOnce(0).mockReturnValueOnce(30013);
  const runner = vi.fn().mockRejectedValueOnce(killed).mockResolvedValue({
    stdout: 'Available devices:\n  CUDA0: RTX 4090 Laptop\n  CUDA1: RTX 4090 Laptop\n',
    stderr: '',
  });
  const result = await listLlamaCppRuntimeDevices({ ...input, runner });
  expect(runner).toHaveBeenCalledTimes(2);
  expect(runner.mock.calls[0][2].timeout).toBe(30000);
  expect(result.devices.map(device => device.id)).toEqual(['CUDA0', 'CUDA1']);
  expect(time).toHaveBeenCalled();
});

test('reports the last timeout and bounds the number of probes', async () => {
  const runner = vi
    .fn()
    .mockRejectedValue(Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }));
  const result = await listLlamaCppRuntimeDevices({ ...input, runner });
  expect(runner).toHaveBeenCalledTimes(2);
  expect(result).toMatchObject({
    success: false,
    timedOut: true,
    error: expect.stringContaining('ETIMEDOUT'),
  });
});

test('does not retry ordinary errors or cancellations', async () => {
  const runner = vi.fn().mockRejectedValue(new Error('load DLL failed'));
  const result = await listLlamaCppRuntimeDevices({ ...input, runner });
  expect(result.error).toContain('load DLL failed');
  expect(runner).toHaveBeenCalledOnce();
  const abort = new AbortController();
  const cancelling = vi.fn().mockImplementation(async () => {
    abort.abort();
    throw killed;
  });
  await expect(
    listLlamaCppRuntimeDevices({ ...input, runner: cancelling, signal: abort.signal }),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(cancelling).toHaveBeenCalledOnce();
});
