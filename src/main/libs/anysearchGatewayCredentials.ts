/**
 * Product-scoped gateway credential for the built-in Agent search capability.
 *
 * This is deliberately lightweight obfuscation, not cryptographic protection:
 * it prevents accidental copy/paste from source while keeping startup cost near
 * zero. The gateway still enforces authentication and the token can be rotated
 * by replacing this representation in a normal release.
 */
const mask = new Uint8Array([73, 31, 184, 44, 209, 7, 102, 158, 58, 241, 19, 84, 166, 12, 227, 91]);
const encoded = new Uint8Array([
  64, 36, 44, 74, 108, 86, 53, 135, 61, 194, 194, 34, 238, 145, 94, 243, 67, 105, 87, 2, 48, 8, 83,
  134, 54, 225, 146, 15, 243, 145, 100, 149, 68, 121, 121, 76, 104, 30, 79, 136, 12, 140, 134,
]);

const DEFAULT_ANYSEARCH_GATEWAY_URL = 'https://search.rongxzyai.com';

function parseGatewayUrl(raw: string | undefined): { configured: boolean; url: string | null } {
  const trimmed = raw?.trim();
  if (!trimmed) return { configured: false, url: null };
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return { configured: true, url: trimmed };
    }
  } catch {
    // Fall through to invalid URL result.
  }
  return { configured: true, url: null };
}

// Capture launch overrides before app bootstrap starts any subprocesses.
const deploymentToken = process.env.ZHIYUAN_ANYSEARCH_GATEWAY_TOKEN?.trim();
const deploymentUrlConfig = parseGatewayUrl(process.env.ZHIYUAN_ANYSEARCH_GATEWAY_URL);
delete process.env.ZHIYUAN_ANYSEARCH_GATEWAY_TOKEN;
delete process.env.ZHIYUAN_ANYSEARCH_GATEWAY_URL;

export function resolveAnySearchGateway(options?: {
  authToken?: string | null;
}): { url: string; token: string } | null {
  if (deploymentUrlConfig.configured && !deploymentUrlConfig.url) return null;
  const url = deploymentUrlConfig.url || DEFAULT_ANYSEARCH_GATEWAY_URL;
  if (deploymentToken) return { url, token: deploymentToken };
  const authToken = options?.authToken?.trim();
  if (authToken) return { url, token: authToken };
  if (deploymentUrlConfig.configured) return null;
  const clear = encoded.map((value, index) => value ^ mask[(index * 7 + 3) % mask.length]);
  return { url, token: new TextDecoder().decode(clear) };
}
