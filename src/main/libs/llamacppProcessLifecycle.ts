import type { SpawnOptions } from 'child_process';

export function createLlamaCppServerSpawnOptions(input: { env: NodeJS.ProcessEnv }): SpawnOptions {
  return {
    detached: false,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: input.env,
    windowsHide: true,
  };
}
