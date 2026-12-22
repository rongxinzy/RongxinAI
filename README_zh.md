<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/zhiyuan-logo-dark-1600.png">
    <img src="public/zhiyuan-logo-light-1600.png" alt="知远智能体" width="160">
  </picture>
</p>

<h1 align="center">知远智能体</h1>

<p align="center"><strong>开源、本地优先的桌面 AI 智能体：支持自有 API Key（BYOK）、Windows CUDA 本地 GGUF 模型与 Ollama 接入，还能在微信、飞书、钉钉里直接派活。</strong></p>

<p align="center"><sub>仓库：<a href="https://github.com/rongxinzy/RongxinAI">rongxinzy/RongxinAI</a> · 产品：知远智能体 · 官网：<a href="https://www.rongxzyai.com">rongxzyai.com</a></sub></p>

<p align="center">
  <a href="https://github.com/rongxinzy/RongxinAI/stargazers"><img src="https://img.shields.io/github/stars/rongxinzy/RongxinAI?style=flat&logo=github" alt="Stars"></a>
  <a href="https://github.com/rongxinzy/RongxinAI/releases"><img src="https://img.shields.io/github/v/release/rongxinzy/RongxinAI?include_prereleases" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/rongxinzy/RongxinAI" alt="AGPL-3.0"></a>
  <a href="https://github.com/rongxinzy/RongxinAI/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/rongxinzy/RongxinAI/ci.yml?branch=main&label=CI" alt="CI"></a>
  <img src="https://img.shields.io/badge/平台-Windows%20%7C%20macOS-lightgrey" alt="平台">
  <a href="https://github.com/rongxinzy/RongxinAI/releases"><img src="https://img.shields.io/github/downloads/rongxinzy/RongxinAI/total?label=downloads" alt="Downloads"></a>
  <img src="https://img.shields.io/badge/Electron-44-47848F?logo=electron&logoColor=white" alt="Electron 44">
  <img src="https://img.shields.io/badge/Bun-1.4-fbf0df?logo=bun&logoColor=black" alt="Bun 1.4">
  <a href="https://www.rongxzyai.com"><img src="https://img.shields.io/badge/Website-rongxzyai.com-0A66C2" alt="Website"></a>
  <a href="https://github.com/rongxinzy/RongxinAI/discussions"><img src="https://img.shields.io/badge/Discussions-欢迎提问-brightgreen?logo=github" alt="Discussions"></a>
</p>

<p align="center">
  <a href="https://www.rongxzyai.com/#download"><b>⬇️ 下载安装</b></a> ·
  <a href="#开始使用">快速开始</a> ·
  <a href="#开发者快速开始">源码运行</a> ·
  <a href="README.md">English</a>
</p>

<p align="center">
  <img src="public/readme/zhiyuan-ppt-demo.gif" alt="知远根据自然语言任务制作演示文稿" width="960">
</p>

## 为什么选知远

- 🔑 **自带密钥（BYOK）**：自由接入 DeepSeek、OpenAI、Anthropic、OpenRouter 或任意 OpenAI 兼容接口，密钥仅加密保存在本机系统钥匙串。
- 💻 **本地模型**：模型市场一键选择 GGUF 模型与量化版本，可调上下文、GPU、线程（基于 llama.cpp 运行时，随 **Windows x64 CUDA** 安装包内置，需兼容 NVIDIA 显卡与驱动，无 CPU 回退）；也支持接入 Ollama 等本地 OpenAI 兼容服务。
- 🛠️ **真能干活**：读写文件、运行命令，安装 Playwright 连接器后可操作浏览器；产出 PPT、Word、PDF、Excel。
- 💬 **接入常用 IM**：微信、企业微信、钉钉、飞书/Lark、QQ（英文界面另有 Telegram、Discord），另有邮件（IMAP/SMTP）技能。
- 🧩 **可扩展**：专家、技能（Skills）、MCP，支持定时任务。
- 🔒 **本地优先**：会话、配置、任务数据存本地；工具执行有授权模式。

<p align="center">
  <img src="public/readme/zhiyuan-workspace.png" alt="知远智能体桌面工作台主界面：任务输入区、模型选择与项目侧边栏" width="960">
</p>

## 开始使用

1. **下载**：从[官网](https://www.rongxzyai.com/#download)或 [GitHub Releases](https://github.com/rongxinzy/RongxinAI/releases) 获取官方安装包：
   - **macOS 轻量版（`.pkg`）**（Apple Silicon 与 Intel）：不含本地推理，使用云端/API 模型。
   - **Windows x64 轻量版（`.exe`）**：不含本地推理，使用云端/API 模型。
   - **Windows x64 CUDA 版（`.exe`）**：内置本地推理，需兼容 NVIDIA 显卡与驱动，**无 CPU 回退**。
2. **接入模型**：填入自有 API Key（DeepSeek、OpenAI、Anthropic、OpenRouter 或任意兼容接口），或启动本地 GGUF / Ollama 模型。
3. **派任务**：选择项目目录、描述任务，查看执行过程并处理授权请求。

开发者：安装依赖后可用 `bun run web:preview` 进行纯界面预览（Node 24.x、Bun 1.4.0，无需 Go）；完整桌面开发（含模型服务）需额外安装 Go **1.26.8** 并先运行 `bun run magpie:build`。前置条件与更多命令见[开发者快速开始](#开发者快速开始)。

暂未提供官方安装包的平台或本地推理版本（如 macOS Metal 本地推理、Windows CPU、Linux、麒麟 V11），请参见[从源码构建与路线图](#从源码构建与路线图)。

### 使用本地模型

内置本地推理目前仅随 **Windows x64 CUDA 版（`.exe`）** 安装包发布（需兼容 NVIDIA 显卡与驱动，无 CPU 回退）。当前发布的 **macOS 轻量版（`.pkg`）** 与 **Windows x64 轻量版（`.exe`）** 不含本地推理，使用云端/API 模型；其他平台的本地推理支持见[从源码构建与路线图](#从源码构建与路线图)。

在「本地推理」中浏览模型市场，选择适合设备的 GGUF 模型及量化版本，安装后启动服务。工作台提供上下文长度、GPU 分配、线程等设置，可将运行中的本地模型用于智能体任务。

本地运行模型可以减少对云端推理的依赖。联网搜索、模型下载、远程 MCP 和消息渠道仍需要对应网络服务。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/theme-previews/local-inference-2026-10-22-dark.png">
    <img src="docs/theme-previews/local-inference-2026-10-22-light.png" alt="本地推理工作台：本地模型、模型市场标签页与本地设置" width="760">
  </picture>
</p>

### 数据与权限

会话、配置和任务元数据保存在本机；本地文件由桌面执行环境访问。使用云端模型或远程工具时，请求所需内容会发送给相应服务。

工具执行遵循任务输入区选择的权限模式。默认「敏感操作需确认」，敏感操作执行前会先请求你的授权；切换到「全部允许」后，工具调用（包括不可逆操作）直接执行。任务执行过程和结果可以在工作台中查看。

## 横向对比

| | 知远 | Manus | Claude Desktop | Cherry Studio | Open Interpreter |
| --- | :-: | :-: | :-: | :-: | :-: |
| 在微信/飞书/钉钉里直接派任务 | ✅（另有企业微信、QQ、邮箱） | ❌（连接器有 Slack、Gmail） | ❌（有 Slack 连接器） | ❌ | ❌ |
| 开源桌面应用 | ✅ AGPL-3.0 | ❌ 闭源 | ❌ 闭源 | ✅ AGPL-3.0 | ❌ 开源（Apache-2.0）但为终端工具，图形界面是另一个项目 |
| Windows / macOS 安装包 | ✅（Windows `.exe`、macOS `.pkg`） | ❌ | ✅ | ✅ | ❌ |
| 内置 GGUF 模型市场（无需 Ollama） | ✅ 基于 llama.cpp（Windows x64 CUDA 版） | ❌ 仅云端 | ❌ 仅云端 | ❌ 需借助 Ollama / LM Studio | ❌ 需借助 Ollama / LM Studio |
| 本地优先 BYOK + 本地模型 + 完全开源 | ✅ BYOK + 内置 Windows CUDA GGUF / Ollama + AGPL-3.0 | ❌ 仅云端订阅 | ❌ 仅云端订阅 | ✅ BYOK + Ollama / LM Studio + AGPL-3.0 | ✅ BYOK + Ollama / LM Studio |
| 智能体：文件 + 命令 + 浏览器 | ✅ | ✅ | ✅ 仅付费版（Cowork） | N/A | ✅（浏览器经 QA 技能） |

---

<p align="center">⭐ <b>觉得有用就点个 Star 吧</b>，这能帮更多人发现知远，也是我们持续更新的动力。</p>

## Star History

<a href="https://star-history.com/#rongxinzy/RongxinAI&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=rongxinzy/RongxinAI&type=Date&theme=dark">
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=rongxinzy/RongxinAI&type=Date">
  </picture>
</a>

## 选择一套喜欢的界面

知远当前内置一套主题插件 **Zenith**，提供 **浅色** 与 **深色** 两种外观。Zenith 是面向桌面效率的未来感设计体系：轻量玻璃质感、清晰字阶、紧凑留白，以及统一定义背景、控件 recipe 与交互状态的语义 token。

在「设置 → 外观」中选择 Zenith 预览卡片（仅注册一套主题时仍保留该入口），再选择浅色、深色或跟随系统；预览会随模式同步更新。仍保存旧主题 ID（Codex、大明风华、长安风物、未央金石等）的配置会自动回落到 Zenith。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/theme-previews/appearance-settings-dark.png">
    <img src="docs/theme-previews/appearance-settings-light.png" alt="外观设置：Zenith 风格预览卡片与浅色、深色、跟随系统切换" width="760">
  </picture>
</p>

若要新增可打包的主题插件，可从[主题开发文档](src/renderer/theme/README.md)和[设计规范](DESIGN.md)开始。主题包提供展示数据，业务组件继续负责交互与状态。

## 开发者快速开始

需要 Git、Node.js **24.x** 和 [`package.json`](package.json) 指定的 Bun **1.4.0**。完整桌面开发（`bun run electron:dev` 含模型服务）还需要 [`resources/magpie/upstream.json`](resources/magpie/upstream.json) 锁定的 Go **1.26.8** 用于从源码构建本地 `magpie` 网关；仅使用 `bun run web:preview` 预览界面无需安装 Go。原生依赖无法使用预编译包时，需要 Python 与 C/C++ 构建工具；Windows 构建环境见[贡献指南](CONTRIBUTING.md)。

```bash
git clone --depth 1 https://github.com/rongxinzy/RongxinAI.git ZhiYuanAgent
cd ZhiYuanAgent
bun install
bun run web:preview
```

如需运行完整桌面端（含 IPC 与模型服务），先构建固定版本的 `magpie` 网关再启动 Electron：

```bash
bun run magpie:build
bun run electron:dev
```

开发启动脚本会准备消息渠道和记忆运行时，通过 `bun run dev:preflight` 校验 `resources/magpie/<platform>-<arch>/`，然后启动 Vite 与 Electron。仅调试 Electron 界面且不需要 Go / 模型路由时，可设置 `ZHIYUAN_SKIP_MAGPIE_CHECK=1` 跳过 `magpie` 检查。首次准备运行时需要联网。若需要本地推理，可单独下载当前主机的推理运行时：

```bash
bun run llamacpp:runtime:download
```

### 常用命令

| 命令 | 用途 |
| --- | --- |
| `bun run build` | 类型检查、生产构建与运行时依赖检查 |
| `bun run test` | 运行项目测试脚本，处理原生模块环境并恢复 Electron 依赖 |
| `bun run lint` | 代码检查、主题生成一致性与样式归属审计 |
| `bun run format:check` | 检查代码格式 |
| `bun run test:bundle-budget` | 检查已构建的渲染端包体积 |
| `bun run theme:generate` | 修改主题定义后重新生成 CSS |
| `bun run compile:electron` | 编译 Electron 主进程，含原生依赖准备 |

### 打包

所有安装包都内置固定版本的模型网关，打包前需用锁定版本的 Go SDK 从源码构建。前置条件与构建命令见[贡献指南](CONTRIBUTING.md#packaging)。

#### 已发布的安装包

版本由 `ZHIYUAN_UPDATE_VARIANT` 选择，决定安装包是否内置 llama.cpp 运行时。安装包统一采用 Velopack（`vpk 1.3.39-g8d2844f`）与确定性 L2 `.tar.zst` 离线种子，所有版本首装均保持完全离线可用。

| 已发布安装包 | 平台 | 内置本地推理 |
| --- | --- | --- |
| **macOS 轻量版（`.pkg`）** | macOS Apple Silicon（`arm64`）与 Intel（`x64`） | 无（仅使用云端/API 模型，不含 `llama.cpp`） |
| **Windows x64 轻量版（`.exe`）** | Windows x64 | 无（仅使用云端/API 模型，不含 `llama.cpp`） |
| **Windows x64 CUDA 版（`.exe`）** | Windows x64 | 内置 `llama.cpp` CUDA 运行时，**需兼容 NVIDIA 显卡与驱动，无 CPU 回退** |

| 命令 | 产物 |
| --- | --- |
| `bun run dist:win` | 未签名 Windows x64 轻量版 Velopack 产物（`Setup.exe`、`*.nupkg`、`releases.*.json`、`SHA256SUMS.txt`） |
| `bun run dist:win:cuda` | 未签名 Windows x64 CUDA 版 Velopack 产物（需兼容 NVIDIA 显卡，无 CPU 回退） |
| `bun run dist:win:enterprise` | 企业版通用 Windows Velopack 产物（`Setup.exe` + 离线 `.msi`） |
| `node scripts/build-windows.cjs --signed` | Certum 签名构建（需 `CERTUM_CERT_THUMBPRINT`，由发布流水线调用） |
| `bun run dist:mac:arm64` / `bun run dist:mac:x64` | macOS Velopack 产物（`.pkg`、`*.nupkg`、`releases.*.json`）；官方发布产物为轻量版（不含本地推理） |

打包还涉及平台运行时、资源与签名配置，详见[贡献指南](CONTRIBUTING.md)、[RELEASING.md](RELEASING.md) 及 [`package.json`](package.json)。

### 从源码构建与路线图

以下平台与本地推理版本目前**未作为官方安装包发布**，请按[开发者快速开始](#开发者快速开始)从源码运行或自行构建，并关注后续版本路线图：

| 目标平台 / 版本 | 状态 | 说明 |
| --- | --- | --- |
| **macOS Metal 本地推理构建**（`arm64` / `x64`） | 从源码构建 / 路线图 | 当前官方 macOS `.pkg` 为轻量版（仅云端/API 模型）。如需在 macOS 使用本地推理，请从源码运行并下载主机对应的 `llama.cpp` 运行时（`bun run llamacpp:runtime:download`）。 |
| **Windows x64 CPU 本地推理构建** | 从源码构建 / 路线图 | 官方 Windows CUDA `.exe` 需兼容 NVIDIA 显卡且无 CPU 回退；如需 CPU 版本，可在本地通过 `bun run dist:win -- --edition cpu`（或设置 `ZHIYUAN_UPDATE_VARIANT=cpu`）从源码构建。 |
| **Linux 安装包（`.deb` / AppImage）** | 从源码构建 / 路线图 | 当前未发布官方 Linux 安装包，可在 Linux 环境从源码运行。 |
| **麒麟 V11 安装包（`.rpm`）** | 从源码构建 / 路线图 | 当前未发布官方麒麟 V11 `.rpm` 安装包。 |

### 项目结构

| 路径 | 职责 |
| --- | --- |
| [`src/renderer`](src/renderer) | 工作台、会话、设置、本地推理等 React 界面 |
| [`src/shared`](src/shared) | 共享 UI、类型与通信契约 |
| [`src/main`](src/main) | 桌面生命周期、任务执行、存储与系统服务 |
| [`src/main/preload.ts`](src/main/preload.ts) / [`src/main/preload/`](src/main/preload) | 通过 `contextBridge` 暴露受控 IPC，按领域拆分在 `preload/` 下 |
| [`src/renderer/theme`](src/renderer/theme) | 主题契约、组件外观、背景与生成器 |
| [`SKILLs`](SKILLs) / [`MCPs`](MCPs) | 内置技能与工具集成 |
| [`.github/workflows`](.github/workflows) | 测试、安装验收和发布流程 |

技术栈包括 Electron、React、TypeScript、Vite、Tailwind CSS、Redux Toolkit 和 SQLite，具体版本以 [`package.json`](package.json) 与 [`bun.lock`](bun.lock) 为准。

<details>
<summary>查看桌面架构</summary>

<p align="center">
  <img src="public/readme/zhiyuan_agent_architecture_zh.svg" alt="知远桌面架构与模块关系" width="760">
</p>

渲染进程负责界面，Preload 提供通信边界，主进程负责会话、执行、数据与服务生命周期。任务消息、工具状态和授权请求通过事件回到界面；本地推理、技能、MCP 和消息渠道由对应服务管理。

</details>

## 浏览器预览模式

无需 Electron 即可在浏览器中预览渲染器：

```bash
bun run web:preview
```

在端口 5176 启动 Vite，并用类型化的 preload mock 替代真实 IPC。日常改 UI 时优先用它做热更新、主题与布局检查。`bun run web:preview:check` 会在浅色/深色下用 Playwright 走查主要界面，出现控制台错误即失败。`bun run preview:doc-screenshots` 会生成 1280×800 的文档截图到 `docs/theme-previews/`（主界面、外观、平台模型、本地推理）。mock 仅在浏览器开发模式启用；生产构建与 Electron 运行时使用真实 preload。涉及 IPC、系统能力或完整业务流程时，请用 `bun run electron:dev` 复验。详见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 参与项目

- [适合新手的 issues](https://github.com/rongxinzy/RongxinAI/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) — 推荐从这里开始
- [Discussions](https://github.com/rongxinzy/RongxinAI/discussions) — 提问与展示工作流（请勿用于报 bug）
- [报告问题](https://github.com/rongxinzy/RongxinAI/issues/new?template=bug_report.yml)
- [提出功能建议](https://github.com/rongxinzy/RongxinAI/issues/new?template=feature_request.yml)
- [贡献指南](CONTRIBUTING.md) · [行为准则](CODE_OF_CONDUCT.md) · [`AGENTS.md`](AGENTS.md)
- [安全政策](SECURITY.md) — 请通过私有渠道报告漏洞，勿在公开 Issue 讨论未修复的安全问题

欢迎 Star 关注项目，或在 Discussions 分享你用知远完成的工作流。

## 致谢与许可证

感谢 [AnySearch](https://github.com/anysearch-ai) 对内置联网搜索能力的支持，相关实现见 [`SKILLs/web-search`](SKILLs/web-search)。

本项目采用 [GNU Affero General Public License v3.0](LICENSE)。
