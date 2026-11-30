import { contextBridge } from 'electron';

import { appSystemApi } from './preload/appSystem';
import { artifactsApi } from './preload/artifacts';
import { automationApi } from './preload/automation';
import { codingAgentApi } from './preload/codingAgent';
import { companionNavigationApi } from './preload/companion';
import { coworkApi } from './preload/cowork';
import { imApi } from './preload/im';
import { localInferenceApi } from './preload/localInference';
import { memoryApi } from './preload/memory';
import { providersApi } from './preload/providers';
import { skillsAndMcpApi } from './preload/skillsAndMcp';

// ─── Exposed API ────────────────────────────────────────────────────────────
// Active product edition for src/shared/branding (read via window.__APP_EDITION__).
contextBridge.exposeInMainWorld('__APP_EDITION__', process.env.APP_EDITION ?? '');

contextBridge.exposeInMainWorld('electron', {
  platform: process.platform,
  arch: process.arch,

  ...appSystemApi,
  ...skillsAndMcpApi,
  ...artifactsApi,
  ...localInferenceApi,
  ...providersApi,
  ...coworkApi,
  ...codingAgentApi,
  ...companionNavigationApi,
  ...imApi,
  ...memoryApi,
  ...automationApi,
});
