import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import semver from 'semver';

export const DEFAULT_GITHUB_REPOSITORY = 'rongxinzy/RongxinAI';
export const DEFAULT_RELEASE_NOTES_TEMPLATE_REL_PATH = path.join(
  'docs',
  'RELEASE_NOTES_TEMPLATE.md',
);
export const DEFAULT_MILESTONE_NOTES_DIR_REL_PATH = path.join('docs', 'releases');
export const CHECKSUM_ASSET_NAME = 'SHA256SUMS.txt';

export const ReleaseKind = {
  Prerelease: 'prerelease',
  Milestone: 'milestone',
} as const;

export type ReleaseKind = (typeof ReleaseKind)[keyof typeof ReleaseKind];

export const PromotionAction = {
  KeepPrerelease: 'keep-prerelease',
  PromoteMilestone: 'promote-milestone',
} as const;

export type PromotionAction = (typeof PromotionAction)[keyof typeof PromotionAction];

export interface ReleaseClassification {
  version: string;
  tag: string;
  kind: ReleaseKind;
  isBuildTag: boolean;
  isPrerelease: boolean;
  title: string;
}

export interface PromotionPlan {
  action: PromotionAction;
  version: string;
  tag: string;
  title: string;
  prerelease: boolean;
  makeLatest: boolean;
  notesPath?: string;
  body?: string;
}

const BUILD_PRERELEASE_RE = /^build$/i;

export function normalizeReleaseVersion(rawVersion: string): string {
  const trimmed = rawVersion.trim().replace(/^v/i, '');
  if (!trimmed || !semver.valid(trimmed)) {
    throw new Error(`Invalid SemVer release version: "${rawVersion}"`);
  }
  return trimmed;
}

export function formatReleaseTag(rawVersion: string): string {
  return `v${normalizeReleaseVersion(rawVersion)}`;
}

export function formatBilingualReleaseTitle(rawVersion: string): string {
  const version = normalizeReleaseVersion(rawVersion);
  return `知远智能体 v${version} / ZhiYuan Agent v${version}`;
}

export function isBuildPrereleaseVersion(rawVersion: string): boolean {
  const version = normalizeReleaseVersion(rawVersion);
  const pre = semver.prerelease(version);
  return Array.isArray(pre) && pre.length >= 1 && BUILD_PRERELEASE_RE.test(String(pre[0]));
}

export function isPrereleaseVersion(rawVersion: string): boolean {
  const version = normalizeReleaseVersion(rawVersion);
  const pre = semver.prerelease(version);
  return Array.isArray(pre) && pre.length > 0;
}

export function classifyRelease(rawVersion: string): ReleaseClassification {
  const version = normalizeReleaseVersion(rawVersion);
  const prerelease = isPrereleaseVersion(version);
  return {
    version,
    tag: `v${version}`,
    kind: prerelease ? ReleaseKind.Prerelease : ReleaseKind.Milestone,
    isBuildTag: isBuildPrereleaseVersion(version),
    isPrerelease: prerelease,
    title: formatBilingualReleaseTitle(version),
  };
}

export function defaultMilestoneNotesPath(rawVersion: string, repoRoot = process.cwd()): string {
  const tag = formatReleaseTag(rawVersion);
  return path.join(repoRoot, DEFAULT_MILESTONE_NOTES_DIR_REL_PATH, `${tag}.md`);
}

export function buildReleaseAssetDownloadUrl(
  repo: string,
  rawVersion: string,
  fileName: string,
): string {
  const tag = formatReleaseTag(rawVersion);
  return `https://github.com/${repo}/releases/download/${tag}/${encodeURIComponent(fileName)}`;
}

export function buildReleaseDownloadLinksSection(options: {
  repo?: string;
  version: string;
  assetNames: readonly string[];
}): string {
  const repo = options.repo || DEFAULT_GITHUB_REPOSITORY;
  const version = normalizeReleaseVersion(options.version);
  const uniqueAssets = [...new Set(options.assetNames.map(name => name.trim()).filter(Boolean))];
  const installers = uniqueAssets
    .filter(name => name !== CHECKSUM_ASSET_NAME)
    .sort((left, right) => left.localeCompare(right));
  const checksumUrl = buildReleaseAssetDownloadUrl(repo, version, CHECKSUM_ASSET_NAME);

  const lines: string[] = ['### 下载与校验 / Downloads & Checksums', ''];

  if (installers.length > 0) {
    for (const fileName of installers) {
      const url = buildReleaseAssetDownloadUrl(repo, version, fileName);
      lines.push(`- [\`${fileName}\`](${url})`);
    }
  } else {
    const tag = formatReleaseTag(version);
    lines.push(
      `- 完整安装包请见 [GitHub Release Assets](https://github.com/${repo}/releases/tag/${tag}) / Full installers are attached under GitHub Release Assets.`,
    );
  }

  lines.push(
    `- 校验文件 / Checksums: [\`${CHECKSUM_ASSET_NAME}\`](${checksumUrl})（\`sha256sum -c ${CHECKSUM_ASSET_NAME}\` / \`shasum -a 256 -c ${CHECKSUM_ASSET_NAME}\`）`,
  );

  return lines.join('\n');
}

export function extractPackageSelectionGuide(templateMarkdown: string, rawVersion: string): string {
  const version = normalizeReleaseVersion(rawVersion);
  const fenceMatch = templateMarkdown.match(/```markdown\r?\n([\s\S]*?)\r?\n```/);
  const block = fenceMatch ? fenceMatch[1] : templateMarkdown;
  const guideStart = block.indexOf('### 下载选包指南');
  if (guideStart === -1) {
    return '';
  }
  const afterGuide = block.slice(guideStart);
  const dividerIndex = afterGuide.indexOf('\n---');
  const guideSection = (
    dividerIndex === -1 ? afterGuide : afterGuide.slice(0, dividerIndex)
  ).trim();
  return guideSection.replaceAll('<version>', version).replaceAll('<版本号>', version);
}

export function renderPreReleaseBody(options: {
  version: string;
  repo?: string;
  assetNames: readonly string[];
  templatePath?: string;
  repoRoot?: string;
}): string {
  const classification = classifyRelease(options.version);
  const repo = options.repo || DEFAULT_GITHUB_REPOSITORY;
  const repoRoot = options.repoRoot ?? process.cwd();
  const templatePath =
    options.templatePath ?? path.join(repoRoot, DEFAULT_RELEASE_NOTES_TEMPLATE_REL_PATH);

  const templateMarkdown = fs.existsSync(templatePath) ? fs.readFileSync(templatePath, 'utf8') : '';
  const packageGuide = templateMarkdown
    ? extractPackageSelectionGuide(templateMarkdown, classification.version)
    : '';

  const channelNotice = classification.isPrerelease
    ? [
        '> 渠道：**beta / 预发布构建（prerelease）** — 仅供测试与灰度验证，正式稳定版请查看最新里程碑 Release。',
        '> Channel: **beta / prerelease build** — published for testing and staged rollout; for production use, see the latest curated milestone Release.',
        '> 也可从 [官网下载](https://www.rongxzyai.com/#download) 获取稳定安装包。',
      ].join('\n')
    : [
        '> 渠道：**beta（待提升至 stable）** — 完整安装包与校验信息见下方；也可从 [官网下载](https://www.rongxzyai.com/#download)。',
        '> Channel: **beta (pending milestone promotion to stable)** — installers and checksums are listed below.',
      ].join('\n');

  const sections: string[] = [
    `## ${classification.title}`,
    '',
    channelNotice,
    '',
    buildReleaseDownloadLinksSection({
      repo,
      version: classification.version,
      assetNames: options.assetNames,
    }),
  ];

  if (packageGuide) {
    sections.push('', packageGuide);
  }

  sections.push('', '---');
  return `${sections.join('\n')}\n`;
}

export function resolvePromotionPlan(options: {
  version: string;
  repo?: string;
  promoteMilestone?: boolean;
  notesPath?: string;
  repoRoot?: string;
  assetNames?: readonly string[];
}): PromotionPlan {
  const classification = classifyRelease(options.version);
  const repo = options.repo || DEFAULT_GITHUB_REPOSITORY;
  const repoRoot = options.repoRoot ?? process.cwd();

  if (classification.isPrerelease) {
    if (options.promoteMilestone) {
      throw new Error(
        `Cannot promote prerelease version ${classification.tag} as a latest GitHub milestone release. ` +
          'Prerelease tags (such as -build.N) remain GitHub prereleases even after Velopack stable feed promotion.',
      );
    }
    return {
      action: PromotionAction.KeepPrerelease,
      version: classification.version,
      tag: classification.tag,
      title: classification.title,
      prerelease: true,
      makeLatest: false,
    };
  }

  const resolvedNotesPath = options.notesPath
    ? path.isAbsolute(options.notesPath)
      ? options.notesPath
      : path.join(repoRoot, options.notesPath)
    : defaultMilestoneNotesPath(classification.version, repoRoot);

  if (!fs.existsSync(resolvedNotesPath)) {
    throw new Error(
      `Missing curated bilingual milestone notes file: ${resolvedNotesPath}. ` +
        `Create curated EN/ZH release notes (based on ${DEFAULT_RELEASE_NOTES_TEMPLATE_REL_PATH}) ` +
        `before promoting ${classification.tag} to latest GitHub release.`,
    );
  }

  const curatedNotes = fs.readFileSync(resolvedNotesPath, 'utf8').trim();
  if (!curatedNotes) {
    throw new Error(
      `Curated bilingual milestone notes file is empty: ${resolvedNotesPath}. ` +
        `Add EN/ZH highlights before promoting ${classification.tag} to latest GitHub release.`,
    );
  }

  const normalizedNotes = curatedNotes
    .replaceAll('<version>', classification.version)
    .replaceAll('<版本号>', classification.version);

  const hasChecksumLink = normalizedNotes.includes(CHECKSUM_ASSET_NAME);
  const downloadSection = buildReleaseDownloadLinksSection({
    repo,
    version: classification.version,
    assetNames: options.assetNames ?? [],
  });

  const body = hasChecksumLink
    ? `${normalizedNotes}\n`
    : `${normalizedNotes}\n\n${downloadSection}\n`;

  return {
    action: PromotionAction.PromoteMilestone,
    version: classification.version,
    tag: classification.tag,
    title: classification.title,
    prerelease: false,
    makeLatest: true,
    notesPath: resolvedNotesPath,
    body,
  };
}

function parseCliArgs(argv: string[]): { command: string; flags: Map<string, string> } {
  const [command = '', ...rest] = argv;
  const flags = new Map<string, string>();
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = rest[i + 1];
    if (!next || next.startsWith('--')) {
      flags.set(key, 'true');
    } else {
      flags.set(key, next);
      i += 1;
    }
  }
  return { command, flags };
}

function requireFlag(flags: Map<string, string>, name: string): string {
  const value = flags.get(name);
  if (!value) {
    throw new Error(`Missing required flag --${name}`);
  }
  return value;
}

function readAssetNames(flags: Map<string, string>): string[] {
  const assetsDir = flags.get('assets-dir');
  if (assetsDir && fs.existsSync(assetsDir)) {
    return fs
      .readdirSync(assetsDir, { withFileTypes: true })
      .filter(entry => entry.isFile())
      .map(entry => entry.name)
      .sort();
  }
  const assetsFile = flags.get('assets-file');
  if (assetsFile && fs.existsSync(assetsFile)) {
    return fs
      .readFileSync(assetsFile, 'utf8')
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean);
  }
  const assetsCsv = flags.get('assets');
  if (assetsCsv) {
    return assetsCsv
      .split(',')
      .map(item => item.trim())
      .filter(Boolean);
  }
  return [];
}

function appendGithubOutput(outputPath: string | undefined, values: Record<string, string>): void {
  if (!outputPath) return;
  const lines = Object.entries(values).map(([key, value]) => `${key}=${value}`);
  fs.appendFileSync(outputPath, `${lines.join('\n')}\n`, 'utf8');
}

function runCli(argv: string[]): void {
  const { command, flags } = parseCliArgs(argv);
  const githubOutput = flags.get('github-output') ?? process.env.GITHUB_OUTPUT;
  const repo = flags.get('repo') ?? process.env.GITHUB_REPOSITORY ?? DEFAULT_GITHUB_REPOSITORY;

  if (command === 'prepare-release') {
    const version = requireFlag(flags, 'version');
    const outPath = requireFlag(flags, 'out');
    const classification = classifyRelease(version);
    const assetNames = readAssetNames(flags);
    const body = renderPreReleaseBody({
      version: classification.version,
      repo,
      assetNames,
      templatePath: flags.get('template-path'),
    });
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    fs.writeFileSync(outPath, body, 'utf8');
    // Tag releases start on Velopack beta and remain GitHub prereleases until promote.yml
    // promotes a curated milestone; -build.N and SemVer prereleases always stay prereleases.
    appendGithubOutput(githubOutput, {
      version: classification.version,
      tag: classification.tag,
      title: classification.title,
      kind: classification.kind,
      prerelease: 'true',
      make_latest: 'false',
      body_path: outPath,
    });
    console.log(
      `[GitHubReleaseNotes] prepared ${classification.kind} release ${classification.tag} (${assetNames.length} assets)`,
    );
    return;
  }

  if (command === 'prepare-promotion') {
    const version = requireFlag(flags, 'version');
    const outPath = flags.get('out');
    const promoteMilestone = flags.get('promote-milestone') === 'true';
    const notesPath = flags.get('notes-path') || undefined;
    const assetNames = readAssetNames(flags);

    const plan = resolvePromotionPlan({
      version,
      repo,
      promoteMilestone,
      notesPath,
      assetNames,
    });

    let writtenBodyPath = '';
    if (plan.body && outPath) {
      fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
      fs.writeFileSync(outPath, plan.body, 'utf8');
      writtenBodyPath = outPath;
    }

    appendGithubOutput(githubOutput, {
      action: plan.action,
      version: plan.version,
      tag: plan.tag,
      title: plan.title,
      prerelease: plan.prerelease ? 'true' : 'false',
      make_latest: plan.makeLatest ? 'true' : 'false',
      body_path: writtenBodyPath,
    });
    console.log(
      `[GitHubReleaseNotes] promotion plan for ${plan.tag}: action=${plan.action} prerelease=${plan.prerelease} latest=${plan.makeLatest}`,
    );
    return;
  }

  throw new Error(
    `Unknown command "${command}". Expected one of: prepare-release, prepare-promotion`,
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    runCli(process.argv.slice(2));
  } catch (error) {
    console.error(`[GitHubReleaseNotes] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
