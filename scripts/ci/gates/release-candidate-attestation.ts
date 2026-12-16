import { PackagingJob } from './constants.ts';

export const RELEASE_CANDIDATE_ATTESTATION_SCHEMA_VERSION = 1 as const;
export const RELEASE_CANDIDATE_ATTESTATION_ARTIFACT_NAME = 'release-candidate-attestation';
export const RELEASE_CANDIDATE_ATTESTATION_FILE = 'release-candidate-attestation.json';
const PREFLIGHT_SOURCE_SCHEMA_VERSION = 1 as const;
export const PREFLIGHT_SOURCE_ARTIFACT_NAME = 'release-preflight-source';
export const PREFLIGHT_SOURCE_RECORD_FILE = 'release-preflight-source.json';
const RELEASE_PREFLIGHT_WORKFLOW_PATH = '.github/workflows/release-preflight.yml';
export const RELEASE_REHEARSAL_ATTESTATION_SCHEMA_VERSION = 1 as const;
export const RELEASE_REHEARSAL_ATTESTATION_ARTIFACT_NAME = 'release-rehearsal-attestation';
export const RELEASE_REHEARSAL_ATTESTATION_FILE = 'release-rehearsal-attestation.json';
const RELEASE_WORKFLOW_PATH = '.github/workflows/release.yml';

export type PreflightSourceRecordV1 = {
  schemaVersion: typeof PREFLIGHT_SOURCE_SCHEMA_VERSION;
  repository: string;
  workflowPath: typeof RELEASE_PREFLIGHT_WORKFLOW_PATH;
  workflowRunId: number;
  workflowRunAttempt: number;
  dispatchRef: string;
  workflowHeadSha: string;
  sourceCommit: string;
  includePackaging: boolean;
  issuedAt: string;
};

export type ReleaseCandidateAttestationV1 = {
  schemaVersion: typeof RELEASE_CANDIDATE_ATTESTATION_SCHEMA_VERSION;
  repository: string;
  workflowPath: typeof RELEASE_PREFLIGHT_WORKFLOW_PATH;
  workflowRunId: number;
  workflowRunAttempt: number;
  dispatchRef: string;
  workflowHeadSha: string;
  sourceCommit: string;
  includePackaging: true;
  preflightGate: 'success';
  packaging: Record<(typeof PackagingJob)[keyof typeof PackagingJob], 'success'>;
  issuedAt: string;
};

const shaPattern = /^[0-9a-f]{40}$/;

function requireString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`${label} must be a non-empty string`);
  }
  return value;
}

function requireSha(value: unknown, label: string): string {
  const sha = requireString(value, label);
  if (!shaPattern.test(sha)) throw new Error(`Invalid ${label}`);
  return sha;
}

export function buildPreflightSourceRecord(input: {
  repository: string;
  workflowRunId: number;
  workflowRunAttempt: number;
  dispatchRef: string;
  workflowHeadSha: string;
  sourceCommit: string;
  includePackaging: boolean;
  issuedAt?: string;
}): PreflightSourceRecordV1 {
  for (const sha of [input.workflowHeadSha, input.sourceCommit]) {
    if (!shaPattern.test(sha)) throw new Error(`Invalid Git SHA: ${sha}`);
  }
  return {
    schemaVersion: PREFLIGHT_SOURCE_SCHEMA_VERSION,
    repository: input.repository,
    workflowPath: RELEASE_PREFLIGHT_WORKFLOW_PATH,
    workflowRunId: input.workflowRunId,
    workflowRunAttempt: input.workflowRunAttempt,
    dispatchRef: input.dispatchRef,
    workflowHeadSha: input.workflowHeadSha,
    sourceCommit: input.sourceCommit,
    includePackaging: input.includePackaging,
    issuedAt: input.issuedAt ?? new Date().toISOString(),
  };
}

export function parsePreflightSourceRecord(
  value: unknown,
  expected: { repository: string; sourceCommit?: string },
): PreflightSourceRecordV1 {
  if (typeof value !== 'object' || value === null) {
    throw new Error('Preflight source record must be an object');
  }
  const record = value as Record<string, unknown>;
  if (record.schemaVersion !== PREFLIGHT_SOURCE_SCHEMA_VERSION) {
    throw new Error(`Unsupported source record schemaVersion: ${String(record.schemaVersion)}`);
  }
  const repository = requireString(record.repository, 'repository');
  if (repository !== expected.repository) {
    throw new Error(
      `Source record repository mismatch: expected ${expected.repository}, got ${repository}`,
    );
  }
  if (requireString(record.workflowPath, 'workflowPath') !== RELEASE_PREFLIGHT_WORKFLOW_PATH) {
    throw new Error('Unexpected source record workflowPath');
  }
  const sourceCommit = requireSha(record.sourceCommit, 'sourceCommit');
  requireSha(record.workflowHeadSha, 'workflowHeadSha');
  if (expected.sourceCommit && sourceCommit !== expected.sourceCommit) {
    throw new Error(
      `Source record sourceCommit mismatch: expected ${expected.sourceCommit}, got ${sourceCommit}`,
    );
  }
  if (typeof record.includePackaging !== 'boolean') {
    throw new Error('Source record includePackaging must be boolean');
  }
  return record as PreflightSourceRecordV1;
}

export function buildReleaseCandidateAttestation(input: {
  repository: string;
  workflowRunId: number;
  workflowRunAttempt: number;
  dispatchRef: string;
  workflowHeadSha: string;
  sourceCommit: string;
  packagingResults: Record<(typeof PackagingJob)[keyof typeof PackagingJob], string>;
  issuedAt?: string;
}): ReleaseCandidateAttestationV1 {
  for (const sha of [input.workflowHeadSha, input.sourceCommit]) {
    if (!shaPattern.test(sha)) throw new Error(`Invalid Git SHA: ${sha}`);
  }
  for (const name of Object.values(PackagingJob)) {
    if (input.packagingResults[name] !== 'success') {
      throw new Error(`Packaging job ${name} must be success before attestation`);
    }
  }
  return {
    schemaVersion: RELEASE_CANDIDATE_ATTESTATION_SCHEMA_VERSION,
    repository: input.repository,
    workflowPath: RELEASE_PREFLIGHT_WORKFLOW_PATH,
    workflowRunId: input.workflowRunId,
    workflowRunAttempt: input.workflowRunAttempt,
    dispatchRef: input.dispatchRef,
    workflowHeadSha: input.workflowHeadSha,
    sourceCommit: input.sourceCommit,
    includePackaging: true,
    preflightGate: 'success',
    packaging: {
      [PackagingJob.Windows]: 'success',
    },
    issuedAt: input.issuedAt ?? new Date().toISOString(),
  };
}

export function parseReleaseCandidateAttestation(
  value: unknown,
  expected: { repository: string; sourceCommit: string },
): ReleaseCandidateAttestationV1 {
  if (typeof value !== 'object' || value === null) {
    throw new Error('Attestation must be an object');
  }
  const record = value as Record<string, unknown>;
  if (record.schemaVersion !== RELEASE_CANDIDATE_ATTESTATION_SCHEMA_VERSION) {
    throw new Error(`Unsupported attestation schemaVersion: ${String(record.schemaVersion)}`);
  }
  const repository = requireString(record.repository, 'repository');
  if (repository !== expected.repository) {
    throw new Error(
      `Attestation repository mismatch: expected ${expected.repository}, got ${repository}`,
    );
  }
  const workflowPath = requireString(record.workflowPath, 'workflowPath');
  if (workflowPath !== RELEASE_PREFLIGHT_WORKFLOW_PATH) {
    throw new Error(`Unexpected workflowPath: ${workflowPath}`);
  }
  const sourceCommit = requireSha(record.sourceCommit, 'sourceCommit');
  requireSha(record.workflowHeadSha, 'workflowHeadSha');
  if (sourceCommit !== expected.sourceCommit) {
    throw new Error(
      `Attestation sourceCommit mismatch: expected ${expected.sourceCommit}, got ${sourceCommit}`,
    );
  }
  if (record.includePackaging !== true) {
    throw new Error('Release gate requires includePackaging=true attestation');
  }
  if (record.preflightGate !== 'success') {
    throw new Error('Attestation preflightGate must be success');
  }
  const packaging = record.packaging;
  if (typeof packaging !== 'object' || packaging === null) {
    throw new Error('Attestation packaging must be an object');
  }
  for (const name of Object.values(PackagingJob)) {
    if ((packaging as Record<string, unknown>)[name] !== 'success') {
      throw new Error(`Attestation packaging.${name} must be success`);
    }
  }
  const workflowRunId = record.workflowRunId;
  if (typeof workflowRunId !== 'number' || !Number.isInteger(workflowRunId)) {
    throw new Error('workflowRunId must be an integer');
  }
  const workflowRunAttempt = record.workflowRunAttempt;
  if (typeof workflowRunAttempt !== 'number' || !Number.isInteger(workflowRunAttempt)) {
    throw new Error('workflowRunAttempt must be an integer');
  }
  requireString(record.dispatchRef, 'dispatchRef');
  requireString(record.issuedAt, 'issuedAt');

  return record as ReleaseCandidateAttestationV1;
}

export type ReleaseRehearsalAttestationV1 = {
  schemaVersion: typeof RELEASE_REHEARSAL_ATTESTATION_SCHEMA_VERSION;
  repository: string;
  workflowPath: typeof RELEASE_WORKFLOW_PATH;
  workflowRunId: number;
  workflowRunAttempt: number;
  dispatchRef: string;
  workflowHeadSha: string;
  sourceCommit: string;
  rehearsalVersion: string;
  rehearsal: true;
  publicBeta: 'success';
  publicStable: 'success';
  issuedAt: string;
};

export function buildReleaseRehearsalAttestation(input: {
  repository: string;
  workflowRunId: number;
  workflowRunAttempt: number;
  dispatchRef: string;
  workflowHeadSha: string;
  sourceCommit: string;
  rehearsalVersion: string;
  issuedAt?: string;
}): ReleaseRehearsalAttestationV1 {
  if (!input.repository) throw new Error('repository is required');
  if (!Number.isInteger(input.workflowRunId) || !Number.isInteger(input.workflowRunAttempt)) {
    throw new Error('workflow run metadata is required');
  }
  requireSha(input.workflowHeadSha, 'workflowHeadSha');
  requireSha(input.sourceCommit, 'sourceCommit');
  if (!/^\d+\.\d+\.\d+-acceptance\.[1-9]\d*$/.test(input.rehearsalVersion)) {
    throw new Error('rehearsalVersion must end in -acceptance.N');
  }
  return {
    schemaVersion: RELEASE_REHEARSAL_ATTESTATION_SCHEMA_VERSION,
    repository: input.repository,
    workflowPath: RELEASE_WORKFLOW_PATH,
    workflowRunId: input.workflowRunId,
    workflowRunAttempt: input.workflowRunAttempt,
    dispatchRef: input.dispatchRef,
    workflowHeadSha: input.workflowHeadSha,
    sourceCommit: input.sourceCommit,
    rehearsalVersion: input.rehearsalVersion,
    rehearsal: true,
    publicBeta: 'success',
    publicStable: 'success',
    issuedAt: input.issuedAt ?? new Date().toISOString(),
  };
}

export function parseReleaseRehearsalAttestation(
  value: unknown,
  expected: { repository: string; sourceCommit: string },
): ReleaseRehearsalAttestationV1 {
  if (typeof value !== 'object' || value === null) {
    throw new Error('Rehearsal attestation must be an object');
  }
  const record = value as Record<string, unknown>;
  if (record.schemaVersion !== RELEASE_REHEARSAL_ATTESTATION_SCHEMA_VERSION) {
    throw new Error('Unsupported rehearsal attestation schemaVersion');
  }
  if (record.repository !== expected.repository) throw new Error('Rehearsal repository mismatch');
  if (record.workflowPath !== RELEASE_WORKFLOW_PATH)
    throw new Error('Unexpected rehearsal workflow');
  if (record.sourceCommit !== expected.sourceCommit) throw new Error('Rehearsal source mismatch');
  requireSha(record.workflowHeadSha, 'workflowHeadSha');
  if (record.rehearsal !== true) throw new Error('Attestation is not a signed rehearsal');
  if (
    typeof record.rehearsalVersion !== 'string' ||
    !/^\d+\.\d+\.\d+-acceptance\.[1-9]\d*$/.test(record.rehearsalVersion)
  ) {
    throw new Error('Invalid rehearsalVersion');
  }
  if (record.publicBeta !== 'success' || record.publicStable !== 'success') {
    throw new Error('Public beta and stable verification must succeed');
  }
  if (!Number.isInteger(record.workflowRunId) || !Number.isInteger(record.workflowRunAttempt)) {
    throw new Error('Invalid rehearsal workflow metadata');
  }
  requireString(record.dispatchRef, 'dispatchRef');
  requireString(record.issuedAt, 'issuedAt');
  return record as ReleaseRehearsalAttestationV1;
}
