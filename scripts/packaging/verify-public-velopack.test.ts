import { expect, test } from 'vitest';

import { verifyPublicVelopackChannels } from './verify-public-velopack';

const version = '2026.12.15-acceptance.1';
const channelBase = 'win-x64-lite-rehearsal';
const channel = `${channelBase}-beta`;
const fileName = `ZhiYuanAgent-${version}-${channel}-full.nupkg`;
const feed = {
  Assets: [
    {
      PackageId: 'ZhiYuanAgent',
      Version: version,
      Type: 'Full',
      FileName: fileName,
      SHA256: 'a'.repeat(64),
      Size: 12345,
    },
  ],
};

function client(contentLength = '12345', generationFeed = feed) {
  const urls: string[] = [];
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    urls.push(url);
    if (init?.method === 'HEAD') {
      return new Response(null, { status: 200, headers: { 'content-length': contentLength } });
    }
    return Response.json(url.includes('/generations/') ? generationFeed : feed);
  };
  return { fetchImpl: fetchImpl as typeof fetch, urls };
}

const options = (fetchImpl: typeof fetch) => ({
  version,
  channelBases: [channelBase],
  channelSuffix: 'beta' as const,
  fetchImpl,
});

test('verifies live and generation feeds and exact public asset sizes', async () => {
  const { fetchImpl, urls } = client();
  await expect(verifyPublicVelopackChannels(options(fetchImpl))).resolves.toEqual([
    { channel, version, assetCount: 1 },
  ]);
  expect(urls).toEqual([
    `https://updates.rongxzyai.com/v2/velopack/${channel}/releases.${channel}.json`,
    `https://updates.rongxzyai.com/v2/generations/${version}/${channel}/releases.${channel}.json`,
    `https://updates.rongxzyai.com/v2/velopack/${channel}/${fileName}`,
  ]);
});

test('rejects a reachable asset with the wrong byte count', async () => {
  const { fetchImpl } = client('1');
  await expect(verifyPublicVelopackChannels(options(fetchImpl))).rejects.toThrow(
    'Public asset size mismatch',
  );
});

test('rejects a generation snapshot that disagrees with the live feed', async () => {
  const { fetchImpl } = client('12345', {
    Assets: [{ ...feed.Assets[0], SHA256: 'b'.repeat(64) }],
  });
  await expect(verifyPublicVelopackChannels(options(fetchImpl))).rejects.toThrow(
    'live and generation feeds disagree',
  );
});
