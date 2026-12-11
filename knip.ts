import type { KnipConfig } from 'knip';

/** Tailwind and shadcn are imported from CSS, which Knip does not parse by default. */
function compileCss(source: string): string {
  const specifiers = new Set<string>();
  for (const match of source.matchAll(/@(?:import|plugin)\s+['"]([^'"]+)['"]/g)) {
    specifiers.add(match[1]);
  }
  return [...specifiers].map(specifier => `import '${specifier}';`).join('\n');
}

const config: KnipConfig = {
  compilers: {
    css: compileCss,
  },
  workspaces: {
    '.': {
      entry: [
        // vite-plugin-electron bundle entries. Knip's Vite plugin reads HTML and
        // rolldown inputs, not the electron() entry list in vite.config.ts.
        // Run from .husky/pre-commit.
        'scripts/check-new-file-tokens.mjs',
        'scripts/generate-cute-skill-icons.mjs',
        // Manual live-model verification; requires explicit endpoint and credential env vars.
        'scripts/verify-glm53-live-endpoint.ts',
        // Documented offline original-art renderer; its helpers stay graph-checked.
        'scripts/desktop-pet/render-originals.mjs',
        'src/main/main.ts',
        'src/main/preload.ts',
        'src/main/desktopPetPreload.ts',
        'src/main/desktopPetWindowsEntry.ts',
        'src/main/companionWindowPreload.ts',
        'src/main/llamacppModelDaemonEntry.ts',
        'src/main/workbenchTask/artifactWorker.ts',
        'src/main/magpie/catalogWorker.ts',
        'src/main/libs/hashWorker.ts',
        'src/main/libs/sqliteBackup/sqliteVerifyWorker.ts',
        'src/main/documentReader/documentWorker.ts',
        'src/main/libs/skillSecurity/skillSecurityScanWorker.ts',
        'src/main/pythonRuntime/runner.ts',
        // Spawned by path.join(__dirname, '...js'), not a static import.
        'src/main/extensions/aisphere/requestWorker.ts',
        'scripts/patch-windows-electron-icon.mjs',
        'scripts/write-windows-dev-shortcut.cjs',
        'scripts/prepare-visual-blind-review.mjs',
        'scripts/ci/validate-docx-smoke.mjs',
        // Invoked by the shared composite Windows acceptance action.
        'scripts/ci/verify-packaged-app-version.mjs',
        'scripts/ci/measure-llamacpp-bundled.cjs',
        // Invoked from release.yml and publish workflows, not static imports.
        'scripts/release/print-release-candidate-layout.mjs',
        'scripts/release/print-required-release-targets.mjs',
        'scripts/release/stage-downloaded-release-candidates.sh',
        'scripts/release/fetch-generation-build-metadata.sh',
        'scripts/release/publish-platform-beta-release.sh',
        'scripts/release/merge-update-manifest-collection.mjs',
        'scripts/release/verify-release-candidate.mjs',
        'scripts/ci/with-download-retries.sh',
        'tests/setup/rebuild-sqlite-for-node.cjs',
        // Bundled by `bun build` in the bench:stream script; Knip does not parse that form.
        'scripts/bench/streamBench.ts',
        // Invoked from tests/e2e/packaged-linux/run-with-headless-deps.sh.
        'tests/e2e/packaged-linux/run-packaged-smoke.mjs',
        // Manual preview harness.
        'scripts/preview/verify-1280x800-layout.mjs',
        // Renderer workers constructed with `new Worker(new URL(..., import.meta.url))`.
        'src/renderer/components/artifacts/renderers/csvPreview.worker.ts',
        'src/renderer/components/artifacts/renderers/dxfPreview.worker.ts',
        // macOS signing/notarization helpers.
        'scripts/notarize.js',
        'scripts/sign-magpie-macos.cjs',
      ],
      project: [
        'src/**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx,css}',
        'scripts/**/*.{js,mjs,cjs,jsx,ts,tsx}',
        'tests/**/*.{js,mjs,cjs,jsx,ts,tsx}',
      ],
    },
    enterprise: {
      // Separate tsconfig: `@/*` maps to enterprise/src/ui, not the renderer.
      // Vite's `--config` is chained after `&&` in build:enterprise, so the
      // script parser does not load this UI bundle on its own.
      entry: ['src/extension.ts', 'src/ui/main.tsx', 'vite.ui.config.ts'],
      project: ['src/**/*.{ts,tsx,d.ts,css}', 'scripts/**/*.{js,mjs,cjs,d.ts}'],
    },
  },
  vitest: {
    entry: [
      'src/**/*.{test,spec}.{ts,tsx}',
      'tests/**/*.{test,spec}.{ts,tsx,mjs}',
      'scripts/**/*.{test,spec}.{ts,tsx,mjs,cjs}',
      'src/**/__mocks__/**/*.{ts,tsx}',
      'tests/**/__mocks__/**/*.{ts,tsx}',
      'enterprise/**/*.{test,spec}.{ts,tsx,mjs}',
    ],
  },
  ignoreBinaries: [
    // Operating-system commands, not npm packages.
    'openssl',
    // Host-installed encoder used only by the offline companion media author.
    'ffmpeg',
    // Packaged Linux e2e seeds and reads SQLite through the sqlite3 CLI.
    'sqlite3',
    'taskkill.exe',
    // Binary shipped by electron-builder's @electron/rebuild.
    'electron-rebuild',
  ],
  ignoreDependencies: [
    // Production packages installed for the packaged app, not static imports.
    // scripts/electron-runtime-dependencies.mjs is the allowlist.
    'npm',
    // Spawned from scripts/electron-dev.mjs as a CLI string.
    'wait-on',
    // esbuild stdin in scripts/build-skill-tech-news.js: require("rss-parser").
    'rss-parser',
    // Loaded through `new Function('specifier', 'return import(specifier)')`.
    '@nodesecure/js-x-ray',
    // Direct imports of packages that electron-builder and Pi already install.
    '@electron/asar',
    '@electron/notarize',
    '@electron/osx-sign',
    'dotenv',
    'typebox',
    '@earendil-works/pi-agent-core',
    // Kept in lockfile until next dependency refresh so CI reuses the cached bun.lock bundle.
    'thinking-orbs',
  ],
  // llama.cpp sources stay untouched. Suppress findings instead of editing them.
  // Root-level only: workspace ignoreIssues are not applied to ".".
  ignoreIssues: {
    'src/main/llamacppModelDaemonEntry.ts': ['exports', 'types', 'files'],
    'src/main/libs/llamacpp*.ts': ['exports', 'types', 'files'],
    'src/main/libs/llamacppManager/**/*.ts': ['exports', 'types', 'files'],
    'src/main/libs/llamacppBackendManager/**/*.ts': ['exports', 'types', 'files'],
    'src/main/ipcHandlers/llamacpp.ts': ['exports', 'types', 'files'],
    'src/main/ipcHandlers/llamacpp/**/*.ts': ['exports', 'types', 'files'],
    'src/shared/llamacpp/**': ['exports', 'types', 'files'],
    'src/renderer/utils/llamacppAgentEligibility.ts': ['exports', 'types', 'files'],
    'scripts/**/*llamacpp*': ['exports', 'types', 'files'],
    'scripts/packaging/**': ['exports'],
    'scripts/release/**': ['exports'],
    'scripts/stage-linux-cuda-runtime-libs.cjs': ['exports'],
    'src/main/libs/ggufMetadata.ts': ['exports'],
    'src/main/libs/inferenceEditionPolicy.ts': ['exports'],
  },
  // @knipignore marks a dynamic import() type query Knip cannot see.
  tags: ['-knipignore'],
  ignoreUnresolved: [],
  // Intentional aliases (parseX = createX, marketplace counts sharing one value).
  exclude: ['duplicates'],
};

export default config;
