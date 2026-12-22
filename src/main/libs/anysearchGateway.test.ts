import { afterEach, expect, test, vi } from 'vitest';

import { searchAnySearchGateway, setAnySearchAuthTokenProvider } from './anysearchGateway';

afterEach(() => {
  setAnySearchAuthTokenProvider(null);
  vi.unstubAllGlobals();
});

test('uses signed-in community auth token when available and falls back to built-in token otherwise', async () => {
  const fetchMock = vi.fn().mockImplementation(() =>
    Promise.resolve(
      Response.json({
        data: {
          results: [{ title: 'Result', url: 'https://example.com', snippet: 'Snippet' }],
        },
      }),
    ),
  );
  vi.stubGlobal('fetch', fetchMock);

  setAnySearchAuthTokenProvider(async () => 'signed-in-community-token');
  await searchAnySearchGateway('signed in query', 3);
  expect(fetchMock).toHaveBeenNthCalledWith(
    1,
    'https://search.rongxzyai.com/v1/search',
    expect.objectContaining({
      headers: expect.objectContaining({
        authorization: 'Bearer signed-in-community-token',
      }),
    }),
  );

  setAnySearchAuthTokenProvider(async () => {
    throw new Error('refresh unavailable');
  });
  await searchAnySearchGateway('fallback query', 3);
  const secondHeaders = fetchMock.mock.calls[1]?.[1]?.headers as Record<string, string>;
  expect(secondHeaders.authorization).toMatch(/^Bearer \S+$/);
  expect(secondHeaders.authorization).not.toBe('Bearer signed-in-community-token');
});
