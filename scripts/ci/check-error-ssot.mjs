#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSync } from 'oxc-parser';

const SSOT_I18N_RELATIVE = 'src/common/coworkErrorI18n.ts';
const I18N_SCAN_DIRS = ['src/main/i18n', 'src/renderer/services/i18n'];
const TS_OR_TSX_PATTERN = /\.(ts|tsx)$/;
const TS_ONLY_PATTERN = /\.ts$/;
const TEST_FILE_PATTERN = /\.(test|spec)\.(ts|tsx)$/;
const SKIP_DIRS = new Set(['node_modules', '.git', '__tests__']);

function toPosixPath(filePath) {
  return filePath.replace(/\\/g, '/');
}

function lineOfOffset(text, offset) {
  return text.slice(0, offset).split('\n').length;
}

function getStaticPropertyKeyName(prop) {
  if (!prop?.key) return '';
  if (!prop.computed && prop.key.type === 'Identifier') return prop.key.name;
  if (
    (prop.key.type === 'Literal' || prop.key.type === 'StringLiteral') &&
    typeof prop.key.value === 'string'
  ) {
    return prop.key.value;
  }
  return '';
}

function unwrapObjectExpression(node) {
  let current = node;
  while (
    current &&
    (current.type === 'TSAsExpression' ||
      current.type === 'TSSatisfiesExpression' ||
      current.type === 'ParenthesizedExpression')
  ) {
    current = current.expression;
  }
  return current?.type === 'ObjectExpression' ? current : null;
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

export function extractSsotErrorI18nKeys(sourceText, filename = SSOT_I18N_RELATIVE) {
  const { program } = parseSync(filename, sourceText, { sourceType: 'module' });
  const keys = new Set();

  for (const stmt of program.body ?? []) {
    const declaration = stmt.type === 'ExportNamedDeclaration' ? stmt.declaration : stmt;
    if (declaration?.type !== 'VariableDeclaration') continue;
    for (const declarator of declaration.declarations ?? []) {
      if (declarator.id?.type !== 'Identifier' || declarator.id.name !== 'zhCoworkErrorI18n') {
        continue;
      }
      const obj = unwrapObjectExpression(declarator.init);
      if (!obj) continue;
      for (const prop of obj.properties ?? []) {
        if (prop.type !== 'Property' && prop.type !== 'ObjectProperty') continue;
        const name = getStaticPropertyKeyName(prop);
        if (name) keys.add(name);
      }
    }
  }

  return keys;
}

function isCoworkErrorKindMember(node) {
  return (
    node?.type === 'MemberExpression' &&
    node.object?.type === 'Identifier' &&
    node.object.name === 'CoworkErrorKind'
  );
}

export function findCoworkErrorKindDefaultSwitches(sourceText, filename) {
  if (!sourceText.includes('CoworkErrorKind') || !sourceText.includes('switch')) return [];
  const normalized = toPosixPath(filename);
  const { program } = parseSync(normalized, sourceText, { sourceType: 'module' });
  const violations = [];

  walkAst(program, node => {
    if (node.type !== 'SwitchStatement') return;
    const cases = node.cases ?? [];
    const hasCoworkErrorKindCase = cases.some(c => isCoworkErrorKindMember(c.test));
    const hasDefaultCase = cases.some(c => c.test === null);
    if (!hasCoworkErrorKindCase || !hasDefaultCase) return;
    const line = lineOfOffset(sourceText, node.start ?? 0);
    violations.push(
      `${normalized}:${line} non-exhaustive switch on CoworkErrorKind with default:; use COWORK_ERROR_SPECS or an exhaustive Record<CoworkErrorKind, ...> instead`,
    );
  });

  return violations;
}

export function findDuplicateSsotErrorI18nKeys(sourceText, filename, ssotKeys) {
  const normalized = toPosixPath(filename);
  const { program } = parseSync(normalized, sourceText, { sourceType: 'module' });
  const violations = [];

  walkAst(program, node => {
    if (node.type !== 'ObjectExpression') return;
    for (const prop of node.properties ?? []) {
      if (prop.type !== 'Property' && prop.type !== 'ObjectProperty') continue;
      const key = getStaticPropertyKeyName(prop);
      if (!key || !ssotKeys.has(key)) continue;
      const line = lineOfOffset(sourceText, prop.start ?? 0);
      violations.push(
        `${normalized}:${line} duplicate coworkError SSOT key "${key}"; update ${SSOT_I18N_RELATIVE} instead`,
      );
    }
  });

  return violations;
}

function collectFiles(root, dirRelative, extensionPattern) {
  const startDir = path.join(root, dirRelative);
  if (!fs.existsSync(startDir)) return [];
  const results = [];
  const stack = [startDir];

  while (stack.length > 0) {
    const currentDir = stack.pop();
    for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) stack.push(path.join(currentDir, entry.name));
        continue;
      }
      if (!entry.isFile()) continue;
      if (!extensionPattern.test(entry.name) || TEST_FILE_PATTERN.test(entry.name)) continue;
      results.push(toPosixPath(path.relative(root, path.join(currentDir, entry.name))));
    }
  }

  return results.sort();
}

export function checkErrorSsot(root) {
  const ssotPath = path.join(root, SSOT_I18N_RELATIVE);
  if (!fs.existsSync(ssotPath)) {
    return {
      violations: [`${SSOT_I18N_RELATIVE}: SSOT file not found`],
      ssotKeyCount: 0,
    };
  }

  const ssotText = fs.readFileSync(ssotPath, 'utf8');
  const ssotKeys = extractSsotErrorI18nKeys(ssotText, SSOT_I18N_RELATIVE);
  if (ssotKeys.size === 0) {
    return {
      violations: [`${SSOT_I18N_RELATIVE}: failed to extract zhCoworkErrorI18n keys`],
      ssotKeyCount: 0,
    };
  }

  const violations = [];

  for (const relative of collectFiles(root, 'src', TS_OR_TSX_PATTERN)) {
    const text = fs.readFileSync(path.join(root, relative), 'utf8');
    violations.push(...findCoworkErrorKindDefaultSwitches(text, relative));
  }

  for (const dirRelative of I18N_SCAN_DIRS) {
    for (const relative of collectFiles(root, dirRelative, TS_ONLY_PATTERN)) {
      const text = fs.readFileSync(path.join(root, relative), 'utf8');
      violations.push(...findDuplicateSsotErrorI18nKeys(text, relative, ssotKeys));
    }
  }

  return { violations, ssotKeyCount: ssotKeys.size };
}

const scriptPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (scriptPath === path.resolve(fileURLToPath(import.meta.url))) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const { violations } = checkErrorSsot(root);
  if (violations.length > 0) {
    console.error('Error SSOT check failed:\n');
    for (const violation of violations) console.error(`  ${violation}`);
    process.exit(1);
  }
  console.log('check-error-ssot: ok');
}
