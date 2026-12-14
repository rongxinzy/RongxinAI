import { LlamaCppGatewayAccessMode } from '../../shared/llamacpp';
import type { LlamaCppServiceConfig } from '../../shared/llamacpp';
import { LOCAL_GPU_MAGPIE_PROVIDER_ID } from '../../shared/magpie/constants';

/** Gateway key name the local-inference LAN token is imported under. */
export const MAGPIE_LAN_KEY_NAME = 'zhiyuan-lan';

/** Model allowlist confining the LAN caller key strictly to the host local GPU provider. */
export const MAGPIE_LAN_ALLOWED_MODELS = [`${LOCAL_GPU_MAGPIE_PROVIDER_ID}/*`] as const;

/** Same rule as the llama.cpp service config today: either signal means LAN. */
export function isLlamaCppLanAccessEnabled(config: LlamaCppServiceConfig): boolean {
  return (
    config.gatewayAccessMode === LlamaCppGatewayAccessMode.Lan || config.listenHost === '0.0.0.0'
  );
}

type MagpieCallerKey = {
  id: string;
  name: string;
  off?: boolean;
  models?: string[];
};

export type MagpieLanAccessClient = {
  /** Authenticated management JSON call into the running gateway's web port. */
  managementJson(route: string, init?: RequestInit): Promise<Record<string, unknown>>;
};

function parseCallerKeys(payload: Record<string, unknown>): MagpieCallerKey[] {
  return (Array.isArray(payload.keys) ? payload.keys : []).filter(
    (key): key is MagpieCallerKey =>
      Boolean(key) && typeof key === 'object' && typeof (key as MagpieCallerKey).id === 'string',
  );
}

function hasExactLanModelScope(key: MagpieCallerKey): boolean {
  return (
    Array.isArray(key.models) &&
    key.models.length === MAGPIE_LAN_ALLOWED_MODELS.length &&
    MAGPIE_LAN_ALLOWED_MODELS.every((pattern, index) => key.models?.[index] === pattern)
  );
}

/**
 * Idempotently imports the LAN token as the `zhiyuan-lan` gateway key and
 * scopes it strictly to `zhiyuan-host-local-gpu/*` via Magpie's `models-key`
 * action so LAN clients cannot reach cloud or enterprise providers.
 *
 * The key list never returns secrets, so an existing key is compared through
 * its administrator copy action. On regeneration the new secret is added and
 * scoped before the old key is removed, so LAN clients see no window where no
 * key works. If scoping fails, the unscoped key is removed (fail closed).
 */
export async function syncMagpieLanAccessKey(
  client: MagpieLanAccessClient,
  lanToken: string,
): Promise<void> {
  const secret = lanToken.trim();
  if (!secret) throw new Error('The LAN access token is unavailable.');
  const state = await client.managementJson('/api/caller-keys');
  const existing = parseCallerKeys(state).filter(key => key.name === MAGPIE_LAN_KEY_NAME);
  const existingIds = new Set(existing.map(key => key.id));
  const post = (action: string, body: Record<string, unknown>) =>
    client.managementJson(`/api/caller-keys/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

  const enforceLocalGpuScope = async (keyId: string): Promise<void> => {
    try {
      const updated = await post('models-key', {
        key: keyId,
        models: [...MAGPIE_LAN_ALLOWED_MODELS],
      });
      let updatedKey = parseCallerKeys(updated).find(entry => entry.id === keyId);
      if (!updatedKey) {
        const refreshed = await client.managementJson('/api/caller-keys');
        updatedKey = parseCallerKeys(refreshed).find(entry => entry.id === keyId);
      }
      if (!updatedKey || !hasExactLanModelScope(updatedKey)) {
        throw new Error('LAN gateway key model scope was not applied.');
      }
    } catch (error) {
      await post('remove-key', { key: keyId }).catch(() => {});
      throw error;
    }
  };

  let retained: MagpieCallerKey | undefined;
  for (const key of existing) {
    // copy-key answers {"secret": "..."} (the wrapped access.Update result).
    const copied = await post('copy-key', { key: key.id });
    if (copied.secret === secret) {
      retained = key;
      break;
    }
  }
  if (!retained) {
    const added = await post('add-key', { name: MAGPIE_LAN_KEY_NAME, secret });
    let addedKey = parseCallerKeys(added).find(
      key => key.name === MAGPIE_LAN_KEY_NAME && !existingIds.has(key.id),
    );
    if (!addedKey) {
      const refreshed = await client.managementJson('/api/caller-keys');
      addedKey = parseCallerKeys(refreshed).find(
        key => key.name === MAGPIE_LAN_KEY_NAME && !existingIds.has(key.id),
      );
    }
    if (!addedKey) {
      throw new Error('Failed to locate newly created LAN gateway key for model scoping.');
    }
    await enforceLocalGpuScope(addedKey.id);
  } else {
    if (!hasExactLanModelScope(retained)) {
      await enforceLocalGpuScope(retained.id);
    }
    if (retained.off) {
      await post('on-key', { key: retained.id });
    }
  }
  for (const key of existing) {
    if (key.id !== retained?.id) await post('remove-key', { key: key.id });
  }
}
