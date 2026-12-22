import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

describe('large-file CI guard', () => {
  const scriptPath = 'scripts/ci/check-large-files.mjs';
  const allowlistPath = 'scripts/ci/large-file-allowlist.txt';
  let root: string;

  function git(...args: string[]): string {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim();
  }

  function commitAll(message: string): string {
    git('add', '-A');
    git(
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-qm',
      message,
    );
    return git('rev-parse', 'HEAD');
  }

  function runCheck(env: Record<string, string | undefined> = {}) {
    return spawnSync(process.execPath, [scriptPath], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, ...env },
    });
  }

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'large-file-guard-'));
    mkdirSync(path.join(root, 'scripts/ci'), { recursive: true });
    copyFileSync(new URL('./check-large-files.mjs', import.meta.url), path.join(root, scriptPath));
    writeFileSync(path.join(root, allowlistPath), '# Test allowlist\nallowed/**\n');
    git('init', '-q');
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test('blocks newly added files exceeding the default 2 MiB limit in PR diffs', () => {
    writeFileSync(path.join(root, 'small.txt'), 'ok\n');
    const baseSha = commitAll('base');

    writeFileSync(path.join(root, 'oversized.bin'), Buffer.alloc(2 * 1024 * 1024 + 1, 1));
    const headSha = commitAll('add oversized binary');

    const result = runCheck({ PR_BASE_SHA: baseSha, PR_HEAD_SHA: headSha });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('2 MiB');
    expect(result.stderr).toContain('oversized.bin');
    expect(result.stderr).toContain('scripts/ci/large-file-allowlist.txt');
  });

  test('passes when PR files are within the 2 MiB limit or match the allowlist', () => {
    writeFileSync(path.join(root, 'preexisting.bin'), Buffer.alloc(2 * 1024 * 1024 + 10, 1));
    const baseSha = commitAll('base with preexisting large file');

    mkdirSync(path.join(root, 'allowed/nested'), { recursive: true });
    writeFileSync(
      path.join(root, 'allowed/nested/asset.bin'),
      Buffer.alloc(2 * 1024 * 1024 + 1, 2),
    );
    writeFileSync(path.join(root, 'exact-limit.bin'), Buffer.alloc(2 * 1024 * 1024, 3));
    const headSha = commitAll('add allowlisted and exact-limit files');

    const result = runCheck({ PR_BASE_SHA: baseSha, PR_HEAD_SHA: headSha });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Large-file check passed (2 path(s) scanned).');
  });

  test('catches renamed oversized files and ignores deleted files in PR diffs', () => {
    writeFileSync(path.join(root, 'legacy.bin'), Buffer.alloc(2048, 1));
    writeFileSync(path.join(root, 'deleted.bin'), Buffer.alloc(2048, 2));
    const baseSha = commitAll('base');

    git('mv', 'legacy.bin', 'renamed.bin');
    git('rm', '-q', 'deleted.bin');
    const headSha = commitAll('rename and delete');

    const result = runCheck({
      PR_BASE_SHA: baseSha,
      PR_HEAD_SHA: headSha,
      LARGE_FILE_LIMIT_BYTES: '1024',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('renamed.bin');
    expect(result.stderr).not.toContain('deleted.bin');
  });
});
