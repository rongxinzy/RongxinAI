import crypto from 'crypto';
import { app } from 'electron';
import { safeExtractZip } from '../libs/safeExtractZip';
import fs from 'fs';
import path from 'path';

import { cpRecursiveSync } from '../fsCompat';
import { t } from '../i18n';
import { mergeReports } from '../libs/skillSecurity/skillSecurityScanner';
import { scanSkillDirsAsync } from '../libs/skillSecurity/skillSecurityScanPool';
import type { SecurityReportAction, SkillSecurityReport } from '../../shared/skills/securityTypes';
import { SKILL_FILE_NAME } from './constants';
import {
  downloadGithubArchive,
  downloadNpmPackage,
  downloadZipUrl,
  isNpmPackageSpec,
  isRemoteZipUrl,
} from './downloadUtils';
import {
  deriveRepoName,
  normalizeGitSource,
  parseGithubRepoSource,
  resolveGitCommand,
} from './gitUtils';
import { resolveMarketplaceSkillSource } from './marketplaceSource';
import { findSkillSourceDirsAsync } from '../workbenchTask/artifactWorkerPool';
import {
  findDuplicateSkillName,
  isZipFile,
  normalizeFolderName,
  resolveWithin,
} from './skillMarkdown';
import type { SkillInstallOptions, SkillManagerContext, SkillRecord } from './types';
import { cleanupPathSafely, normalizeWindowsSkillDirectoryAttrs } from './windowsFs';
import { runCommand } from './processRunner';

export async function downloadSkillImpl(
  ctx: SkillManagerContext,
  source: string,
  options: SkillInstallOptions = {},
): Promise<{
  success: boolean;
  skills?: SkillRecord[];
  error?: string;
  auditReport?: SkillSecurityReport;
  pendingInstallId?: string;
}> {
  let cleanupPath: string | null = null;
  try {
    const trimmed = source.trim();
    if (!trimmed) {
      return { success: false, error: 'Missing skill source' };
    }

    const resolvedSource = await resolveMarketplaceSkillSource(trimmed);
    if (!resolvedSource) {
      return { success: false, error: t('skillErrModelScopeInstallUnavailable') };
    }

    console.log(`[SkillManager] downloadSkill: source="${trimmed}" resolved="${resolvedSource}"`);
    const root = ctx.ensureSkillsRoot();
    let localSource = resolvedSource;
    if (fs.existsSync(localSource)) {
      const stat = fs.statSync(localSource);
      if (stat.isFile()) {
        if (isZipFile(localSource)) {
          console.log('[SkillManager] downloadSkill: detected local zip file');
          const tempRoot = fs.mkdtempSync(path.join(app.getPath('temp'), 'zhiyuan-skill-zip-'));
          await safeExtractZip(localSource, { dir: tempRoot });
          localSource = tempRoot;
          cleanupPath = tempRoot;
        } else if (path.basename(localSource) === SKILL_FILE_NAME) {
          console.log('[SkillManager] downloadSkill: detected local SKILL.md file');
          localSource = path.dirname(localSource);
        } else {
          return {
            success: false,
            error: 'Skill source must be a directory, zip file, or SKILL.md file',
          };
        }
      } else {
        console.log('[SkillManager] downloadSkill: detected local directory');
      }
    } else if (isRemoteZipUrl(resolvedSource)) {
      console.log('[SkillManager] downloadSkill: detected remote zip URL');
      const tempRoot = fs.mkdtempSync(path.join(app.getPath('temp'), 'zhiyuan-skill-zip-'));
      cleanupPath = tempRoot;
      localSource = await downloadZipUrl(resolvedSource, tempRoot);
    } else if (isNpmPackageSpec(resolvedSource)) {
      console.log(`[SkillManager] downloadSkill: detected npm package spec "${resolvedSource}"`);
      const tempRoot = fs.mkdtempSync(path.join(app.getPath('temp'), 'zhiyuan-skill-npm-'));
      cleanupPath = tempRoot;
      localSource = await downloadNpmPackage(resolvedSource, tempRoot);
      console.log(`[SkillManager] downloadSkill: npm package extracted to ${localSource}`);
    } else {
      const normalized = normalizeGitSource(resolvedSource);
      if (!normalized) {
        return { success: false, error: t('skillErrInvalidSource') };
      }
      const tempRoot = fs.mkdtempSync(path.join(app.getPath('temp'), 'zhiyuan-skill-'));
      cleanupPath = tempRoot;
      const repoName = normalizeFolderName(
        normalized.repoNameHint || deriveRepoName(normalized.repoUrl),
      );
      const clonePath = path.join(tempRoot, repoName);
      const githubSource = parseGithubRepoSource(normalized.repoUrl);
      let downloadedSourceRoot = clonePath;

      // Prefer HTTP zip download for GitHub repos (no git dependency required).
      // Fall back to git clone only for non-GitHub sources or if download fails.
      let downloaded = false;
      if (githubSource) {
        console.log(
          `[SkillManager] downloadSkill: trying GitHub HTTP zip download for ${githubSource.owner}/${githubSource.repo}`,
        );
        try {
          downloadedSourceRoot = await downloadGithubArchive(
            githubSource,
            tempRoot,
            normalized.ref,
          );
          downloaded = true;
          console.log(
            `[SkillManager] downloadSkill: GitHub HTTP download succeeded 鈫?${downloadedSourceRoot}`,
          );
        } catch (err) {
          console.log(
            `[SkillManager] downloadSkill: GitHub HTTP download failed: ${err instanceof Error ? err.message : err}, falling back to git clone`,
          );
        }
      }

      if (!downloaded) {
        console.log(`[SkillManager] downloadSkill: using git clone for ${normalized.repoUrl}`);
        const cloneArgs = ['clone', '--depth', '1'];
        if (normalized.ref) {
          cloneArgs.push('--branch', normalized.ref);
        }
        cloneArgs.push(normalized.repoUrl, clonePath);
        const gitRuntime = await resolveGitCommand();
        try {
          await runCommand(gitRuntime.command, cloneArgs, { env: gitRuntime.env });
        } catch (error) {
          const errno = (error as NodeJS.ErrnoException | null)?.code;
          if (errno === 'ENOENT' && process.platform === 'win32') {
            throw new Error(
              'Failed to download skill. Git is not installed.' +
                ' Please install Git for Windows, or use a GitHub URL (HTTP download).',
            );
          }
          throw error;
        }
      }

      if (normalized.sourceSubpath) {
        const scopedSource = resolveWithin(downloadedSourceRoot, normalized.sourceSubpath);
        if (!fs.existsSync(scopedSource)) {
          return {
            success: false,
            error: `Path "${normalized.sourceSubpath}" not found in repository`,
          };
        }
        const scopedStat = fs.statSync(scopedSource);
        if (scopedStat.isFile()) {
          if (path.basename(scopedSource) === SKILL_FILE_NAME) {
            localSource = path.dirname(scopedSource);
          } else {
            return {
              success: false,
              error: 'GitHub path must point to a directory or SKILL.md file',
            };
          }
        } else {
          localSource = scopedSource;
        }
      } else {
        localSource = downloadedSourceRoot;
      }
    }

    const skillDirs = await findSkillSourceDirsAsync(localSource);
    if (skillDirs.length === 0) {
      cleanupPathSafely(cleanupPath);
      cleanupPath = null;
      return { success: false, error: t('skillErrNoSkillMd') };
    }

    const duplicateSkillName = findDuplicateSkillName(
      skillDirs,
      (await ctx.listSkills()).map(skill => skill.name),
    );
    if (duplicateSkillName) {
      cleanupPathSafely(cleanupPath);
      cleanupPath = null;
      return {
        success: false,
        error: t('skillErrAlreadyInstalled', { name: duplicateSkillName }),
      };
    }

    // Security scan before installation
    let auditReport: SkillSecurityReport | null = null;
    try {
      console.log(`[SkillManager] Starting security scan for ${skillDirs.length} skill dir(s)...`);
      const reports = await scanSkillDirsAsync(skillDirs);
      auditReport = mergeReports(reports);
      if (auditReport) {
        console.log(
          `[SkillManager] Security scan complete: riskLevel=${auditReport.riskLevel}, score=${auditReport.riskScore}, findings=${auditReport.findings.length}, duration=${auditReport.scanDurationMs}ms`,
        );
        for (const f of auditReport.findings) {
          console.log(
            `[SkillManager]   [${f.severity}] ${f.dimension} | ${f.ruleId} 鈫?${f.file}${f.line ? ':' + f.line : ''}`,
          );
        }
      }
    } catch (err) {
      console.warn('[SkillManager] Security scan failed (non-blocking):', err);
    }

    // If risk detected, cache for user confirmation instead of auto-installing
    if (auditReport && auditReport.riskLevel !== 'safe') {
      const pendingId = crypto.randomUUID();
      console.log(
        `[SkillManager] Risk detected (${auditReport.riskLevel}), pending user confirmation: ${pendingId}`,
      );
      const timer = setTimeout(
        () => {
          const pending = ctx.pendingInstalls.get(pendingId);
          if (pending) {
            cleanupPathSafely(pending.cleanupPath);
            ctx.pendingInstalls.delete(pendingId);
            console.log(`[SkillManager] Pending install ${pendingId} expired (TTL)`);
          }
        },
        5 * 60 * 1000,
      );

      ctx.pendingInstalls.set(pendingId, {
        cleanupPath,
        root,
        skillDirs,
        timer,
        iconUrl: options.iconUrl,
        displayName: options.displayName,
      });

      return {
        success: true,
        auditReport,
        pendingInstallId: pendingId,
      };
    }

    // Safe or scan failed — install directly
    console.log(`[SkillManager] Skill is safe (or scan failed), installing directly`);
    const duplicateSkillNameBeforeInstall = findDuplicateSkillName(
      skillDirs,
      (await ctx.listSkills()).map(skill => skill.name),
    );
    if (duplicateSkillNameBeforeInstall) {
      cleanupPathSafely(cleanupPath);
      cleanupPath = null;
      return {
        success: false,
        error: t('skillErrAlreadyInstalled', { name: duplicateSkillNameBeforeInstall }),
      };
    }

    const installedIds = await installSkillDirsToRoot(skillDirs, root);

    ctx.persistSkillInstallState(installedIds, options);

    cleanupPathSafely(cleanupPath);
    cleanupPath = null;

    ctx.notifySkillsChanged();
    return { success: true, skills: await ctx.listSkills() };
  } catch (error) {
    cleanupPathSafely(cleanupPath);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to download skill',
    };
  }
}

async function installSkillDirsToRoot(skillDirs: string[], root: string): Promise<string[]> {
  const installedIds: string[] = [];
  for (const skillDir of skillDirs) {
    const folderName = normalizeFolderName(path.basename(skillDir));
    let targetDir = resolveWithin(root, folderName);
    let suffix = 1;
    while (fs.existsSync(targetDir)) {
      targetDir = resolveWithin(root, `${folderName}-${suffix}`);
      suffix += 1;
    }
    cpRecursiveSync(skillDir, targetDir);
    const normalizeResult = await normalizeWindowsSkillDirectoryAttrs(targetDir);
    if (normalizeResult.success) {
      console.log('[skills] install normalization applied for "%s" at %s', folderName, targetDir);
    } else {
      console.warn(
        '[skills] install normalization failed for "%s" at %s: %s',
        folderName,
        targetDir,
        normalizeResult.detail || 'unknown',
      );
    }
    installedIds.push(path.basename(targetDir));
  }
  return installedIds;
}

export async function confirmPendingInstallImpl(
  ctx: SkillManagerContext,
  pendingId: string,
  action: SecurityReportAction,
): Promise<{ success: boolean; skills?: SkillRecord[]; error?: string }> {
  console.log(`[SkillManager] confirmPendingInstall: id=${pendingId}, action=${action}`);
  const pending = ctx.pendingInstalls.get(pendingId);
  if (!pending) {
    console.warn(`[SkillManager] Pending install not found: ${pendingId}`);
    return { success: false, error: 'No pending install found' };
  }

  clearTimeout(pending.timer);
  ctx.pendingInstalls.delete(pendingId);

  if (action === 'cancel') {
    cleanupPathSafely(pending.cleanupPath);
    return { success: true };
  }

  let installedIds: string[];
  try {
    const duplicateSkillName = findDuplicateSkillName(
      pending.skillDirs,
      (await ctx.listSkills()).map(skill => skill.name),
    );
    if (duplicateSkillName) {
      return {
        success: false,
        error: t('skillErrAlreadyInstalled', { name: duplicateSkillName }),
      };
    }
    installedIds = await installSkillDirsToRoot(pending.skillDirs, pending.root);
    ctx.persistSkillInstallState(installedIds, pending);
  } finally {
    cleanupPathSafely(pending.cleanupPath);
  }

  ctx.notifySkillsChanged();
  if (action === 'installDisabled') {
    return { success: true, skills: await ctx.setSkillsEnabled(installedIds, false) };
  }
  return { success: true, skills: await ctx.listSkills() };
}
