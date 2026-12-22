import { ZhiyuanModelPool } from '../modelPool/constants';

/** Magpie upstream agent ids exposed in the product UI (aliases map to canonical ids). */
export const MagpieExternalAgentId = {
  ClaudeCode: 'claude-code',
  OpenCode: 'opencode',
  Gemini: 'gemini',
  Pi: 'pi',
  Codex: 'codex',
} as const;

export type MagpieExternalAgentId =
  (typeof MagpieExternalAgentId)[keyof typeof MagpieExternalAgentId];

/** IPC allow-list: user-facing ids plus upstream canonical ids where they differ. */
const MAGPIE_MANAGED_AGENT_IDS = [
  MagpieExternalAgentId.ClaudeCode,
  'claude',
  MagpieExternalAgentId.OpenCode,
  MagpieExternalAgentId.Gemini,
  MagpieExternalAgentId.Pi,
  MagpieExternalAgentId.Codex,
] as const;

const MANAGED_SET = new Set<string>(MAGPIE_MANAGED_AGENT_IDS);

export function isMagpieManagedAgentId(id: string): boolean {
  return MANAGED_SET.has(id);
}

/** Rows shown in the external-agent panel, in display order. */
export const MAGPIE_EXTERNAL_AGENT_CATALOG: ReadonlyArray<{
  id: MagpieExternalAgentId;
  upstreamIds: readonly string[];
}> = [
  { id: MagpieExternalAgentId.ClaudeCode, upstreamIds: ['claude', 'claude-code'] },
  { id: MagpieExternalAgentId.OpenCode, upstreamIds: ['opencode'] },
  { id: MagpieExternalAgentId.Gemini, upstreamIds: ['gemini'] },
  { id: MagpieExternalAgentId.Pi, upstreamIds: ['pi'] },
  { id: MagpieExternalAgentId.Codex, upstreamIds: ['codex'] },
];

/** Host provider id under which the running local GPU (llama.cpp) models are registered. */
export const LOCAL_GPU_MAGPIE_PROVIDER_ID = 'zhiyuan-host-local-gpu';

/** Host provider id under which the built-in ZhiYuan free model bridge is registered. */
export const COMMUNITY_FREE_MAGPIE_PROVIDER_ID = 'zhiyuan-host-community-free';

/** Canonical Magpie catalog model reference for the built-in ZhiYuan free model. */
export const COMMUNITY_FREE_MAGPIE_MODEL_REF = `${COMMUNITY_FREE_MAGPIE_PROVIDER_ID}/${ZhiyuanModelPool.FreeModelId}`;
