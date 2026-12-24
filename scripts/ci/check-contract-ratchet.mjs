#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSync } from 'oxc-parser';

const MODEL_CHAIN_CONTRACT_PATTERN = /^tests\/modelChain[^/]*\.test\.ts$/;
const MEMORY_CONTRACT_PATTERN = /^tests\/memory[^/]*Contract\.test\.ts$/;
const STREAMING_CONTRACT_PATTERN = /^tests\/streaming[^/]*Contract\.test\.ts$/;
const STREAMING_GUARD_PATTERN = /^tests\/streamingGuards\.test\.ts$/;
const LOCAL_LLM_RESIDENCY_CONTRACT_PATTERN = /^tests\/localLlm[^/]*Contract\.test\.ts$/;
const UPDATER_CONTRACT_PATTERN = /^tests\/updater[^/]*Contract\.test\.ts$/;

const TEST_ROOTS = new Set(['test', 'it', 'describe', 'suite']);
const TEST_CASE_ROOTS = new Set(['test', 'it']);
const FORBIDDEN_TEST_MODIFIERS = new Set(['skip', 'only', 'skipIf']);
const COUNTED_TEST_MODIFIERS = new Set(['concurrent', 'sequential', 'fails']);
const PARAMETERIZED_MODIFIERS = new Set(['each', 'for']);
const FORBIDDEN_VI_METHODS = new Set(['mock', 'doMock']);

function normalizeContractPath(filePath) {
  return String(filePath).replace(/\\/g, '/').replace(/^\.\//, '');
}

export function isProtectedContractFile(filePath) {
  const normalized = normalizeContractPath(filePath);
  return (
    MODEL_CHAIN_CONTRACT_PATTERN.test(normalized) ||
    MEMORY_CONTRACT_PATTERN.test(normalized) ||
    STREAMING_CONTRACT_PATTERN.test(normalized) ||
    STREAMING_GUARD_PATTERN.test(normalized) ||
    LOCAL_LLM_RESIDENCY_CONTRACT_PATTERN.test(normalized) ||
    UPDATER_CONTRACT_PATTERN.test(normalized)
  );
}

function lineOfOffset(text, offset) {
  return text.slice(0, offset).split('\n').length;
}

function walkAst(node, visit) {
  if (!node || typeof node !== 'object') return;
  visit(node);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) {
      for (const child of value) walkAst(child, visit);
    } else if (value && typeof value === 'object') {
      walkAst(value, visit);
    }
  }
}

function getMemberPropertyName(node) {
  if (!node?.property) return null;
  if (!node.computed && node.property.type === 'Identifier') return node.property.name;
  if (
    node.computed &&
    (node.property.type === 'Literal' || node.property.type === 'StringLiteral') &&
    typeof node.property.value === 'string'
  ) {
    return node.property.value;
  }
  return null;
}

function extractMemberChain(node) {
  let current = node;
  while (
    current &&
    (current.type === 'ChainExpression' || current.type === 'ParenthesizedExpression')
  ) {
    current = current.expression;
  }
  if (!current) return null;
  if (current.type === 'Identifier') {
    return { root: current.name, props: [] };
  }
  if (current.type === 'MemberExpression') {
    const parent = extractMemberChain(current.object);
    const prop = getMemberPropertyName(current);
    if (!parent || !prop) return null;
    return { root: parent.root, props: [...parent.props, prop] };
  }
  return null;
}

function checkForbiddenTestChain(chain, normalized, line, violations) {
  if (chain.root === 'skipIf' && chain.props.length === 0) {
    violations.push(`${normalized}:${line} forbidden "skipIf()" in protected contract test`);
    return true;
  }
  if (!TEST_ROOTS.has(chain.root)) return false;
  if (chain.props.some(prop => FORBIDDEN_TEST_MODIFIERS.has(prop))) {
    violations.push(
      `${normalized}:${line} forbidden "${chain.root}.${chain.props.join('.')}" in protected contract test`,
    );
    return true;
  }
  return false;
}

export function analyzeContractTestSource(sourceText, filename) {
  const normalized = normalizeContractPath(filename);
  const { program, errors } = parseSync(normalized, sourceText, { sourceType: 'module' });
  if (errors?.length) {
    return {
      testCount: 0,
      violations: [`${normalized}: failed to parse (${errors[0].message})`],
    };
  }

  const isModelChain = MODEL_CHAIN_CONTRACT_PATTERN.test(normalized);
  const isMemoryContract = MEMORY_CONTRACT_PATTERN.test(normalized);
  const isStreamingContract = STREAMING_CONTRACT_PATTERN.test(normalized);
  const isLocalLlmContract = LOCAL_LLM_RESIDENCY_CONTRACT_PATTERN.test(normalized);
  const isUpdaterContract = UPDATER_CONTRACT_PATTERN.test(normalized);
  const forbidsViMock =
    isModelChain ||
    isMemoryContract ||
    isStreamingContract ||
    isLocalLlmContract ||
    isUpdaterContract;
  const contractKind = isModelChain
    ? 'model-chain'
    : isMemoryContract
      ? 'memory'
      : isStreamingContract
        ? 'streaming'
        : isLocalLlmContract
          ? 'local-llm-residency'
          : 'updater';
  const violations = [];
  let testCount = 0;

  walkAst(program, node => {
    if (node.type !== 'CallExpression') return;
    const line = lineOfOffset(sourceText, node.start ?? 0);

    const directChain = extractMemberChain(node.callee);
    if (directChain) {
      const hasForbidden = checkForbiddenTestChain(directChain, normalized, line, violations);

      if (
        forbidsViMock &&
        directChain.root === 'vi' &&
        directChain.props.length === 1 &&
        FORBIDDEN_VI_METHODS.has(directChain.props[0])
      ) {
        violations.push(
          `${normalized}:${line} forbidden "vi.${directChain.props[0]}()" in ${contractKind} contract test; keep ${contractKind} contracts end-to-end without module mocks`,
        );
      }

      if (
        !hasForbidden &&
        TEST_CASE_ROOTS.has(directChain.root) &&
        directChain.props.every(prop => COUNTED_TEST_MODIFIERS.has(prop))
      ) {
        testCount += 1;
      }
      return;
    }

    let innerTarget = null;
    if (node.callee?.type === 'CallExpression') {
      innerTarget = node.callee.callee;
    } else if (node.callee?.type === 'TaggedTemplateExpression') {
      innerTarget = node.callee.tag;
    }
    if (!innerTarget) return;

    const innerChain = extractMemberChain(innerTarget);
    if (!innerChain) return;

    if (node.callee.type === 'TaggedTemplateExpression') {
      checkForbiddenTestChain(innerChain, normalized, line, violations);
    }

    if (TEST_CASE_ROOTS.has(innerChain.root) && innerChain.props.length > 0) {
      const lastProp = innerChain.props[innerChain.props.length - 1];
      const prefixProps = innerChain.props.slice(0, -1);
      if (
        PARAMETERIZED_MODIFIERS.has(lastProp) &&
        prefixProps.every(prop => COUNTED_TEST_MODIFIERS.has(prop))
      ) {
        testCount += 1;
      }
    }
  });

  return { testCount, violations };
}

function runGit(root, args) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}

function resolveBaseCommit(root, baseRefOverride) {
  const candidates =
    baseRefOverride !== undefined
      ? [baseRefOverride].filter(Boolean)
      : [process.env.PR_BASE_SHA, 'origin/main'].filter(Boolean);

  for (const ref of candidates) {
    try {
      const commit = runGit(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).trim();
      if (!commit) continue;
      try {
        const mergeBase = runGit(root, ['merge-base', commit, 'HEAD']).trim();
        if (mergeBase) return { label: ref, commit: mergeBase };
      } catch {
        // Shallow clone or unrelated history: compare directly against the resolved base commit.
      }
      return { label: ref, commit };
    } catch {
      // Try next candidate.
    }
  }
  return null;
}

function collectCurrentProtectedFiles(root) {
  const testsDir = path.join(root, 'tests');
  if (!fs.existsSync(testsDir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(testsDir, { withFileTypes: true })) {
    if (!entry.isFile() && !entry.isSymbolicLink()) continue;
    const relative = `tests/${entry.name}`;
    if (!isProtectedContractFile(relative)) continue;
    if (entry.isSymbolicLink()) {
      try {
        if (!fs.statSync(path.join(testsDir, entry.name)).isFile()) continue;
      } catch {
        continue;
      }
    }
    results.push(relative);
  }
  return results.sort();
}

function listBaseProtectedFiles(root, baseCommit) {
  try {
    return runGit(root, ['ls-tree', '-r', '--name-only', baseCommit, '--', 'tests/'])
      .split(/\r?\n/)
      .map(line => normalizeContractPath(line.trim()))
      .filter(file => file && isProtectedContractFile(file))
      .sort();
  } catch {
    return [];
  }
}

export function checkContractRatchet(root, options = {}) {
  const allowReduction = options.allowReduction ?? process.env.ALLOW_CONTRACT_REDUCTION === '1';
  const currentFiles = collectCurrentProtectedFiles(root);
  const violations = [];
  const counts = {};

  for (const relative of currentFiles) {
    const text = fs.readFileSync(path.join(root, relative), 'utf8');
    const analysis = analyzeContractTestSource(text, relative);
    counts[relative] = { current: analysis.testCount };
    violations.push(...analysis.violations);
  }

  const base = resolveBaseCommit(root, options.baseRef);
  if (base) {
    const baseFiles = listBaseProtectedFiles(root, base.commit);
    for (const relative of baseFiles) {
      const currentPath = path.join(root, relative);
      if (!fs.existsSync(currentPath)) {
        violations.push(
          `${relative}: protected contract test file was deleted (present at base ${base.label})`,
        );
        continue;
      }
      const baseText = runGit(root, ['show', `${base.commit}:${relative}`]);
      const baseCount = analyzeContractTestSource(baseText, relative).testCount;
      const currentCount = counts[relative]?.current ?? 0;
      counts[relative] = { current: currentCount, base: baseCount };
      if (currentCount < baseCount && !allowReduction) {
        violations.push(
          `${relative}: contract test count decreased from ${baseCount} (at ${base.label}) to ${currentCount}; contract tests are append-only (set ALLOW_CONTRACT_REDUCTION=1 only for intentional maintenance)`,
        );
      }
    }
  }

  return {
    baseRef: base?.label ?? null,
    checkedFiles: currentFiles,
    counts,
    violations,
  };
}

const scriptPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (scriptPath === path.resolve(fileURLToPath(import.meta.url))) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const { violations, checkedFiles, baseRef } = checkContractRatchet(root);
  if (violations.length > 0) {
    console.error('Contract ratchet check failed:\n');
    for (const violation of violations) console.error(`  ${violation}`);
    process.exit(1);
  }
  console.log(
    `check-contract-ratchet: ok (${checkedFiles.length} protected file(s)${baseRef ? `, ratchet vs ${baseRef}` : ', ratchet skipped: no base ref'})`,
  );
}
