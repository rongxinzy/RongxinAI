import { app } from 'electron';
import path from 'path';
import type { LlamaCppServiceConfig } from '../../shared/llamacpp';
import { resolveWindowsDataRoot } from '../paths/appPaths';

export function resolveLlamaCppModelsDir(
  config: Pick<LlamaCppServiceConfig, 'modelsDir'>,
  isEnterprise = false,
): string {
  const configured = config.modelsDir?.trim();
  if (configured) return configured;
  if (process.platform === 'win32') {
    return path.join(resolveWindowsDataRoot({ isEnterprise }), 'models');
  }

  return path.join(app.getPath('userData'), 'models', 'llamacpp');
}
