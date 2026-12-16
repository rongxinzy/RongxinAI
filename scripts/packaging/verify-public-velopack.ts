import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { VELOPACK_FEED_BASE_URL } from './product-identity';
import {
  DEFAULT_COMMUNITY_CHANNEL_BASES,
  FeedAssetType,
  feedFileNameForChannel,
  parseVelopackFeed,
  type VelopackReleaseFeed,
} from './velopack-feed';

const GENERATION_FEED_BASE_URL = 'https://updates.rongxzyai.com/v2/generations';
const REQUEST_TIMEOUT_MS = 30_000;

type FetchImplementation = typeof fetch;

export interface PublicVelopackVerification {
  channel: string;
  version: string;
  assetCount: number;
}

async function fetchRequired(
  fetchImpl: FetchImplementation,
  url: string,
  init: RequestInit = {},
): Promise<Response> {
  const response = await fetchImpl(url, {
    ...init,
    cache: 'no-store',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
  return response;
}

async function readPublicFeed(
  fetchImpl: FetchImplementation,
  url: string,
): Promise<VelopackReleaseFeed> {
  const response = await fetchRequired(fetchImpl, url);
  return parseVelopackFeed(JSON.stringify(await response.json()));
}

export async function verifyPublicVelopackChannels(options: {
  version: string;
  channelBases?: readonly string[];
  channelSuffix?: 'beta' | 'stable';
  feedBaseUrl?: string;
  generationBaseUrl?: string;
  fetchImpl?: FetchImplementation;
}): Promise<PublicVelopackVerification[]> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const feedBaseUrl = (options.feedBaseUrl ?? VELOPACK_FEED_BASE_URL).replace(/\/+$/, '');
  const generationBaseUrl = (options.generationBaseUrl ?? GENERATION_FEED_BASE_URL).replace(
    /\/+$/,
    '',
  );
  const channelSuffix = options.channelSuffix ?? 'stable';
  const summaries: PublicVelopackVerification[] = [];

  for (const base of options.channelBases ?? DEFAULT_COMMUNITY_CHANNEL_BASES) {
    const channel = `${base}-${channelSuffix}`;
    const feedFileName = feedFileNameForChannel(channel);
    const liveFeed = await readPublicFeed(
      fetchImpl,
      `${feedBaseUrl}/${encodeURIComponent(channel)}/${encodeURIComponent(feedFileName)}`,
    );
    const generationFeed = await readPublicFeed(
      fetchImpl,
      `${generationBaseUrl}/${encodeURIComponent(options.version)}/${encodeURIComponent(channel)}/${encodeURIComponent(feedFileName)}`,
    );
    const targetAssets = liveFeed.Assets.filter(asset => asset.Version === options.version);
    const generationAssets = generationFeed.Assets.filter(
      asset => asset.Version === options.version,
    );
    if (
      !targetAssets.some(asset => asset.Type === FeedAssetType.Full) ||
      JSON.stringify(targetAssets) !== JSON.stringify(generationAssets)
    ) {
      throw new Error(
        `Public live and generation feeds disagree for ${channel} ${options.version}`,
      );
    }
    for (const asset of targetAssets) {
      const assetUrl = `${feedBaseUrl}/${encodeURIComponent(channel)}/${encodeURIComponent(asset.FileName)}`;
      const response = await fetchRequired(fetchImpl, assetUrl, { method: 'HEAD' });
      const contentLength = Number(response.headers.get('content-length'));
      if (contentLength !== asset.Size) {
        throw new Error(
          `Public asset size mismatch for ${asset.FileName}: expected ${asset.Size}, got ${contentLength}`,
        );
      }
    }
    summaries.push({ channel, version: options.version, assetCount: targetAssets.length });
  }
  return summaries;
}

function readFlag(argv: string[], flag: string): string {
  const index = argv.indexOf(flag);
  return index >= 0 && argv[index + 1] ? argv[index + 1] : '';
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  const args = process.argv.slice(2);
  const version = readFlag(args, '--version');
  if (!version) throw new Error('--version is required');
  const channels = readFlag(args, '--channels');
  const channelSuffix = readFlag(args, '--channel-suffix') || 'stable';
  if (channelSuffix !== 'beta' && channelSuffix !== 'stable') {
    throw new Error('--channel-suffix must be beta or stable');
  }
  const summaries = await verifyPublicVelopackChannels({
    version,
    channelBases: channels
      ? channels
          .split(',')
          .map(item => item.trim())
          .filter(Boolean)
      : DEFAULT_COMMUNITY_CHANNEL_BASES,
    channelSuffix,
    feedBaseUrl: readFlag(args, '--feed-base-url') || undefined,
    generationBaseUrl: readFlag(args, '--generation-base-url') || undefined,
  });
  for (const summary of summaries) {
    console.log(
      `[VelopackPublic] verified ${summary.channel} ${summary.version} (${summary.assetCount} assets)`,
    );
  }
}
