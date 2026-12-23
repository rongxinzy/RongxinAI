#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CFG_SECTION_KEYWORDS = new Set([
  'SPECIFICATION',
  'INIT',
  'NEXT',
  'CONSTANT',
  'CONSTANTS',
  'INVARIANT',
  'INVARIANTS',
  'PROPERTY',
  'PROPERTIES',
  'SYMMETRY',
  'CONSTRAINT',
  'CONSTRAINTS',
  'ACTION_CONSTRAINT',
  'ACTION_CONSTRAINTS',
  'VIEW',
  'ALIAS',
  'CHECK_DEADLOCK',
]);

const DEFAULT_CACHE_RELATIVE = path.join('.cache', 'tla2tools', 'tla2tools.jar');

function isTruthyCi(value) {
  return Boolean(value && value !== 'false' && value !== '0');
}

/**
 * Discovers every `.tla` model in `formalDir` and requires a matching `.cfg`.
 */
export function discoverFormalModels(formalDir) {
  if (!existsSync(formalDir)) {
    throw new Error(`Formal models directory not found: ${formalDir}`);
  }
  const entries = readdirSync(formalDir, { withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => entry.name)
    .sort();

  const tlaFiles = entries.filter(name => name.endsWith('.tla'));
  const cfgFiles = new Set(entries.filter(name => name.endsWith('.cfg')));
  const errors = [];
  const models = [];

  if (tlaFiles.length === 0) {
    errors.push(`No .tla models found in ${formalDir}`);
  }

  for (const tlaName of tlaFiles) {
    const name = tlaName.slice(0, -'.tla'.length);
    const cfgName = `${name}.cfg`;
    if (!cfgFiles.has(cfgName)) {
      errors.push(`${tlaName}: missing matching ${cfgName}`);
      continue;
    }
    cfgFiles.delete(cfgName);
    models.push({
      name,
      tlaPath: path.join(formalDir, tlaName),
      cfgPath: path.join(formalDir, cfgName),
    });
  }

  for (const orphanCfg of [...cfgFiles].sort()) {
    errors.push(`${orphanCfg}: orphaned .cfg without matching .tla module`);
  }

  return { models, errors };
}

function stripTlaComments(source) {
  return source
    .replace(/\(\*[\s\S]*?\*\)/g, '')
    .split('\n')
    .map(line => line.replace(/\\\*.*$/, ''))
    .join('\n');
}

function parseCfgDirectives(cfgSource) {
  const directives = {
    specification: null,
    init: null,
    next: null,
    constants: [],
    invariants: [],
    properties: [],
  };

  let section = null;
  for (const rawLine of cfgSource.split('\n')) {
    const line = rawLine.replace(/\\\*.*$/, '').trim();
    if (!line) continue;

    const tokens = line.split(/\s+/);
    const head = tokens[0];
    if (CFG_SECTION_KEYWORDS.has(head)) {
      section = head;
      const rest = tokens.slice(1);
      if (head === 'SPECIFICATION' && rest[0]) directives.specification = rest[0];
      else if (head === 'INIT' && rest[0]) directives.init = rest[0];
      else if (head === 'NEXT' && rest[0]) directives.next = rest[0];
      else if ((head === 'INVARIANT' || head === 'INVARIANTS') && rest[0]) {
        directives.invariants.push(...rest);
      } else if ((head === 'PROPERTY' || head === 'PROPERTIES') && rest[0]) {
        directives.properties.push(...rest);
      } else if ((head === 'CONSTANT' || head === 'CONSTANTS') && rest[0]) {
        const match = rest.join(' ').match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=/);
        if (match) directives.constants.push(match[1]);
      }
      continue;
    }

    if (section === 'INVARIANT' || section === 'INVARIANTS') {
      directives.invariants.push(head);
    } else if (section === 'PROPERTY' || section === 'PROPERTIES') {
      directives.properties.push(head);
    } else if (section === 'CONSTANT' || section === 'CONSTANTS') {
      const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=/);
      if (match) directives.constants.push(match[1]);
    }
  }

  return directives;
}

/**
 * Validates TLA+ module framing and cross-checks `.cfg` references against `.tla` definitions.
 */
export function validateTlaModuleStructure(modelName, tlaSource, cfgSource) {
  const errors = [];
  const stripped = stripTlaComments(tlaSource);

  const headerMatch = stripped.match(/^\s*-{4,}\s+MODULE\s+([A-Za-z_][A-Za-z0-9_]*)\s+-{4,}/m);
  if (!headerMatch) {
    errors.push(`${modelName}.tla: missing valid "---- MODULE ${modelName} ----" header`);
  } else if (headerMatch[1] !== modelName) {
    errors.push(
      `${modelName}.tla: module name "${headerMatch[1]}" does not match filename "${modelName}"`,
    );
  }

  if (!/^\s*={4,}\s*$/m.test(stripped)) {
    errors.push(`${modelName}.tla: missing "====" module terminator`);
  }

  const definedOperators = new Set();
  for (const match of stripped.matchAll(/^\s*([A-Za-z_][A-Za-z0-9_]*)(?:\([^)]*\))?\s*==/gm)) {
    definedOperators.add(match[1]);
  }

  const declaredConstants = new Set();
  for (const match of stripped.matchAll(/^\s*CONSTANTS?\s+([^\n]+)/gm)) {
    for (const token of match[1].split(',')) {
      const name = token.trim().replace(/\(.*\)$/, '');
      if (name) declaredConstants.add(name);
    }
  }

  const cfg = parseCfgDirectives(cfgSource);
  if (cfg.specification) {
    if (!definedOperators.has(cfg.specification)) {
      errors.push(
        `${modelName}.cfg: SPECIFICATION "${cfg.specification}" not defined in ${modelName}.tla`,
      );
    }
  } else if (cfg.init || cfg.next) {
    if (!cfg.init || !definedOperators.has(cfg.init)) {
      errors.push(`${modelName}.cfg: INIT "${cfg.init ?? ''}" not defined in ${modelName}.tla`);
    }
    if (!cfg.next || !definedOperators.has(cfg.next)) {
      errors.push(`${modelName}.cfg: NEXT "${cfg.next ?? ''}" not defined in ${modelName}.tla`);
    }
  } else {
    errors.push(`${modelName}.cfg: must declare SPECIFICATION or INIT/NEXT`);
  }

  for (const constant of cfg.constants) {
    if (!declaredConstants.has(constant)) {
      errors.push(`${modelName}.cfg: CONSTANT "${constant}" not declared in ${modelName}.tla`);
    }
  }

  for (const invariant of cfg.invariants) {
    if (!definedOperators.has(invariant)) {
      errors.push(`${modelName}.cfg: INVARIANT "${invariant}" not defined in ${modelName}.tla`);
    }
  }

  for (const property of cfg.properties) {
    if (!definedOperators.has(property)) {
      errors.push(`${modelName}.cfg: PROPERTY "${property}" not defined in ${modelName}.tla`);
    }
  }

  return errors;
}

/**
 * Parses stdout/stderr from a `tlc2.TLC` run.
 */
export function parseTlcOutput(output) {
  const completedCleanly = /Model checking completed\. No error has been found\./.test(output);
  const errors = [];

  for (const rawLine of output.split('\n')) {
    const line = rawLine.trim();
    if (
      /^Error:/i.test(line) ||
      /Invariant\s+\S+\s+is violated/i.test(line) ||
      /Deadlock reached/i.test(line) ||
      /Temporal properties were violated/i.test(line) ||
      /Semantic errors:/i.test(line) ||
      /Parsing or semantic analysis failed/i.test(line)
    ) {
      errors.push(line);
    }
  }

  const statesMatch = output.match(/(\d+)\s+states generated,\s+(\d+)\s+distinct states found/);
  const statesGenerated = statesMatch ? Number(statesMatch[1]) : null;
  const distinctStates = statesMatch ? Number(statesMatch[2]) : null;

  return {
    ok: completedCleanly && errors.length === 0,
    statesGenerated,
    distinctStates,
    errors:
      !completedCleanly && errors.length === 0
        ? ['TLC did not report "Model checking completed. No error has been found."']
        : errors,
  };
}

export function resolveJavaBinary(env = process.env, fileExists = existsSync) {
  const binaryName = process.platform === 'win32' ? 'java.exe' : 'java';
  const javaHome = env.JAVA_HOME?.trim();
  if (javaHome) {
    const candidate = path.join(javaHome, 'bin', binaryName);
    if (fileExists(candidate)) return candidate;
  }
  return binaryName;
}

/**
 * Resolves Java + tla2tools.jar availability with fail-closed CI semantics.
 */
export function resolveFormalRuntime({
  env = process.env,
  homeDir = homedir(),
  allowMissingRuntime = false,
  checkJava,
  fileExists = existsSync,
} = {}) {
  const inCi = isTruthyCi(env.CI);
  const jarPath = env.TLA2TOOLS_JAR?.trim() || path.join(homeDir, DEFAULT_CACHE_RELATIVE);
  const javaBin = resolveJavaBinary(env, fileExists);
  const hasJava = checkJava ? checkJava(javaBin) : defaultCheckJava(javaBin);
  const hasJar = fileExists(jarPath);

  if (hasJava && hasJar) {
    return { status: 'ready', jarPath, javaBin };
  }

  const missing = [];
  if (!hasJava) missing.push('java runtime (`java -version` failed)');
  if (!hasJar) missing.push(`tla2tools.jar (checked ${jarPath})`);
  const reason = `Missing TLC runtime: ${missing.join(' and ')}`;

  if (!inCi && allowMissingRuntime) {
    return { status: 'skip', jarPath, javaBin, reason };
  }
  return { status: 'fail', jarPath, javaBin, reason };
}

function defaultCheckJava(javaBin) {
  const result = spawnSync(javaBin, ['-version'], { encoding: 'utf8' });
  return !result.error && result.status === 0;
}

function runTlcForModel(javaBin, jarPath, model) {
  const metaDir = mkdtempSync(path.join(tmpdir(), `tlc-${model.name}-`));
  try {
    const result = spawnSync(
      javaBin,
      [
        '-XX:+UseParallelGC',
        '-cp',
        jarPath,
        'tlc2.TLC',
        '-cleanup',
        '-workers',
        'auto',
        '-metadir',
        metaDir,
        '-config',
        model.cfgPath,
        model.tlaPath,
      ],
      { encoding: 'utf8', cwd: path.dirname(model.tlaPath) },
    );
    const combinedOutput = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    const parsed = parseTlcOutput(combinedOutput);
    const ok = !result.error && result.status === 0 && parsed.ok;
    return {
      ok,
      exitCode: result.status,
      spawnError: result.error?.message ?? null,
      output: combinedOutput,
      ...parsed,
    };
  } finally {
    rmSync(metaDir, { recursive: true, force: true });
  }
}

function main() {
  const args = new Set(process.argv.slice(2));
  const allowMissingRuntime = args.has('--allow-missing-runtime');
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const formalDir = path.join(root, 'tests', 'formal');

  const { models, errors: discoveryErrors } = discoverFormalModels(formalDir);
  const structureErrors = [...discoveryErrors];

  for (const model of models) {
    const tlaSource = readFileSync(model.tlaPath, 'utf8');
    const cfgSource = readFileSync(model.cfgPath, 'utf8');
    structureErrors.push(...validateTlaModuleStructure(model.name, tlaSource, cfgSource));
  }

  if (structureErrors.length > 0) {
    console.error('Formal model structure check failed:');
    for (const error of structureErrors) {
      console.error(`  ${error}`);
    }
    process.exit(1);
  }

  const runtime = resolveFormalRuntime({ allowMissingRuntime });
  if (runtime.status === 'skip') {
    console.log(
      `Formal model structure validated (${models.length} model(s): ${models.map(m => m.name).join(', ')}). Skipping TLC execution (--allow-missing-runtime): ${runtime.reason}.`,
    );
    return;
  }

  if (runtime.status === 'fail') {
    console.error(
      `Formal model check failed: ${runtime.reason}. Install Java and set TLA2TOOLS_JAR (or place tla2tools.jar at ~/.cache/tla2tools/tla2tools.jar).`,
    );
    process.exit(1);
  }

  let failed = false;
  for (const model of models) {
    const result = runTlcForModel(runtime.javaBin, runtime.jarPath, model);
    if (result.ok) {
      const stats =
        result.distinctStates !== null
          ? ` (${result.distinctStates} distinct / ${result.statesGenerated} generated states)`
          : '';
      console.log(`TLC PASS: ${model.name}${stats}`);
    } else {
      failed = true;
      console.error(`TLC FAIL: ${model.name} (exit=${result.exitCode ?? 'error'})`);
      if (result.spawnError) console.error(`  ${result.spawnError}`);
      for (const error of result.errors) console.error(`  ${error}`);
      console.error(result.output.trim());
    }
  }

  if (failed) {
    process.exit(1);
  }
  console.log(`Formal model check passed (${models.length} TLA+ model(s) verified with TLC).`);
}

const scriptPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (scriptPath === fileURLToPath(import.meta.url)) {
  main();
}
