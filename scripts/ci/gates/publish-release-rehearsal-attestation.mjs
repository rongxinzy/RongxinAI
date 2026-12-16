#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
import {
  RELEASE_REHEARSAL_ATTESTATION_FILE,
  buildReleaseRehearsalAttestation,
} from './release-candidate-attestation.ts';

try {
  const attestation = buildReleaseRehearsalAttestation({
    repository: process.env.GITHUB_REPOSITORY ?? '',
    workflowRunId: Number(process.env.GITHUB_RUN_ID),
    workflowRunAttempt: Number(process.env.GITHUB_RUN_ATTEMPT),
    dispatchRef: process.env.GITHUB_REF ?? '',
    workflowHeadSha: process.env.GITHUB_SHA ?? '',
    sourceCommit: process.env.SOURCE_COMMIT ?? '',
    rehearsalVersion: process.env.REHEARSAL_VERSION ?? '',
  });
  writeFileSync(RELEASE_REHEARSAL_ATTESTATION_FILE, `${JSON.stringify(attestation, null, 2)}\n`);
  console.log(`[ReleaseRehearsal] wrote attestation for ${attestation.sourceCommit}`);
} catch (error) {
  console.error('[ReleaseRehearsal] attestation failed:', error);
  process.exit(1);
}
