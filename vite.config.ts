import babel from '@rolldown/plugin-babel';
import react, { reactCompilerPreset } from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import electron from 'vite-plugin-electron';
import { extractExternalDeps } from 'vite-plugin-electron/plugin';
import renderer from 'vite-plugin-electron-renderer';

import { ELECTRON_MAIN_EXTERNALS } from './scripts/electron-runtime-dependencies.mjs';
import { documentWasmAssets } from './scripts/document-wasm-assets.mjs';

// https://vitejs.dev/config/
const projectRoot = path.dirname(fileURLToPath(import.meta.url));
const devPort = Number(process.env.VITE_DEV_PORT ?? 5175);
const defaultLocale = process.env.ZHIYUAN_DEFAULT_LOCALE?.trim() || '';
const katexVersion = process.env.npm_package_dependencies_katex?.replace(/^[~^]/, '') || '0.16.0';
const packageJson = JSON.parse(
  fs.readFileSync(path.resolve(projectRoot, 'package.json'), 'utf8'),
) as Record<string, unknown>;
const electronDevelopmentExternalRoots = new Set(extractExternalDeps(packageJson, true));
const electronReadyPath = path.resolve(projectRoot, 'dist-electron/.electron-ready');
const rendererWatchDirectories = new Set(['public', 'src']);
const rendererWatchFiles = new Set([
  'index.html',
  'office-preview.html',
  'package.json',
  'vite.config.ts',
]);

function ignoreOutsideRendererSources(filePath: string): boolean {
  const relative = path.relative(projectRoot, filePath).replaceAll('\\', '/');
  if (!relative || relative.startsWith('../')) return false;
  if (rendererWatchFiles.has(relative)) return false;
  return !rendererWatchDirectories.has(relative.split('/')[0]);
}

function packageRoot(specifier: string): string {
  return specifier.startsWith('@')
    ? specifier.split('/').slice(0, 2).join('/')
    : specifier.split('/')[0];
}

function isElectronDevelopmentExternal(id: string): boolean {
  if (electronDevelopmentExternalRoots.has(packageRoot(id))) {
    return true;
  }

  if (id.startsWith('\0') || id.startsWith('.') || path.isAbsolute(id)) {
    return false;
  }

  return !id.startsWith('@shared/') && !id.startsWith('@/');
}

const DEDUPED_RENDERER_PACKAGES = [
  'shiki',
  '@shikijs/core',
  '@shikijs/engine-javascript',
  '@shikijs/engine-oniguruma',
  '@shikijs/langs',
  '@shikijs/themes',
  '@shikijs/types',
  '@shikijs/vscode-textmate',
  'mermaid',
];

function highlighterModuleKey(id: string): string | null {
  const clean = id.split('\0').pop()?.split('?')[0] ?? id;
  const match = clean.match(/node_modules\/((?:@shikijs\/[^/]+|shiki|mermaid))\/(.+)$/);
  if (!match) return null;
  return `${match[1]}/${match[2]}`;
}

// @streamdown/code and @streamdown/mermaid nest their own shiki/mermaid majors.
// Forcing one resolution keeps language grammars and diagram chunks from being
// emitted twice.
const rejectDuplicateHighlighterModules = () => ({
  name: 'reject-duplicate-highlighter-modules',
  generateBundle(
    _options: unknown,
    bundle: Record<string, { type: string; modules?: Record<string, unknown> }>,
  ) {
    const owners = new Map<string, string>();
    for (const [fileName, output] of Object.entries(bundle)) {
      if (output.type !== 'chunk' || !output.modules) continue;
      for (const id of Object.keys(output.modules)) {
        const key = highlighterModuleKey(id);
        if (!key) continue;
        const previous = owners.get(key);
        if (previous && previous !== fileName) {
          throw new Error(`Renderer bundle emitted ${key} in both ${previous} and ${fileName}`);
        }
        owners.set(key, fileName);
      }
    }
  },
});

const copyPhotonWasmPlugin = () => ({
  name: 'copy-photon-wasm',
  closeBundle() {
    const sourceCandidates = [
      path.resolve(
        projectRoot,
        'node_modules/@earendil-works/pi-coding-agent/node_modules/@silvia-odwyer/photon-node/photon_rs_bg.wasm',
      ),
      path.resolve(projectRoot, 'node_modules/@silvia-odwyer/photon-node/photon_rs_bg.wasm'),
    ];
    const source = sourceCandidates.find(candidate => fs.existsSync(candidate));
    if (!source) {
      console.warn(
        '[Vite] Photon WASM asset was not found; Electron main process may fail to start.',
      );
      return;
    }
    const targetDir = path.resolve(projectRoot, 'dist-electron');
    fs.mkdirSync(targetDir, { recursive: true });
    const target = path.join(targetDir, 'photon_rs_bg.wasm');
    if (fs.existsSync(target)) {
      const sourceBytes = fs.readFileSync(source);
      const targetBytes = fs.readFileSync(target);
      if (sourceBytes.equals(targetBytes)) return;
    }
    fs.copyFileSync(source, target);
  },
});

const ALLOWED_SHIKI_THEMES = new Set([
  'github-light',
  'github-dark',
  'pierre-light',
  'pierre-dark',
]);
const UNUSED_SHIKI_THEME_VIRTUAL_ID = '\0unused-shiki-theme';

// Only github-light/dark and pierre-light/dark (plus the CSS-variables theme) are ever
// loaded at runtime; stub the other 60+ bundled themes so Vite does not emit ~220 dead chunks.
const pruneUnusedShikiThemesPlugin = () => ({
  name: 'prune-unused-shiki-themes',
  enforce: 'pre' as const,
  resolveId(source: string) {
    const match = source.match(/^(?:@shikijs\/themes|@pierre\/highlights\/themes)\/([^/?#]+)$/);
    if (match && !ALLOWED_SHIKI_THEMES.has(match[1])) {
      return UNUSED_SHIKI_THEME_VIRTUAL_ID;
    }
    return null;
  },
  load(id: string) {
    if (id === UNUSED_SHIKI_THEME_VIRTUAL_ID) return 'export default {};';
    return null;
  },
});

const stripLegacyKatexFontsPlugin = () => ({
  name: 'strip-legacy-katex-fonts',
  enforce: 'pre' as const,
  transform(code: string, id: string) {
    if (!id.replaceAll('\\', '/').endsWith('katex/dist/katex.min.css')) return null;
    // Electron 44 (Chromium 136+) always loads WOFF2; drop fallback WOFF/TTF refs so Vite never emits them.
    return {
      code: code.replace(/,url\(fonts\/KaTeX_[^)]+\.(?:woff|ttf)\)\s*format\([^)]+\)/g, ''),
      map: null,
    };
  },
});

export default defineConfig(async ({ command }) => {
  const electronSourceMap = command === 'serve' || process.env.VITE_ELECTRON_SOURCEMAP === '1';
  const electronMinify = command === 'build';
  const distElectronDir = path.resolve(projectRoot, 'dist-electron');
  if (command === 'build' && !process.env.VITE_SKIP_ELECTRON && fs.existsSync(distElectronDir)) {
    // Wipe stale compile:electron tsc output (main/, shared/) and old maps before bundling.
    fs.rmSync(distElectronDir, { recursive: true, force: true });
  } else if (!electronSourceMap && fs.existsSync(distElectronDir)) {
    for (const file of fs.readdirSync(distElectronDir)) {
      if (file.endsWith('.map')) {
        fs.rmSync(path.join(distElectronDir, file), { force: true });
      }
    }
  }

  return {
    cacheDir: process.env.VITE_CACHE_DIR || 'node_modules/.vite',
    define: {
      // KaTeX ESM bundle references this compile-time constant.
      __VERSION__: JSON.stringify(katexVersion),
      __ZHIYUAN_DEFAULT_LOCALE__: JSON.stringify(defaultLocale),
    },
    plugins: [
      pruneUnusedShikiThemesPlugin(),
      stripLegacyKatexFontsPlugin(),
      (await import('@tailwindcss/vite')).default(),
      react(),
      rejectDuplicateHighlighterModules(),
      babel({
        presets: [reactCompilerPreset({ compilationMode: 'annotation' })],
      }),
      // CI build-renderer job 跳过 electron 构建（由 build-main job 单独负责）
      // 避免 renderer + main/preload 在同一进程内叠加 heap 导致 OOM
      ...(process.env.VITE_SKIP_ELECTRON
        ? []
        : [
            electron([
              {
                // Build preload once before starting the main-process watcher.
                // Concurrent Rolldown watchers writing the same output directory
                // can stall the main bundle on Vite 8.
                entry: 'src/main/preload.ts',
                vite: {
                  worker: {
                    // Share ES chunks (e.g. Shiki grammars) with the renderer instead of emitting a 10+ MB IIFE monolith.
                    format: 'es',
                  },
                  build: {
                    watch: null,
                    sourcemap: electronSourceMap,
                    outDir: 'dist-electron',
                    minify: electronMinify,
                  },
                },
                onstart() {},
              },
              {
                entry: 'src/main/desktopPetPreload.ts',
                vite: {
                  worker: {
                    // Share ES chunks (e.g. Shiki grammars) with the renderer instead of emitting a 10+ MB IIFE monolith.
                    format: 'es',
                  },
                  build: {
                    watch: null,
                    sourcemap: electronSourceMap,
                    outDir: 'dist-electron',
                    minify: electronMinify,
                  },
                },
                onstart() {},
              },
              {
                entry: 'src/main/companionWindowPreload.ts',
                vite: {
                  worker: {
                    // Share ES chunks (e.g. Shiki grammars) with the renderer instead of emitting a 10+ MB IIFE monolith.
                    format: 'es',
                  },
                  build: {
                    watch: null,
                    sourcemap: electronSourceMap,
                    outDir: 'dist-electron',
                    minify: electronMinify,
                  },
                },
                onstart() {},
              },
              {
                // Native Win32 window hooks must stay off Electron's browser process.
                entry: 'src/main/desktopPetWindowsEntry.ts',
                vite: {
                  worker: {
                    // Share ES chunks (e.g. Shiki grammars) with the renderer instead of emitting a 10+ MB IIFE monolith.
                    format: 'es',
                  },
                  build: {
                    watch: command === 'serve' ? {} : null,
                    sourcemap: electronSourceMap,
                    outDir: 'dist-electron',
                    minify: electronMinify,
                    rolldownOptions: {
                      external:
                        command === 'serve'
                          ? isElectronDevelopmentExternal
                          : id => ELECTRON_MAIN_EXTERNALS.includes(id),
                    },
                  },
                },
                onstart() {},
              },
              {
                // The local inference daemon is launched as an independent Node process.
                entry: 'src/main/llamacppModelDaemonEntry.ts',
                vite: {
                  worker: {
                    // Share ES chunks (e.g. Shiki grammars) with the renderer instead of emitting a 10+ MB IIFE monolith.
                    format: 'es',
                  },
                  build: {
                    watch: null,
                    sourcemap: electronSourceMap,
                    outDir: 'dist-electron',
                    minify: electronMinify,
                    rolldownOptions: {
                      external:
                        command === 'serve'
                          ? isElectronDevelopmentExternal
                          : id => ELECTRON_MAIN_EXTERNALS.includes(id),
                    },
                  },
                },
                onstart() {},
              },
              {
                // Pure artifact parsing and hashing run outside the main process.
                entry: 'src/main/workbenchTask/artifactWorker.ts',
                vite: {
                  worker: {
                    // Share ES chunks (e.g. Shiki grammars) with the renderer instead of emitting a 10+ MB IIFE monolith.
                    format: 'es',
                  },
                  build: {
                    watch: command === 'serve' ? {} : null,
                    sourcemap: electronSourceMap,
                    outDir: 'dist-electron',
                    minify: electronMinify,
                  },
                },
                onstart() {},
              },
              {
                // Parse model catalogs without blocking Electron's main process.
                entry: 'src/main/magpie/catalogWorker.ts',
                vite: {
                  worker: {
                    // Share ES chunks (e.g. Shiki grammars) with the renderer instead of emitting a 10+ MB IIFE monolith.
                    format: 'es',
                  },
                  build: {
                    watch: command === 'serve' ? {} : null,
                    sourcemap: electronSourceMap,
                    outDir: 'dist-electron',
                    minify: electronMinify,
                  },
                },
                onstart() {},
              },
              {
                // Stream file digests without blocking the main process.
                entry: 'src/main/libs/hashWorker.ts',
                vite: {
                  worker: {
                    // Share ES chunks (e.g. Shiki grammars) with the renderer instead of emitting a 10+ MB IIFE monolith.
                    format: 'es',
                  },
                  build: {
                    watch: command === 'serve' ? {} : null,
                    sourcemap: electronSourceMap,
                    outDir: 'dist-electron',
                    minify: electronMinify,
                  },
                },
                onstart() {},
              },
              {
                entry: 'src/main/libs/agentEngine/piSessionRollbackWorker.ts',
                vite: {
                  build: {
                    watch: command === 'serve' ? {} : null,
                    sourcemap: electronSourceMap,
                    outDir: 'dist-electron',
                    minify: electronMinify,
                  },
                },
                onstart() {},
              },
              {
                // Run SQLite quick_check/integrity_check off the main thread.
                entry: 'src/main/libs/sqliteBackup/sqliteVerifyWorker.ts',
                vite: {
                  worker: {
                    // Share ES chunks (e.g. Shiki grammars) with the renderer instead of emitting a 10+ MB IIFE monolith.
                    format: 'es',
                  },
                  build: {
                    watch: command === 'serve' ? {} : null,
                    sourcemap: electronSourceMap,
                    outDir: 'dist-electron',
                    minify: electronMinify,
                    rolldownOptions: {
                      external:
                        command === 'serve'
                          ? isElectronDevelopmentExternal
                          : id => ELECTRON_MAIN_EXTERNALS.includes(id),
                    },
                  },
                },
                onstart() {},
              },
              {
                // Scan skill directories off the main thread.
                entry: 'src/main/libs/skillSecurity/skillSecurityScanWorker.ts',
                vite: {
                  worker: {
                    // Share ES chunks (e.g. Shiki grammars) with the renderer instead of emitting a 10+ MB IIFE monolith.
                    format: 'es',
                  },
                  build: {
                    watch: command === 'serve' ? {} : null,
                    sourcemap: electronSourceMap,
                    outDir: 'dist-electron',
                    minify: electronMinify,
                  },
                },
                onstart() {},
              },
              {
                // Prepare large AISphere request bodies off the main thread.
                entry: 'src/main/extensions/aisphere/requestWorker.ts',
                vite: {
                  worker: {
                    // Share ES chunks (e.g. Shiki grammars) with the renderer instead of emitting a 10+ MB IIFE monolith.
                    format: 'es',
                  },
                  build: {
                    watch: command === 'serve' ? {} : null,
                    sourcemap: electronSourceMap,
                    outDir: 'dist-electron',
                    minify: electronMinify,
                  },
                },
                onstart() {},
              },
              {
                entry: 'src/main/documentReader/documentWorker.ts',
                vite: {
                  plugins: [documentWasmAssets(projectRoot)],
                  worker: {
                    // Share ES chunks (e.g. Shiki grammars) with the renderer instead of emitting a 10+ MB IIFE monolith.
                    format: 'es',
                  },
                  build: {
                    watch: command === 'serve' ? {} : null,
                    sourcemap: electronSourceMap,
                    outDir: 'dist-electron',
                    minify: electronMinify,
                  },
                },
                onstart() {},
              },
              {
                // Managed Python runtime runner is forked as a standalone Node child process.
                entry: 'src/main/pythonRuntime/runner.ts',
                vite: {
                  worker: {
                    // Share ES chunks (e.g. Shiki grammars) with the renderer instead of emitting a 10+ MB IIFE monolith.
                    format: 'es',
                  },
                  build: {
                    watch: command === 'serve' ? {} : null,
                    sourcemap: electronSourceMap,
                    outDir: 'dist-electron',
                    minify: electronMinify,
                    rolldownOptions: {
                      output: {
                        entryFileNames: 'python-runtime-runner.js',
                      },
                    },
                  },
                },
                onstart() {},
              },
              {
                // 主进程入口文件
                entry: 'src/main/main.ts',
                vite: {
                  define: {
                    // Node 24 has native buffer.isUtf8 and ws does not need optional native addons.
                    'process.env.WS_NO_BUFFER_UTIL': '"1"',
                    'process.env.WS_NO_UTF_8_VALIDATE': '"1"',
                  },
                  plugins: [copyPhotonWasmPlugin()],
                  worker: {
                    // Share ES chunks (e.g. Shiki grammars) with the renderer instead of emitting a 10+ MB IIFE monolith.
                    format: 'es',
                  },
                  build: {
                    sourcemap: electronSourceMap,
                    outDir: 'dist-electron',
                    minify: electronMinify,
                    rolldownOptions: {
                      external: id => ELECTRON_MAIN_EXTERNALS.includes(id),
                      output: {
                        // Keep CJS format (default), but load via ESM loader.mjs
                        codeSplitting: false,
                      },
                    },
                  },
                },
                onstart() {
                  // Signal that the main process bundle is ready for electron to load
                  fs.writeFileSync(electronReadyPath, '');

                  // Copy photon-node WASM artifact into dist-electron so pi-coding-agent can load it
                  const wasmSource = path.resolve(
                    projectRoot,
                    'node_modules/@earendil-works/pi-coding-agent/node_modules/@silvia-odwyer/photon-node/photon_rs_bg.wasm',
                  );
                  const wasmDest = path.resolve(projectRoot, 'dist-electron/photon_rs_bg.wasm');
                  if (fs.existsSync(wasmSource) && !fs.existsSync(wasmDest)) {
                    fs.copyFileSync(wasmSource, wasmDest);
                  }
                },
              },
            ]),
          ]),
      ...(process.env.VITE_SKIP_ELECTRON ? [] : [renderer()]),
    ],
    base: process.env.NODE_ENV === 'development' ? '/' : './',
    resolve: {
      alias: {
        '@shared': path.resolve(projectRoot, './src/shared'),
        '@': path.resolve(projectRoot, './src/renderer'),
      },
      dedupe: DEDUPED_RENDERER_PACKAGES,
    },
    worker: {
      // Share ES chunks (e.g. Shiki grammars) with the renderer instead of emitting a 10+ MB IIFE monolith.
      format: 'es',
      plugins: () => [pruneUnusedShikiThemesPlugin()],
    },
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      // Production packages ship minified JS without sourcemaps to keep the
      // initial bundle small. Set VITE_RENDERER_SOURCEMAP=1 to emit maps for
      // diagnostics builds only.
      sourcemap: process.env.VITE_RENDERER_SOURCEMAP === '1',
      minify: 'esbuild',
      rolldownOptions: {
        input: {
          main: path.resolve(projectRoot, 'index.html'),
          officePreview: path.resolve(projectRoot, 'office-preview.html'),
          desktopPet: path.resolve(projectRoot, 'desktop-pet.html'),
          companion: path.resolve(projectRoot, 'companion.html'),
        },
        output: {
          codeSplitting: {
            groups: [
              {
                name: 'i18n',
                test: /src[\\/]renderer[\\/]services[\\/]i18n[\\/]/,
              },
            ],
          },
        },
      },
      // CI 中指定 chrome130（Electron 40 运行时）跳过降级转译省内存
      ...(process.env.CI && { target: 'chrome130' }),
    },
    server: {
      port: devPort,
      strictPort: true,
      host: true,
      hmr: {
        port: devPort,
      },
      watch: {
        usePolling: false,
        ignored: ignoreOutsideRendererSources,
      },
    },
    optimizeDeps: {
      entries: ['src/renderer/main.tsx'],
      include: [
        '@pierre/diffs/react',
        '@pierre/diffs/worker',
        '@pierre/diffs/worker/worker.js',
        '@wecom/wecom-aibot-sdk',
        'ansi-to-react',
        'cronstrue/i18n',
        'jszip',
        'react',
        'react-dom',
        'react-dom/client',
        'react-redux',
        'react/jsx-dev-runtime',
        'react/jsx-runtime',
        'use-sync-external-store/shim',
        'use-sync-external-store/shim/with-selector',
        'use-sync-external-store/with-selector',
        'use-sync-external-store/with-selector.js',
      ],
      exclude: ['electron'],
    },
    clearScreen: false,
  };
});
