<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/zhiyuan-logo-dark-1600.png">
    <img src="public/zhiyuan-logo-light-1600.png" alt="ZhiYuan Agent" width="160">
  </picture>
</p>

<h1 align="center">ZhiYuan Agent</h1>

<p align="center"><strong>The open-source, local-first desktop AI agent — bring your own API key (BYOK), run GGUF models locally on Windows CUDA or via Ollama, and assign tasks from WeChat, Feishu or DingTalk.</strong></p>

<p align="center"><sub>Repo: <a href="https://github.com/rongxinzy/RongxinAI">rongxinzy/RongxinAI</a> · Product: ZhiYuan Agent (also distributed in English as <strong>Seriya</strong> on <a href="https://rongxzyai.com/en/">rongxzyai.com/en/</a>) · Site: <a href="https://www.rongxzyai.com">rongxzyai.com</a></sub></p>

<p align="center">
  <a href="https://github.com/rongxinzy/RongxinAI/stargazers"><img src="https://img.shields.io/github/stars/rongxinzy/RongxinAI?style=flat&logo=github" alt="Stars"></a>
  <a href="https://github.com/rongxinzy/RongxinAI/releases"><img src="https://img.shields.io/github/v/release/rongxinzy/RongxinAI?include_prereleases" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/rongxinzy/RongxinAI" alt="AGPL-3.0"></a>
  <a href="https://github.com/rongxinzy/RongxinAI/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/rongxinzy/RongxinAI/ci.yml?branch=main&label=CI" alt="CI"></a>
  <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS-lightgrey" alt="Platforms">
  <a href="https://github.com/rongxinzy/RongxinAI/releases"><img src="https://img.shields.io/github/downloads/rongxinzy/RongxinAI/total?label=downloads" alt="Downloads"></a>
  <img src="https://img.shields.io/badge/Electron-44-47848F?logo=electron&logoColor=white" alt="Electron 44">
  <img src="https://img.shields.io/badge/Bun-1.4-fbf0df?logo=bun&logoColor=black" alt="Bun 1.4">
  <a href="https://www.rongxzyai.com"><img src="https://img.shields.io/badge/Website-rongxzyai.com-0A66C2" alt="Website"></a>
  <a href="https://github.com/rongxinzy/RongxinAI/discussions"><img src="https://img.shields.io/badge/Discussions-Welcome-brightgreen?logo=github" alt="Discussions"></a>
</p>

<p align="center">
  <a href="https://www.rongxzyai.com/#download"><b>⬇️ Download</b></a> ·
  <a href="#get-started">Quick start</a> ·
  <a href="#developer-quick-start">Build from source</a> ·
  <a href="README_zh.md">中文</a>
</p>

<p align="center">
  <img src="public/readme/zhiyuan-ppt-demo.gif" alt="ZhiYuan creating a presentation from a natural-language task" width="960">
</p>

## Why ZhiYuan

- 🔑 **Bring Your Own API Key (BYOK)** — connect DeepSeek, OpenAI, Anthropic, OpenRouter, or any OpenAI-compatible API endpoint; keys stay encrypted locally in your OS keychain.
- 💻 **Runs local models** — browse a model marketplace, pick a GGUF model & quantization, tune context / GPU / threads, powered by llama.cpp runtime (bundled in the **Windows x64 CUDA** installer; NVIDIA GPU required, no CPU fallback), or connect Ollama / any local OpenAI-compatible server.
- 🛠️ **Actually does the work** — reads & writes files, runs commands, operates a browser through the Playwright connector; creates PPT, Word, PDF, Excel outputs.
- 💬 **Lives in your chat apps** — WeChat, WeCom, DingTalk, Feishu/Lark, QQ; plus an email (IMAP/SMTP) skill.
- 🧩 **Extensible** — Experts, Skills and MCP; scheduled recurring tasks.
- 🔒 **Local first** — sessions, config and task metadata stored locally; approval modes for tool execution.

<p align="center">
  <img src="public/readme/zhiyuan-workspace.png" alt="ZhiYuan desktop workspace interface with task composer, model selector, and project sidebar" width="960">
</p>

## Get started

1. **Download** from the [official website](https://www.rongxzyai.com/#download) or [GitHub Releases](https://github.com/rongxinzy/RongxinAI/releases):
   - **macOS Lite (`.pkg`)** (Apple Silicon & Intel) — cloud/API models only (no bundled local inference).
   - **Windows x64 Lite (`.exe`)** — cloud/API models only (no bundled local inference).
   - **Windows x64 CUDA (`.exe`)** — built-in local inference; NVIDIA GPU required, **no CPU fallback**.
2. **Connect a model** — paste your own API key (DeepSeek, OpenAI, Anthropic, OpenRouter, or any OpenAI-compatible endpoint) or run a local GGUF / Ollama model.
3. **Pick a project folder**, describe your task, then follow progress and approve actions as it works.

Developers iterating on the UI can start with `bun run web:preview` after installation (Node 24.x, Bun 1.4.0). See [Developer quick start](#developer-quick-start) for setup and desktop development commands.

For targets without a published installer (such as macOS Metal local inference, Windows CPU, Linux, or Kylin V11), see [Building from source / Roadmap](#building-from-source--roadmap).

### Use local models

Built-in local inference currently ships only in the **Windows x64 CUDA (`.exe`)** installer (NVIDIA GPU required, no CPU fallback). The shipped **macOS Lite (`.pkg`)** and **Windows x64 Lite (`.exe`)** installers do not bundle local inference and use cloud/API models instead; see [Building from source / Roadmap](#building-from-source--roadmap) for other local inference targets.

Open the local inference workspace, browse the model marketplace, and choose a GGUF model and quantization suited to your hardware. Install the model and start its service. Adjust context length, GPU allocation, threads, and other options, then use a running local model for agent tasks.

Local models reduce reliance on cloud inference. Web search, model downloads, remote MCP services, and messaging channels still require their respective network services.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/theme-previews/local-inference-2026-10-22-dark.png">
    <img src="docs/theme-previews/local-inference-2026-10-22-light.png" alt="Local Inference workspace with Local Models and Marketplace tabs and Local Settings" width="760">
  </picture>
</p>

### Data and permissions

Sessions, configuration, and task metadata are stored locally. The desktop execution environment accesses local files. When you use a cloud model or remote tool, the content needed for that request is sent to the corresponding service.

Tool execution follows the permission mode chosen in the task composer. **Ask before sensitive actions** (the default) requests your approval before sensitive actions; **Allow all** runs tool calls without prompting, including irreversible ones. Progress and results remain visible in the workspace.

## How it compares

| | ZhiYuan | Manus | Claude Desktop | Cherry Studio | Open Interpreter |
| --- | :-: | :-: | :-: | :-: | :-: |
| Assign tasks from WeChat / Feishu / DingTalk | ✅ (also WeCom, QQ, email) | ❌ (Slack, Gmail connectors) | ❌ (Slack connector) | ❌ | ❌ |
| Open-source desktop app | ✅ AGPL-3.0 | ❌ closed source | ❌ closed source | ✅ AGPL-3.0 | ❌ Apache-2.0 terminal app; GUI is a separate project |
| Installers for Windows and macOS | ✅ (Windows `.exe`, macOS `.pkg`) | ❌ | ✅ | ✅ | ❌ |
| Built-in GGUF model market (no Ollama needed) | ✅ llama.cpp runtime (Windows x64 CUDA) | ❌ cloud only | ❌ cloud only | ❌ via Ollama / LM Studio | ❌ via Ollama / LM Studio |
| Local-first BYOK + local models + open source | ✅ BYOK + built-in Windows CUDA GGUF / Ollama + AGPL-3.0 | ❌ cloud subscription | ❌ cloud subscription | ✅ BYOK + Ollama / LM Studio + AGPL-3.0 | ✅ BYOK + Ollama / LM Studio |
| Agent: files + commands + browser | ✅ | ✅ | ✅ paid plans only (Cowork) | N/A | ✅ (browser via QA skill) |

---

<p align="center">⭐ <b>If ZhiYuan helps you, please star the repo</b> — it helps more people find it and keeps us shipping.</p>

## Star History

<a href="https://star-history.com/#rongxinzy/RongxinAI&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=rongxinzy/RongxinAI&type=Date&theme=dark">
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=rongxinzy/RongxinAI&type=Date">
  </picture>
</a>

## Choose your workspace appearance

ZhiYuan ships one registered theme plugin, **Zenith**, with paired **light** and **dark** appearances. Zenith is a premium futuristic design system: subtle glassmorphism, crisp typography, efficient spacing, and semantic tokens that define backgrounds, control recipes, and interaction states as a single package.

In **Settings → Appearance**, pick the Zenith preview card (shown when only one plugin is bundled) and choose light, dark, or system mode. The preview follows the selected mode. Configurations that still reference removed theme IDs (Codex, Daming Fenghua, Changan Fengwu, Weiyang Jinshi, and earlier styles) resolve to Zenith automatically.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/theme-previews/appearance-settings-dark.png">
    <img src="docs/theme-previews/appearance-settings-light.png" alt="Appearance settings: Zenith style preview card and light, dark, and system mode selector" width="760">
  </picture>
</p>

To add another bundled theme later, start with the [theme authoring guide](src/renderer/theme/README.md) and [design specification](DESIGN.md). Theme plugins supply presentation data; shared components retain interaction and state ownership.

## Developer quick start

Install Git, Node.js **24.x**, and Bun **1.4.0**, as pinned in [`package.json`](package.json). Full desktop development (`bun run electron:dev` with the model service) also requires Go **1.26.8** (pinned in [`resources/magpie/upstream.json`](resources/magpie/upstream.json)) to build the local `magpie` gateway from source; `bun run web:preview` needs no Go. Native dependencies may require Python and a C/C++ toolchain when prebuilt binaries are unavailable. See the [contributing guide](CONTRIBUTING.md) for Windows build requirements.

```bash
git clone --depth 1 https://github.com/rongxinzy/RongxinAI.git ZhiYuanAgent
cd ZhiYuanAgent
bun install
bun run web:preview
```

Open the Vite URL in a browser to iterate on the renderer with hot reload, without starting Electron or installing Go. To verify real desktop, IPC, and model service flows, build the pinned `magpie` gateway first and then launch Electron:

```bash
bun run magpie:build
bun run electron:dev
```

`bun run electron:dev` prepares the channel and memory runtimes, runs `bun run dev:preflight` to verify `resources/magpie/<platform>-<arch>/`, and then starts Vite and Electron. For UI-only Electron work without Go, set `ZHIYUAN_SKIP_MAGPIE_CHECK=1` to bypass the `magpie` preflight check. Initial runtime preparation requires network access. Development runs use an isolated `ZhiYuanAgentDev` (enterprise: `ZhiYuanAgentEnterpriseDev`) profile so a running dev instance never holds the installed build's single-instance lock; set `ZHIYUAN_DEV_SHARED_USER_DATA=1` to reuse the installed profile instead (the two builds then exclude each other). To use local inference, download the inference runtime for your host separately:

```bash
bun run llamacpp:runtime:download
```

To develop the enterprise client from the same clone, run:

```bash
bun run electron:dev:enterprise
```

This builds `enterprise/`, loads this worktree's extension, and starts the same Vite/Electron development flow. Start AEP separately; the default endpoint is `http://localhost:8080`. Set `ZHIYUAN_AEP_BASE_URL` to use another endpoint and optionally `ZHIYUAN_AGENT_CONTROL_BASE_URL` for split deployments. The command generates development configuration under the ignored `.work/enterprise-dev/` directory. To use an existing configuration file instead, set `ZHIYUAN_ENTERPRISE_CONFIG_DEV_PATH`. Packaged applications always use their bundled configuration and ignore this development override. Rerun the command after changing enterprise sources to rebuild the extension and its renderer.

### Useful commands

| Command | Purpose |
| --- | --- |
| `bun run build` | Typecheck, build production assets, and verify runtime dependencies |
| `bun run test` | Run the project test script with native-module preparation and Electron dependency restoration |
| `bun run lint` | Check code, generated theme consistency, and style ownership |
| `bun run format:check` | Check formatting |
| `bun run test:bundle-budget` | Check the built renderer's bundle size |
| `bun run theme:generate` | Regenerate CSS after changing theme definitions |
| `bun run compile:electron` | Compile the Electron main process, including native dependency preparation |

### Packaging

Every installer bundles a pinned model gateway that is built from source with an exact Go SDK before packaging. See [CONTRIBUTING.md](CONTRIBUTING.md#packaging) for the prerequisites and build commands.

#### Shipped release artifacts

The edition is selected with `ZHIYUAN_UPDATE_VARIANT` and decides whether a bundled llama.cpp runtime is included. Packaging uses Velopack (`vpk 1.3.39-g8d2844f`) with deterministic L2 `.tar.zst` offline seeds; all editions remain fully offline-capable on first install.

| Shipped artifact | Platforms | Bundled local inference |
| --- | --- | --- |
| **macOS Lite (`.pkg`)** | macOS Apple Silicon (`arm64`) & Intel (`x64`) | None (cloud/API models only; no bundled `llama.cpp`) |
| **Windows x64 Lite (`.exe`)** | Windows x64 | None (cloud/API models only; no bundled `llama.cpp`) |
| **Windows x64 CUDA (`.exe`)** | Windows x64 | Built-in `llama.cpp` CUDA runtime — **NVIDIA GPU required, no CPU fallback** |

| Command | Output |
| --- | --- |
| `bun run dist:win` | Unsigned Windows x64 Lite Velopack release (`Setup.exe`, `*.nupkg`, `releases.*.json`, `SHA256SUMS.txt`) |
| `bun run dist:win:cuda` | Unsigned Windows x64 CUDA Velopack release (NVIDIA GPU required, no CPU fallback) |
| `bun run dist:win:enterprise` | Generic Windows enterprise Velopack release (`Setup.exe` + offline `.msi`) |
| `node scripts/build-windows.cjs --signed` | Certum-signed Windows build (requires `CERTUM_CERT_THUMBPRINT`, used by the release workflow) |
| `bun run dist:mac:arm64` / `bun run dist:mac:x64` | macOS Velopack packages (`.pkg`, `*.nupkg`, `releases.*.json`); published releases ship the Lite edition (no local inference) |

Packaging also involves platform runtimes, resources, and signing configuration; see [CONTRIBUTING.md](CONTRIBUTING.md), [RELEASING.md](RELEASING.md), and [`package.json`](package.json).

### Building from source / Roadmap

The following platforms and local-inference editions are **not** shipped as official release installers today. Use [Developer quick start](#developer-quick-start) to run or package from source, or track release updates on GitHub:

| Target | Status | Notes |
| --- | --- | --- |
| **macOS Metal local inference** (`arm64` / `x64`) | Source-build / Roadmap | Shipped macOS `.pkg` releases are Lite (cloud/API models only). For local inference on macOS, run from source and download the host `llama.cpp` runtime (`bun run llamacpp:runtime:download`). |
| **Windows x64 CPU local inference** | Source-build / Roadmap | Shipped Windows CUDA `.exe` requires an NVIDIA GPU with no CPU fallback. Build the CPU variant locally via `bun run dist:win -- --edition cpu` (or set `ZHIYUAN_UPDATE_VARIANT=cpu`). |
| **Linux (`.deb` / AppImage)** | Source-build / Roadmap | No official Linux installers are currently shipped; run from source on Linux. |
| **Kylin V11 (`.rpm`)** | Source-build / Roadmap | No official Kylin V11 `.rpm` installer is currently shipped. |

### Project map

| Path | Responsibility |
| --- | --- |
| [`src/renderer`](src/renderer) | React workspace, conversations, settings, and local inference UI |
| [`src/shared`](src/shared) | Shared UI, types, and communication contracts |
| [`src/main`](src/main) | Desktop lifecycle, task execution, storage, and system services |
| [`src/main/preload.ts`](src/main/preload.ts) / [`src/main/preload/`](src/main/preload) | Controlled IPC through `contextBridge`, grouped by domain under `preload/` |
| [`src/renderer/theme`](src/renderer/theme) | Theme contracts, component appearance, backgrounds, and generation |
| [`SKILLs`](SKILLs) / [`MCPs`](MCPs) | Bundled skills and tool integrations |
| [`.github/workflows`](.github/workflows) | Tests, installer validation, and releases |

The stack includes Electron, React, TypeScript, Vite, Tailwind CSS, Redux Toolkit, and SQLite. Refer to [`package.json`](package.json) and [`bun.lock`](bun.lock) for dependency versions.

<details>
<summary>Desktop architecture</summary>

<p align="center">
  <img src="public/readme/zhiyuan_agent_architecture_en.svg" alt="ZhiYuan desktop architecture and module relationships" width="760">
</p>

The renderer owns the UI, preload provides the communication boundary, and the main process owns sessions, execution, data, and service lifecycles. Task messages, tool status, and approval requests stream back to the UI. Dedicated services manage local inference, skills, MCP, and messaging channels.

</details>

## Browser preview mode

Preview the renderer in a plain browser without Electron:

```bash
bun run web:preview
```

This starts a Vite dev server on port 5176 with a typed mock of the Electron preload API. Use it as the fast path for day-to-day renderer UI changes: hot reload, browser developer tools, responsive layouts, themes, and interactions. `bun run web:preview:check` runs Playwright against that server in light and dark (sessions, a streamed reply, every settings panel, skills, MCP, automation, local inference, IM, and dialogs) and fails on console errors. `bun run preview:doc-screenshots` writes 1280×800 documentation PNGs to `docs/theme-previews/` (main interface, appearance, platform models, local inference). The mock covers the full preload contract: unimplemented calls return a typed default and warn once.

The mock is only active in browser mode (`import.meta.env.DEV` + no `window.electron`). Production builds and Electron runs use the real preload bridge. Verify affected IPC, system, native-window, and end-to-end behavior with `bun run electron:dev`; browser preview does not exercise those integrations. See [CONTRIBUTING.md](CONTRIBUTING.md) for the UI workflow.

## Contribute

- [Good first issues](https://github.com/rongxinzy/RongxinAI/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) — best place to start
- [Discussions](https://github.com/rongxinzy/RongxinAI/discussions) — questions and showcases (not for bugs)
- [Report a bug](https://github.com/rongxinzy/RongxinAI/issues/new?template=bug_report.yml)
- [Suggest a feature](https://github.com/rongxinzy/RongxinAI/issues/new?template=feature_request.yml)
- [Contributing guide](CONTRIBUTING.md) · [Code of Conduct](CODE_OF_CONDUCT.md) · [`AGENTS.md`](AGENTS.md)
- [Security policy](SECURITY.md) — report vulnerabilities privately; do not open public issues for unfixed security bugs

Star the repository to follow the project, or share a workflow in Discussions.

## Acknowledgments and license

Thanks to [AnySearch](https://github.com/anysearch-ai) for supporting the built-in web search capability. Its integration lives in [`SKILLs/web-search`](SKILLs/web-search).

ZhiYuan Agent is licensed under the [GNU Affero General Public License v3.0](LICENSE).
