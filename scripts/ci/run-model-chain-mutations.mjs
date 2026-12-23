#!/usr/bin/env node
/**
 * Mutation gate for PR #1659/#1660 model-chain invariants.
 *
 * Applies single-point regressions across model limit clamping, adaptive 400
 * ceiling recovery, error classification, and compaction truncation fallback,
 * verifying each mutant is killed by its tightest unit test subset.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const COMPAT_FILE = 'src/main/libs/agentEngine/piMagpieModelCompat.ts';
const COMPAT_TEST = 'src/main/libs/agentEngine/piMagpieModelCompat.test.ts';
const GUARD_FILE = 'src/main/libs/agentEngine/piMagpieApiGuard.ts';
const GUARD_TEST = 'src/main/libs/agentEngine/piMagpieApiGuard.test.ts';
const ERROR_FILE = 'src/common/coworkError.ts';
const ERROR_TEST = 'src/common/coworkError.test.ts';
const COMPACTION_FILE = 'src/main/libs/agentEngine/piCompactionEvents.ts';
const COMPACTION_TEST = 'src/main/libs/agentEngine/piCompactionEvents.test.ts';

export const MODEL_CHAIN_MUTATIONS = Object.freeze([
  Object.freeze({
    id: 'M1',
    description: 'Lower fallback max output tokens from 32768 back to 8192',
    file: COMPAT_FILE,
    target: 'export const DEFAULT_MAGPIE_FALLBACK_MAX_OUTPUT_TOKENS = 32768;',
    replacement: 'export const DEFAULT_MAGPIE_FALLBACK_MAX_OUTPUT_TOKENS = 8192;',
    tests: [COMPAT_TEST],
  }),
  Object.freeze({
    id: 'M2',
    description: 'Remove 32K fallback cap when max_output_tokens is omitted',
    file: COMPAT_FILE,
    target: '    : Math.min(DEFAULT_MAGPIE_FALLBACK_MAX_OUTPUT_TOKENS, safeContextWindow);',
    replacement: '    : safeContextWindow;',
    tests: [COMPAT_TEST],
  }),
  Object.freeze({
    id: 'M3',
    description: 'Ignore explicit max_output_tokens and always fall back to 32K',
    file: COMPAT_FILE,
    target:
      '  const maxTokens = hasExplicitMaxOutputTokens\n' +
      '    ? Math.max(1, Math.min(selected.max_output_tokens!, safeContextWindow))\n' +
      '    : Math.min(DEFAULT_MAGPIE_FALLBACK_MAX_OUTPUT_TOKENS, safeContextWindow);',
    replacement:
      '  const maxTokens = Math.min(DEFAULT_MAGPIE_FALLBACK_MAX_OUTPUT_TOKENS, safeContextWindow);',
    tests: [COMPAT_TEST],
  }),
  Object.freeze({
    id: 'M4',
    description: 'Disable parseMaxTokensCeilingFromErrorBody adaptive 400 parsing',
    file: GUARD_FILE,
    target:
      'export function parseMaxTokensCeilingFromErrorBody(bodyText: string): number | undefined {\n' +
      '  if (!bodyText) return undefined;',
    replacement:
      'export function parseMaxTokensCeilingFromErrorBody(bodyText: string): number | undefined {\n' +
      '  return undefined;',
    tests: [GUARD_TEST],
  }),
  Object.freeze({
    id: 'M5',
    description: 'Remove context/prompt-length exclusion in parseMaxTokensCeilingFromErrorBody',
    file: GUARD_FILE,
    target:
      '  if (!text || isContextLengthCode || CONTEXT_OVERFLOW_EXCLUSION_RE.test(text)) {\n' +
      '    return undefined;\n' +
      '  }',
    replacement: '  if (!text) {\n' + '    return undefined;\n' + '  }',
    tests: [GUARD_TEST],
  }),
  Object.freeze({
    id: 'M6',
    description: 'Stop persisting learnedMaxOutputTokens after adapting on turn 1',
    file: GUARD_FILE,
    target:
      '        if (clamped) {\n' +
      '          ceilingState.set(ceiling);\n' +
      '          void response.body?.cancel().catch(() => {});',
    replacement:
      '        if (clamped) {\n' + '          void response.body?.cancel().catch(() => {});',
    tests: [GUARD_TEST],
  }),
  Object.freeze({
    id: 'M7',
    description: 'Widen InputTooLong max_tokens rule back to bare max[_\\s]tokens',
    file: ERROR_FILE,
    target: 'max[_\\s]tokens\\s+exceed(?:ed|s)?|exceed(?:ed|s)?\\s+max[_\\s]tokens',
    replacement: 'max[_\\s]tokens',
    tests: [ERROR_TEST],
  }),
  Object.freeze({
    id: 'M8',
    description: 'Flip OutputTruncated.transient from false to true',
    file: ERROR_FILE,
    target:
      '  [CoworkErrorKind.OutputTruncated]: {\n' +
      "    logLevel: 'warn',\n" +
      '    transient: false,',
    replacement:
      '  [CoworkErrorKind.OutputTruncated]: {\n' +
      "    logLevel: 'warn',\n" +
      '    transient: true,',
    tests: [ERROR_TEST],
  }),
  Object.freeze({
    id: 'M9',
    description: 'Remove structural stopReason=length fallback to OutputTruncated',
    file: COMPACTION_FILE,
    target:
      '      const resolved =\n' +
      '        classified.kind === CoworkErrorKind.Unknown &&\n' +
      '        event.reason === PiCompactionReason.Overflow &&\n' +
      '        active.lastAssistantMessage?.stopReason === PiAssistantStopReason.Length\n' +
      '          ? makeCoworkError(CoworkErrorKind.OutputTruncated, errorMessage)\n' +
      '          : classified;',
    replacement: '      const resolved = classified;',
    tests: [COMPACTION_TEST],
  }),
]);

function applyEol(text, eol) {
  return eol === '\r\n' ? text.replace(/\r?\n/g, '\r\n') : text;
}

function countOccurrences(haystack, needle) {
  if (!needle) return 0;
  let count = 0;
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    count += 1;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return count;
}

export function validateMutationAnchors(rootDir, mutations = MODEL_CHAIN_MUTATIONS) {
  const fileCache = new Map();
  const errors = [];
  const results = [];

  for (const mutation of mutations) {
    if (!mutation.target) {
      const error = `UNMATCHED ${mutation.id}: empty target in ${mutation.file}`;
      errors.push(error);
      results.push({ id: mutation.id, file: mutation.file, matches: 0, ok: false, error });
      continue;
    }
    if (mutation.target === mutation.replacement) {
      const error = `INVALID ${mutation.id}: target and replacement are identical in ${mutation.file}`;
      errors.push(error);
      results.push({ id: mutation.id, file: mutation.file, matches: 0, ok: false, error });
      continue;
    }

    const fullPath = path.join(rootDir, mutation.file);
    let content = fileCache.get(fullPath);
    if (content === undefined) {
      if (!fs.existsSync(fullPath)) {
        const error = `UNMATCHED ${mutation.id}: file not found (${mutation.file})`;
        errors.push(error);
        results.push({ id: mutation.id, file: mutation.file, matches: 0, ok: false, error });
        continue;
      }
      content = fs.readFileSync(fullPath, 'utf8');
      fileCache.set(fullPath, content);
    }

    const eol = content.includes('\r\n') ? '\r\n' : '\n';
    const target = applyEol(mutation.target, eol);
    const matches = countOccurrences(content, target);
    if (matches !== 1) {
      const reason =
        matches === 0
          ? `UNMATCHED ${mutation.id}: target not found in ${mutation.file}`
          : `UNMATCHED ${mutation.id}: target matched ${matches} times in ${mutation.file} (expected 1)`;
      errors.push(reason);
      results.push({ id: mutation.id, file: mutation.file, matches, ok: false, error: reason });
      continue;
    }

    results.push({ id: mutation.id, file: mutation.file, matches: 1, ok: true });
  }

  return { ok: errors.length === 0, errors, results };
}

function resolveVitestInvocation(rootDir, testFiles) {
  const localVitest = path.join(rootDir, 'node_modules', 'vitest', 'vitest.mjs');
  const vitestArgs = ['run', '--config', 'vitest.unit.config.ts', '--reporter=dot', ...testFiles];
  if (fs.existsSync(localVitest)) {
    return { command: process.execPath, args: [localVitest, ...vitestArgs], shell: false };
  }
  return {
    command: 'bunx',
    args: ['vitest', ...vitestArgs],
    shell: process.platform === 'win32',
  };
}

function runVitest(rootDir, testFiles, setActiveChild) {
  const { command, args, shell } = resolveVitestInvocation(rootDir, testFiles);
  return new Promise(resolve => {
    const child = spawn(command, args, {
      cwd: rootDir,
      shell,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        CI: 'true',
        VITE_CONFIG_NATIVE_IGNORE_WARNING: 'true',
      },
    });
    setActiveChild(child);

    let output = '';
    child.stdout?.on('data', chunk => {
      output += chunk.toString('utf8');
    });
    child.stderr?.on('data', chunk => {
      output += chunk.toString('utf8');
    });
    child.on('error', error => {
      setActiveChild(null);
      resolve({ status: null, signal: null, error, output });
    });
    child.on('close', (status, signal) => {
      setActiveChild(null);
      resolve({ status, signal, error: null, output });
    });
  });
}

async function main() {
  const args = process.argv.slice(2);
  const unknownArgs = args.filter(arg => arg !== '--list' && arg !== '--ci-gate');
  if (unknownArgs.length > 0) {
    console.error(`Unknown arguments: ${unknownArgs.join(', ')}`);
    console.error('Usage: node scripts/ci/run-model-chain-mutations.mjs [--list | --ci-gate]');
    process.exit(1);
  }

  const listOnly = args.includes('--list');
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const startedAt = performance.now();

  const validation = validateMutationAnchors(rootDir);
  if (listOnly) {
    for (let i = 0; i < MODEL_CHAIN_MUTATIONS.length; i += 1) {
      const mutation = MODEL_CHAIN_MUTATIONS[i];
      const result = validation.results[i];
      const badge = result.ok ? 'OK' : 'UNMATCHED';
      console.log(`${mutation.id} [${badge}] ${mutation.file} - ${mutation.description}`);
      if (!result.ok && result.error) {
        console.error(`  ${result.error}`);
      }
    }
    if (!validation.ok) {
      console.error(`\nAnchor validation failed (${validation.errors.length} error(s)).`);
      process.exit(1);
    }
    console.log(`\nValidated ${MODEL_CHAIN_MUTATIONS.length} mutation anchors.`);
    return;
  }

  if (!validation.ok) {
    console.error('Mutation anchor validation failed (fail-fast):');
    for (const error of validation.errors) {
      console.error(`  ${error}`);
    }
    process.exit(1);
  }

  let activeRestore = null;
  let activeChild = null;
  const restoreActiveFile = () => {
    if (!activeRestore) return;
    const { filePath, original } = activeRestore;
    activeRestore = null;
    fs.writeFileSync(filePath, original, 'utf8');
  };
  const handleSignal = signal => {
    if (activeChild && !activeChild.killed) {
      activeChild.kill('SIGTERM');
    }
    restoreActiveFile();
    process.exit(signal === 'SIGINT' ? 130 : 143);
  };
  process.on('SIGINT', handleSignal);
  process.on('SIGTERM', handleSignal);
  process.on('exit', restoreActiveFile);

  try {
    const baselineTests = [...new Set(MODEL_CHAIN_MUTATIONS.flatMap(m => m.tests))];
    const baselineStart = performance.now();
    const baseline = await runVitest(rootDir, baselineTests, child => {
      activeChild = child;
    });
    const baselineMs = Math.round(performance.now() - baselineStart);
    if (baseline.error || baseline.signal || baseline.status !== 0) {
      console.error(`Baseline test suite failed (${baselineMs}ms):`);
      if (baseline.error) console.error(baseline.error);
      console.error(baseline.output.slice(-2000));
      process.exitCode = 1;
      return;
    }
    console.log(`Baseline passed (${baselineTests.length} test files, ${baselineMs}ms)`);

    const survived = [];
    const errored = [];
    let killedCount = 0;

    for (const mutation of MODEL_CHAIN_MUTATIONS) {
      const fullPath = path.join(rootDir, mutation.file);
      const original = fs.readFileSync(fullPath, 'utf8');
      const eol = original.includes('\r\n') ? '\r\n' : '\n';
      const target = applyEol(mutation.target, eol);
      const replacement = applyEol(mutation.replacement, eol);
      const mutated = original.replace(target, () => replacement);
      const mutantStart = performance.now();

      let run;
      activeRestore = { filePath: fullPath, original };
      try {
        fs.writeFileSync(fullPath, mutated, 'utf8');
        run = await runVitest(rootDir, mutation.tests, child => {
          activeChild = child;
        });
      } finally {
        restoreActiveFile();
      }

      const elapsedMs = Math.round(performance.now() - mutantStart);
      if (run.error || run.signal || run.status === null) {
        errored.push(mutation.id);
        console.error(
          `  ${mutation.id} ERROR (${elapsedMs}ms) ${mutation.description}: ${run.error?.message ?? `signal ${run.signal}`}`,
        );
      } else if (run.status === 0) {
        survived.push(mutation.id);
        console.error(`  ${mutation.id} SURVIVED (${elapsedMs}ms) ${mutation.description}`);
      } else {
        killedCount += 1;
        console.log(`  ${mutation.id} KILLED (${elapsedMs}ms) ${mutation.description}`);
      }
    }

    const totalSec = ((performance.now() - startedAt) / 1000).toFixed(2);
    console.log(
      `Summary: killed=${killedCount}/${MODEL_CHAIN_MUTATIONS.length} survived=${survived.length} errors=${errored.length} elapsed=${totalSec}s`,
    );

    if (survived.length > 0) {
      console.error(`SURVIVED mutants: ${survived.join(', ')}`);
    }
    if (errored.length > 0) {
      console.error(`ERRORED mutants: ${errored.join(', ')}`);
    }
    if (killedCount !== MODEL_CHAIN_MUTATIONS.length || survived.length > 0 || errored.length > 0) {
      process.exitCode = 1;
    }
  } finally {
    restoreActiveFile();
    process.off('SIGINT', handleSignal);
    process.off('SIGTERM', handleSignal);
    process.off('exit', restoreActiveFile);
  }
}

const scriptPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (scriptPath === path.resolve(fileURLToPath(import.meta.url))) {
  await main();
}
