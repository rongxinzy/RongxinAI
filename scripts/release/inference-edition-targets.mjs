import { RELEASE_PLATFORMS, resolveReleasePlatforms } from './release-platform-stages.mjs';

export { RELEASE_PLATFORMS, resolveReleasePlatforms };

/** @typedef {'lite' | 'cpu' | 'cuda'} InferenceEditionVariant */

/** @type {InferenceEditionVariant[]} */
export const WINDOWS_INFERENCE_VARIANTS = ['lite', 'cuda'];

/** @type {InferenceEditionVariant[]} */
export const MACOS_INFERENCE_VARIANTS = ['cpu'];

/**
 * Stable release targets for signed update manifests.
 * Windows ships lite and cuda; macOS ships cpu (Metal) per arch.
 */
export function listRequiredReleaseTargets(platforms = resolveReleasePlatforms()) {
  /** @type {string[]} */
  const targets = [];
  for (const variant of WINDOWS_INFERENCE_VARIANTS) {
    targets.push(`win32:x64:${variant}`);
  }
  for (const arch of ['x64', 'arm64']) {
    for (const edition of MACOS_INFERENCE_VARIANTS) {
      targets.push(`darwin:${arch}:${edition}`);
    }
  }
  return targets.filter(target => platforms.has(target.split(':')[0]));
}

export const REQUIRED_RELEASE_TARGETS = new Set(listRequiredReleaseTargets());

export function isWindowsInferenceVariant(variant) {
  return WINDOWS_INFERENCE_VARIANTS.includes(variant) || variant === 'full';
}

export function isMacosInferenceVariant(variant) {
  return MACOS_INFERENCE_VARIANTS.includes(variant);
}

export function releaseArtifactDirectory(platform, arch, variant) {
  return `${platform}-${arch}-${variant}`;
}

export function candidateTargetFromReleaseTarget(releaseTarget) {
  const [platform, arch, variant] = releaseTarget.split(':');
  if (!platform || !arch || !variant) {
    throw new Error(`Invalid release target: ${releaseTarget}`);
  }
  return `${platform}-${arch}-${variant}`;
}

export function resolveReleaseArtifactFormat(platform, variant, kind = 'installer') {
  if (kind === 'desync-index') {
    return { extension: '.caidx', contentType: 'application/octet-stream' };
  }
  if (platform === 'win32' && isWindowsInferenceVariant(variant)) {
    return {
      extension: '.exe',
      contentType: 'application/vnd.microsoft.portable-executable',
    };
  }
  if (platform === 'darwin' && isMacosInferenceVariant(variant)) {
    return { extension: '.dmg', contentType: 'application/x-apple-diskimage' };
  }
  throw new Error(`Unsupported release target: ${platform}:${variant}`);
}
