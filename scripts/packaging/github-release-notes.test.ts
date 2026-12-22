import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';
import { afterEach, describe, expect, test } from 'vitest';

import {
  CHECKSUM_ASSET_NAME,
  PromotionAction,
  ReleaseKind,
  buildReleaseDownloadLinksSection,
  classifyRelease,
  formatBilingualReleaseTitle,
  isBuildPrereleaseVersion,
  isPrereleaseVersion,
  normalizeReleaseVersion,
  renderPreReleaseBody,
  resolvePromotionPlan,
} from './github-release-notes';

const tempRoots: string[] = [];
function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'github-release-notes-test-'));
  tempRoots.push(dir);
  return dir;
}

afterEach(() => {
  while (tempRoots.length > 0) {
    fs.rmSync(tempRoots.pop()!, { recursive: true, force: true });
  }
});

describe('github-release-notes', () => {
  test('classifies -build.N and SemVer prereleases separately from clean milestone versions', () => {
    expect(isBuildPrereleaseVersion('2026.12.16-build.1')).toBe(true);
    expect(isBuildPrereleaseVersion('v2026.12.16-build.7')).toBe(true);
    expect(isBuildPrereleaseVersion('2026.12.16-rc.1')).toBe(false);
    expect(isBuildPrereleaseVersion('2026.12.16')).toBe(false);

    expect(isPrereleaseVersion('2026.12.16-build.1')).toBe(true);
    expect(isPrereleaseVersion('2026.12.16-rc.1')).toBe(true);
    expect(isPrereleaseVersion('2026.12.16-beta.2')).toBe(true);
    expect(isPrereleaseVersion('2026.12.16-acceptance.1')).toBe(true);
    expect(isPrereleaseVersion('2026.12.16')).toBe(false);
    expect(isPrereleaseVersion('v2026.12.16')).toBe(false);

    const buildRelease = classifyRelease('v2026.12.16-build.1');
    expect(buildRelease).toEqual({
      version: '2026.12.16-build.1',
      tag: 'v2026.12.16-build.1',
      kind: ReleaseKind.Prerelease,
      isBuildTag: true,
      isPrerelease: true,
      title: '知远智能体 v2026.12.16-build.1 / ZhiYuan Agent v2026.12.16-build.1',
    });

    const milestone = classifyRelease('2026.12.20');
    expect(milestone).toEqual({
      version: '2026.12.20',
      tag: 'v2026.12.20',
      kind: ReleaseKind.Milestone,
      isBuildTag: false,
      isPrerelease: false,
      title: '知远智能体 v2026.12.20 / ZhiYuan Agent v2026.12.20',
    });

    expect(() => normalizeReleaseVersion('not-a-semver')).toThrow(/Invalid SemVer/);
  });

  test('formats bilingual title without duplicating leading v prefix', () => {
    expect(formatBilingualReleaseTitle('2026.12.20')).toBe(
      '知远智能体 v2026.12.20 / ZhiYuan Agent v2026.12.20',
    );
    expect(formatBilingualReleaseTitle('v2026.12.20')).toBe(
      '知远智能体 v2026.12.20 / ZhiYuan Agent v2026.12.20',
    );
    expect(formatBilingualReleaseTitle('v2026.12.20-build.3')).toBe(
      '知远智能体 v2026.12.20-build.3 / ZhiYuan Agent v2026.12.20-build.3',
    );
    expect(formatBilingualReleaseTitle('v2026.12.20')).not.toContain('vv');
  });

  test('renders pre-release body with template selection guide and installer + SHA256SUMS.txt links', () => {
    const body = renderPreReleaseBody({
      version: 'v2026.12.16-build.1',
      repo: 'rongxinzy/RongxinAI',
      assetNames: [
        'ZhiYuanAgent-win-x64-lite-Setup-2026.12.16-build.1.exe',
        'ZhiYuanAgent-osx-arm64-lite-2026.12.16-build.1.pkg',
        CHECKSUM_ASSET_NAME,
      ],
    });

    expect(body).toContain('## 知远智能体 v2026.12.16-build.1 / ZhiYuan Agent v2026.12.16-build.1');
    expect(body).toContain('prerelease');
    expect(body).toContain(
      'https://github.com/rongxinzy/RongxinAI/releases/download/v2026.12.16-build.1/ZhiYuanAgent-win-x64-lite-Setup-2026.12.16-build.1.exe',
    );
    expect(body).toContain(
      'https://github.com/rongxinzy/RongxinAI/releases/download/v2026.12.16-build.1/ZhiYuanAgent-osx-arm64-lite-2026.12.16-build.1.pkg',
    );
    expect(body).toContain(
      'https://github.com/rongxinzy/RongxinAI/releases/download/v2026.12.16-build.1/SHA256SUMS.txt',
    );
    expect(body).toContain('### 下载选包指南 / Which package to download');
    expect(body).toContain('ZhiYuanAgent-Setup-2026.12.16-build.1.exe');
    expect(body).not.toContain('<version>');
    expect(body).not.toContain('<版本号>');
  });

  test('keeps -build.N tags as GitHub prereleases during Velopack stable promotion and rejects milestone override', () => {
    const plan = resolvePromotionPlan({
      version: '2026.12.16-build.1',
      repo: 'rongxinzy/RongxinAI',
      promoteMilestone: false,
    });

    expect(plan).toEqual({
      action: PromotionAction.KeepPrerelease,
      version: '2026.12.16-build.1',
      tag: 'v2026.12.16-build.1',
      title: '知远智能体 v2026.12.16-build.1 / ZhiYuan Agent v2026.12.16-build.1',
      prerelease: true,
      makeLatest: false,
    });

    expect(() =>
      resolvePromotionPlan({
        version: '2026.12.16-build.1',
        repo: 'rongxinzy/RongxinAI',
        promoteMilestone: true,
      }),
    ).toThrow(/Cannot promote prerelease version v2026\.12\.16-build\.1/);
  });

  test('promotes clean milestone release when curated bilingual notes exist and appends checksum links', () => {
    const repoRoot = makeTempDir();
    const notesDir = path.join(repoRoot, 'docs', 'releases');
    fs.mkdirSync(notesDir, { recursive: true });
    const notesPath = path.join(notesDir, 'v2026.12.20.md');
    fs.writeFileSync(
      notesPath,
      [
        '## 知远智能体 v<version> / ZhiYuan Agent v<version>',
        '',
        '### 亮点 / Highlights',
        '- 新增双语里程碑发布流。',
        '- Added curated bilingual milestone releases.',
      ].join('\n'),
      'utf8',
    );

    const plan = resolvePromotionPlan({
      version: '2026.12.20',
      repo: 'rongxinzy/RongxinAI',
      promoteMilestone: true,
      repoRoot,
      assetNames: [
        'ZhiYuanAgent-win-x64-lite-Setup-2026.12.20.exe',
        'ZhiYuanAgent-osx-arm64-lite-2026.12.20.pkg',
        CHECKSUM_ASSET_NAME,
      ],
    });

    expect(plan.action).toBe(PromotionAction.PromoteMilestone);
    expect(plan.prerelease).toBe(false);
    expect(plan.makeLatest).toBe(true);
    expect(plan.title).toBe('知远智能体 v2026.12.20 / ZhiYuan Agent v2026.12.20');
    expect(plan.body).toContain('## 知远智能体 v2026.12.20 / ZhiYuan Agent v2026.12.20');
    expect(plan.body).toContain('Added curated bilingual milestone releases.');
    expect(plan.body).toContain(
      'https://github.com/rongxinzy/RongxinAI/releases/download/v2026.12.20/SHA256SUMS.txt',
    );
    expect(plan.body).toContain(
      'https://github.com/rongxinzy/RongxinAI/releases/download/v2026.12.20/ZhiYuanAgent-win-x64-lite-Setup-2026.12.20.exe',
    );
  });

  test('fails milestone promotion clearly when curated notes file is missing or empty', () => {
    const repoRoot = makeTempDir();
    expect(() =>
      resolvePromotionPlan({
        version: '2026.12.20',
        repo: 'rongxinzy/RongxinAI',
        promoteMilestone: true,
        repoRoot,
      }),
    ).toThrow(/Missing curated bilingual milestone notes file/);

    const notesDir = path.join(repoRoot, 'docs', 'releases');
    fs.mkdirSync(notesDir, { recursive: true });
    fs.writeFileSync(path.join(notesDir, 'v2026.12.20.md'), '   \n', 'utf8');

    expect(() =>
      resolvePromotionPlan({
        version: '2026.12.20',
        repo: 'rongxinzy/RongxinAI',
        promoteMilestone: true,
        repoRoot,
      }),
    ).toThrow(/Curated bilingual milestone notes file is empty/);
  });

  test('renders fallback download links when no installer list is supplied', () => {
    const section = buildReleaseDownloadLinksSection({
      repo: 'rongxinzy/RongxinAI',
      version: '2026.12.20',
      assetNames: [],
    });
    expect(section).toContain('https://github.com/rongxinzy/RongxinAI/releases/tag/v2026.12.20');
    expect(section).toContain(
      'https://github.com/rongxinzy/RongxinAI/releases/download/v2026.12.20/SHA256SUMS.txt',
    );
  });

  test('.github/release.yml defines expected changelog categories, aliases, and exclusions', () => {
    const raw = fs.readFileSync(path.join(process.cwd(), '.github', 'release.yml'), 'utf8');
    const parsed = yaml.load(raw) as {
      changelog: {
        exclude: { labels: string[] };
        categories: Array<{ title: string; labels: string[] }>;
      };
    };

    expect(parsed.changelog.exclude.labels).toEqual(expect.arrayContaining(['chore', 'ci']));
    expect(parsed.changelog.categories.map(category => category.title)).toEqual([
      'Features',
      'Fixes',
      'Performance',
      'Docs',
      'Dependencies',
      'Other Changes',
    ]);
    expect(parsed.changelog.categories[0].labels).toEqual(
      expect.arrayContaining(['feat', 'enhancement']),
    );
    expect(parsed.changelog.categories[1].labels).toEqual(expect.arrayContaining(['fix', 'bug']));
    expect(parsed.changelog.categories[2].labels).toEqual(
      expect.arrayContaining(['perf', 'performance']),
    );
    expect(parsed.changelog.categories[3].labels).toEqual(
      expect.arrayContaining(['docs', 'documentation', 'area: docs']),
    );
  });
});
