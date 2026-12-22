import { execFileSync } from 'node:child_process';
import { afterAll, expect, test, vi } from 'vitest';

vi.hoisted(() => {
  vi.stubEnv('ZHIYUAN_ANYSEARCH_GATEWAY_TOKEN', 'fixture-launch-override');
  vi.stubEnv('ZHIYUAN_ANYSEARCH_GATEWAY_URL', 'https://search.example.invalid/');
});

import { resolveAnySearchGateway } from './anysearchGatewayCredentials';

afterAll(() => vi.unstubAllEnvs());

test('keeps the launch overrides available to the gateway and out of inherited environments', () => {
  expect(resolveAnySearchGateway()).toEqual({
    url: 'https://search.example.invalid/',
    token: 'fixture-launch-override',
  });
  const inherited = execFileSync(
    process.execPath,
    [
      '-p',
      'JSON.stringify(Object.keys(process.env).some(key => key.startsWith("ZHIYUAN_ANYSEARCH_GATEWAY_")))',
    ],
    { encoding: 'utf8' },
  );
  expect(inherited.trim()).toBe('false');
});

test('does not pair a custom gateway URL with the product credential', () => {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ZHIYUAN_ANYSEARCH_GATEWAY_URL: 'https://search.example.invalid/',
  };
  delete env.ZHIYUAN_ANYSEARCH_GATEWAY_TOKEN;
  const configured = execFileSync(
    process.execPath,
    [
      '--no-warnings',
      '--input-type=module',
      '-e',
      'import { resolveAnySearchGateway } from "./src/main/libs/anysearchGatewayCredentials.ts"; process.stdout.write(String(resolveAnySearchGateway() === null));',
    ],
    { encoding: 'utf8', env },
  );
  expect(configured).toBe('true');
});

test('prefers explicit deployment token over a signed-in auth token', () => {
  expect(resolveAnySearchGateway({ authToken: 'signed-in-jwt' })).toEqual({
    url: 'https://search.example.invalid/',
    token: 'fixture-launch-override',
  });
});

test('keeps built-in fallback token for unauthenticated users and prefers signed-in auth token when no env override is set', () => {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.ZHIYUAN_ANYSEARCH_GATEWAY_TOKEN;
  delete env.ZHIYUAN_ANYSEARCH_GATEWAY_URL;
  const output = execFileSync(
    process.execPath,
    [
      '--no-warnings',
      '--input-type=module',
      '-e',
      [
        'import { resolveAnySearchGateway } from "./src/main/libs/anysearchGatewayCredentials.ts";',
        'const unauth = resolveAnySearchGateway();',
        'const signedIn = resolveAnySearchGateway({ authToken: "user-jwt-token" });',
        'process.stdout.write(JSON.stringify({',
        '  unauthUrl: unauth?.url ?? null,',
        '  unauthHasToken: Boolean(unauth?.token && unauth.token.length > 0),',
        '  signedIn,',
        '}));',
      ].join(' '),
    ],
    { encoding: 'utf8', env },
  );
  expect(JSON.parse(output)).toEqual({
    unauthUrl: 'https://search.rongxzyai.com',
    unauthHasToken: true,
    signedIn: {
      url: 'https://search.rongxzyai.com',
      token: 'user-jwt-token',
    },
  });
});

test('allows pairing a custom gateway URL with a signed-in auth token and rejects invalid URLs', () => {
  const customEnv: NodeJS.ProcessEnv = {
    ...process.env,
    ZHIYUAN_ANYSEARCH_GATEWAY_URL: 'https://search.selfhosted.example',
  };
  delete customEnv.ZHIYUAN_ANYSEARCH_GATEWAY_TOKEN;
  const customOutput = execFileSync(
    process.execPath,
    [
      '--no-warnings',
      '--input-type=module',
      '-e',
      'import { resolveAnySearchGateway } from "./src/main/libs/anysearchGatewayCredentials.ts"; process.stdout.write(JSON.stringify(resolveAnySearchGateway({ authToken: "selfhosted-jwt" })));',
    ],
    { encoding: 'utf8', env: customEnv },
  );
  expect(JSON.parse(customOutput)).toEqual({
    url: 'https://search.selfhosted.example',
    token: 'selfhosted-jwt',
  });

  const invalidEnv: NodeJS.ProcessEnv = {
    ...process.env,
    ZHIYUAN_ANYSEARCH_GATEWAY_URL: 'javascript:alert(1)',
    ZHIYUAN_ANYSEARCH_GATEWAY_TOKEN: 'some-token',
  };
  const invalidOutput = execFileSync(
    process.execPath,
    [
      '--no-warnings',
      '--input-type=module',
      '-e',
      'import { resolveAnySearchGateway } from "./src/main/libs/anysearchGatewayCredentials.ts"; process.stdout.write(String(resolveAnySearchGateway() === null));',
    ],
    { encoding: 'utf8', env: invalidEnv },
  );
  expect(invalidOutput).toBe('true');
});
