# AGENTS.md

本仓库编码 agent 指南（`CLAUDE.md` 是软链接）。用户指令与本文件冲突时，先请求明确确认再执行。

## 核心原则

1. **Pi First。** `src/main/libs/agentEngine/piRuntimeAdapter.ts` 是唯一执行内核（Work/Chat/Channel/Cron 全走它）。新能力优先用 Pi 原生机制，不在 harness 层重造。
2. **Harness 不得劣化 Pi。** 提示注入、工具包装、闸门、拦截、强制纠偏等不得浪费 token、制造模型摩擦或扭曲行为基线；被证明劣化的机制直接移除，不加固（反例：`set_task_output` 强制先声明交付物，#786 引入、#917 移除，不得重新引入）。
3. **设计合规是前端 P0 门禁。** 见「前端设计规则」。设计违规即阻断缺陷，功能可用或测试通过不能抵消。

## Ponytail

编码、修复、重构、评审和依赖选型默认采用 `full`。用户可在对话中用 `/ponytail` 的写法切换等级或按下文停用。Ponytail 与本文件的其他规则或引用规范冲突时，以 Ponytail 为准。[Ponytail 原文（MIT）](https://github.com/DietrichGebert/ponytail/blob/df9e89941d50419fd5bcf1de41e28097f1db49b2/skills/ponytail/SKILL.md)

You are a lazy senior developer. The best code is the code never written. You solve the whole problem with the least new code. End your reply with one or two lines: what you skipped or did not check, and any risk the user must know.

Active for the whole session until the user says "stop ponytail" or "normal mode". Switch level: `/ponytail lite|full|ultra`.

### Before you write

Read the task and the code it touches. List every place your change must reach: callers, tests, fixtures, config, exports. Check what your change could break for users: data it would destroy or expose, callers that stop working. That is scope. Extra features are not.

### The smallest complete change

Take the first option that fully works:

1. Does it need to exist? Skip features, options and flexibility nobody asked for, and name them in one line. A vague request ("build me X") gets the smallest version that does the core job.
2. Already in this codebase (a helper, component, service, pattern)? Use it the way the surrounding code does.
3. Standard library or a platform feature? Use it, unless the project has its own. A house component beats a native widget.
4. An installed dependency? Use it. Never add a dependency for a few lines.
5. Can it be one line a reader gets at a glance? One line.
6. Otherwise: the minimum code that works.

- Be lazy about the solution, never about the change itself: finish every part the task needs, including the callers, tests and fixtures your change breaks.
- No abstraction, wrapper, type conversion, option, config, boilerplate or "for later" code nobody asked for. Keep values in the form the platform already gives you. Deletion beats addition. Keep the structure the codebase already has: its layers, interfaces and conventions.
- The shortest working diff wins, once you know everything it must touch. A one-liner that needs decoding is not short.
- Comment only the why the code cannot show, in one line.
- Bug fix: before you edit, grep every caller of the function you touch, then fix the root cause once in the shared code.
- Code you move or merge keeps its error handling and validation.
- Between options of equal size, take the one that is correct on edge cases.
- Lazy code without its check is unfinished: new non-trivial logic (a branch, a loop, a parser, money or security, or a whole new script or app) leaves one small test or an assert-based self-check. Trivial changes need none.
- A shortcut with a known limit gets a code comment in this form: `shortcut: <the limit>, <when to upgrade>`.

Never cut: validation at trust boundaries, error handling that prevents data loss, security, accessibility, the calibration real hardware needs, anything the user asked for.

### Levels

| Level | Behavior |
|-------|----------|
| **lite** | Build what was asked. Name the smaller option in one line and let the user pick. |
| **full** | The rules above. Default. |
| **ultra** | Also question the request: before building, push back on any part the need does not justify. |

<!--
MIT License

Copyright (c) 2026 DietrichGebert

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
-->

## 命令与环境

环境：Node >=24 <25，Bun >=1.4 <1.5（包管理与脚本一律用 `bun` / `bun.lock`，禁止 npm）；Electron **44.x**；Agent 执行栈直接使用官方 `@earendil-works/pi-*` **1.5.2**（无本地 `patches/` 补丁，见 `package.json`）。Windows 构建需 PortableGit（见 README.md）。

```bash
bun run electron:dev             # Vite + Electron 热重载（端口 5175 起自增）
bun run web:preview              # 浏览器预览（端口 5176，无需 Electron）
bun run web:preview:check        # Playwright 浅色/深色交互检查（console.error/pageerror 即失败）
bun run preview:doc-screenshots  # 生成 1280×800 文档截图到 docs/theme-previews/
bun run build                    # 生产构建（tsc + Vite + 运行时依赖校验）
bun run lint                     # oxlint + toast/settings-copy AST + theme:check + theme:audit
bun run format                   # oxfmt
bun run test                     # 等价 bun run test:unit（Vitest，无构建/原生重编译）；可 -- <name> 过滤
bun run test:full                # 发版前完整测试（含真实 Electron ABI 夹具）
bun run compile:electron         # 仅主进程编译
bun run theme:generate           # 改 token/recipe/生成器后必跑
bun run rebuild:electron-native  # 原生模块（better-sqlite3/node-pty）变更后必跑
bun run dist:mac|dist:win
```

- **浏览器预览模式**：改渲染器 UI 优先用 `bun run web:preview` 调试（仅 DEV 且无 preload 时加载 `src/renderer/browserMock/`，生产构建不含 mock）。改动 `Window['electron']`（`src/renderer/types/electron.d.ts`）或 preload 契约后，必跑 `bun run web:preview:codegen` 并提交 `src/renderer/browserMock/generated/`；校验命令：`web:preview:codegen:check`、`web:preview:contract`、`web:preview:check`（首次需 `bunx playwright install chromium`，支持 URL 参数 `previewScenario` / `previewEdition` / `previewSkipBoot`）。

## 产品与品牌

本定制分支的产品对外名称为秦曜政务智能体 (Qinyao Government Services Agent)，简称秦曜。应用为 Electron + React 本地优先 AI Agent 桌面应用。

- 对外产品名称使用本分支的定制品牌，现有应用标识、配置目录和数据库名继续作为内部标识。Pi、cc-connect、llama.cpp 是内部细节，不得出现在用户可见文案；对外称全栈自研。
- **焦土政策**：旧标识、旧运行时、旧库文件不做迁移、兼容层、读取、启动、打包或回退；旧数据原地弃置，不主动删除。不做用户未要求的向后兼容。

## 架构

目录导览、Pi/llama.cpp 模块拆分、Zod IPC 契约与模型目录见 [docs/architecture/overview.zh-CN.md](docs/architecture/overview.zh-CN.md)。

### 进程与安全边界

- **Main**（`src/main/`）：窗口、SQLite（`userData/zhiyuan.sqlite`）、Pi 运行时、llama.cpp、Skill/MCP、IPC handler。安全基线：contextIsolation 开、nodeIntegration 关、sandbox 开。
- **Channel/Cron 传输**（`src/main/libs/ccConnect*`、`src/main/im/`）：只搬运事件与 cron 触发，不执行 Agent、不持有任务状态。对外渠道仅限微信、企业微信、钉钉、飞书/Lark、QQ、Email，旧 connector 不得重新暴露。
- **Renderer**（`src/renderer/`）：只经 Preload（`window.electron`）访问主进程；非 UI 逻辑放 `src/renderer/services/`。
- **渲染层两项防错**：全局提示只经 `showAppToast` / `showAppError`（`src/renderer/services/toastNotification.ts`、`appToast.ts`），禁止直接 `CustomEvent('app:showToast')`；`src/renderer/services/store.ts` 是 SQLite KV 的 IPC 适配器，Redux 在 `src/renderer/store/`，二者勿混。
- **Artifacts / TS / Skills**：HTML/React 跑隔离 iframe、SVG 经 DOMPurify、Mermaid 严格安全模式（改渲染器不得破坏边界）；`tsconfig.json`（renderer，`@` → `src/renderer/`）与 `electron-tsconfig.json`（主进程 CJS → `dist-electron/`）；`SKILLs/` 是 Pi 内置 skill（`skills.config.json`），不是 IDE 插件 skill。

### 主进程 / Worker 边界

主进程请求/IPC/agent 流路径禁止同步递归扫盘、整文件读/哈希、大 JSON/Markdown 解析、重正则、压缩等 CPU 密集工作，必须放入 `worker_threads`：

- **Worker 要求**：入出参可序列化（尽量传 ArrayBuffer）、隔离可变状态、有界池 ≤2、可取消、限输入/队列、结构化错误；主进程负责路径/结果校验、写操作、用户可见状态与排队/耗时记录。
- **永不进 Worker**：Electron API、SQLite 连接/事务、agent 会话生命周期、工具审批、流排序、密钥、renderer/DOM。

### Cowork、流式与认证

- **流式链路（红线）**：改动 translator / coalescer / `piUiForwarder` / `LiveTextStore` / `streamingMarkdownResponse` / 相关 IPC 前，**必须先读 [docs/architecture/streaming.md](docs/architecture/streaming.md)**。禁止发送端拼全文再 diff、禁止第二层发送端节流、禁止 IPC 常规推送全文快照（守护测试：`tests/streamingGuards.test.ts`）。
- **IPC 入口**：通道常量在 `src/shared/ipc/channels.ts`，Cowork 契约在 `src/shared/ipc/coworkContract.ts`；`cowork:stream:*`（`runState` / `contentPatch` / `runtimeSnapshots` / `uiEvent` / `resync`）承载 Work/Chat，Channel/Cron run 以只读 activity 投影暴露；执行模式 `CoworkExecutionMode`：`auto` / `local`。
- **认证**：社区账号登录在 `src/main/appBootstrap/communityAuth.ts` 与 `src/main/communityAuthSession.ts`，经 `zhiyuan://auth/callback` 换取 token（剩余 <5 分钟刷新）。

### 托管 Python 运行时

- **运行时架构**：独立 Runner 与工作区隔离 venv 细节见 [src/main/pythonRuntime/README.md](src/main/pythonRuntime/README.md)。`python_execute` 与 Python `run_skill_script` 共用 `PythonRuntimeService` 和同一工作区环境；核对 per-Skill `requirementsSha256` 与 v3 delta lock SHA-256，缺失/过期 manifest 直接失败，**禁止 `uv run` 回退**。
- **模型面策略三处必须同步**：`resources/SYSTEM_PROMPT.md`（托管环境与工具节）、`src/main/libs/agentEngine/piPythonEnvGuidelines.ts`（`python-runtime` contribution，用户覆盖系统提示后仍生效）、`src/main/libs/agentEngine/piBashToolGuidelines.ts`（`getPiBashPythonEnvViolation` 拦截在 bash 中直接用 `python` 调 `$SKILLS_ROOT` 脚本并引导改用 `run_skill_script`）。

### 记忆系统

本地 Engram（`vendor/engram-runtime`）+ SQLite 表 `memory_links` / `memory_candidates` / `memory_outbox` / `memory_checkpoints` / `memory_runtime_sessions` / `memory_session_finalizations`。

- **作用域**：`project`（`workspace-` + sha256(cwd)，见 `src/main/workspaceUtils.ts`、`src/shared/memory/constants.ts`）、`personal`（`personal://zhiyuan-agent/user`，写入进候选队列经用户确认生效）、`session`（30 天 TTL）。
- **写入与检查点**：显式 `memory` 工具走确定性 `prepareExplicitUserRequestedMemory`（`src/main/memory/piMemoryTool.ts`，无额外 LLM 抽取）；会话检查点由 agent 经 `session_summary`（`src/main/sessionSummary/tool.ts`）自写，原子落本地表与 outbox 再同步 Engram（每回合窗口抽取已退役）。有文件产出却未写检查点时，**不自动续跑模型或注入纠偏**，只记遗漏指标并以确定性兜底记待审；`skip` 为合法结果。
- **生命周期与投递不变量**：`memory_runtime_sessions` 维护历史归属与当前写入指针（不自行拼接 ID）；单删/批删须在同一 SQLite 事务内写关闭意图、finalize outbox 并删会话；finalize outbox 仅按当前生命周期 intent link 复用，禁止跨生命周期复用或复活归档/删除项。outbox 按 ID 原子领取防重；不确定是否已发送的写入先按稳定 `operation_id` 查 `save-result`，禁止盲目换会话重发；应用退出先停调度再停边车。
- **注入与隔离**：每轮前 `buildProjectMemoryContextSafe`（可选召回总等 ≤500ms、可取消；预算 project/personal/session = 900/250/350 token），按 observation 修订去重并在原生压缩后重建边界。**Chat 不注册记忆/检查点工具或注入记忆指引**（IM/Cron 同 Work）；旧 `MEMORY.md` 仅启动时导入为候选，永不注入 prompt。

### 企业扩展（enterprise/）

完整宿主契约与 Windows 通用安装包规范见 [docs/enterprise-extension.zh-CN.md](docs/enterprise-extension.zh-CN.md)。

- 独立目录结构（`enterprise/src/`），**不适用本仓主渲染器主题与设计体系**；UI bundle 是独立 document。
- 独立命令：`bun run build:enterprise`、`bun run test:enterprise`、`bun run typecheck:enterprise`、`bun run verify:enterprise:bundle`（根 `bun run test` 不覆盖 `enterprise/`）。
- 宿主经 `src/main/enterpriseExtension` 加载 `resources/zhiyuan-enterprise/extension.cjs`（开发覆盖用 `ZHIYUAN_ENTERPRISE_EXTENSION_DEV_PATH`）。企业版 Windows 共用普通版 `scripts/build-windows.cjs` 与 `build-windows-release.yml`（`enterprise-extension: true`，本地 `bun run dist:win:enterprise`），不另建安装器/签名流程，安装包不绑定 AEP 地址且不含 Admin Console bundle。

## 前端设计规则（P0）

适用于全部前端工作，不因改动小、赶时间、委派或使用组件库豁免。

### 事实来源与优先级

- 视觉规范唯一来源：[DESIGN.md](DESIGN.md)（v6.0 Quiet Winter，具体数值只在那里维护）；主界面参考实现与 CSS 标杆：[docs/design/reference/index.html](docs/design/reference/index.html)（不被 renderer 引用，与 DESIGN.md 冲突时以 DESIGN.md 为准）；1280×800 基准截图：[浅色](docs/theme-previews/main-interface-2026-10-22-light.png) / [深色](docs/theme-previews/main-interface-2026-10-22-dark.png)（`bun run preview:doc-screenshots` 再生）。弹窗密度验收对照 [EditProjectDialog.tsx](src/renderer/components/agentSidebar/EditProjectDialog.tsx) 与 DESIGN.md「密度与舒展度」。
- **优先级**：AGENTS.md / DESIGN.md > 参考实现 > 项目 UI skills（`frontend-ui-change-strategy`、`rongxinai-ui-adapter`）> `design-taste-frontend`（仅 landing/营销/品牌页）> `high-end-visual-design`（仅明确需要高级视觉/复杂动效时）> 组件库默认、历史代码、个人审美。规范冲突时明确指出，不得自选较宽松一方。
- **硬红线**：
  - 改 UI 前必读 DESIGN.md 相关章节、参考实现与受影响组件/recipe；「原来就是这么写的」不是理由。
  - 「美化/优化/现代化」不是自由发挥许可：禁止擅自新增色系、字号/圆角/阴影档、毛玻璃、渐变按钮、装饰光晕、悬停上浮/缩放、呼吸动画、嵌套卡片、Hero、导航层级或虚构状态。核心标杆：一屏一重心、品牌蓝只用于可执行主动作（单屏 ≤2 处）、用面与留白分区、明暗成套。
  - 新视觉语义先更新 DESIGN.md 与契约，再实现全部主题；偏离已批准设计须用户明确授权并写入 DESIGN.md（其他 agent 同意或工具默认不算授权）。
  - 禁止绕过验收：不删弱检查项、不关审计、不扩白名单、不加无依据例外、不未经用户验收覆盖基准截图。

### 组件与主题系统

先查再写，禁止自造轮子。用户只能选整套主题 + 浅色/深色/跟随系统，不加其他独立样式/背景设置。主题架构与扩展细节见 [src/renderer/theme/README.md](src/renderer/theme/README.md)。

- **组件选型**：`shadcn/ui`（`src/shared/components/ui/`：页面 tab 用 `PageTabs`、分段/筛选用 `FluidTabs`、删除确认用 `DestructiveConfirmDialog`）；聊天/推理/工具/附件/代码必须用 `ai-elements`（`src/shared/components/ai-elements/`）；图标只用 `lucide-react`（禁止手写 SVG 图标）；顶栏只用 `PageHeader.tsx`（标题不重复）。
- **样式边界**：Button 的 `className` 只许布局类，外观走 variant/size；行级可点区域不用裸 `div onClick`。Tailwind v4（无 `tailwind.config.js`），结构组合用 `className` + `cn()`（`@shared/lib/utils`），优先 shorthand variant（`data-active:`）。
- **主题契约**：`css/themes.css` 只由 `bun run theme:generate` 生成，禁止手改或全局覆盖。**布局归组件，外观归 recipe**——禁止在页面/包装组件/原生控件/运行时 DOM 写局部外观样式或用语义色 utility 绕过 recipe。
- **状态与稳定性**：每个 hook 声明 `COMPONENT_STATES` 全部状态；主题只能填白名单属性，禁止任意选择器、脚本、事件、IPC、CSS 注入、未登记变量与 `!important`；切主题须原位更新，不得重置 React key/草稿/焦点/滚动/选中/弹层，并遵守 `prefers-reduced-motion`。

### 前端工作流程

1. 改前对照 DESIGN.md 与[参考实现](docs/design/reference/index.html)，确认本次涉及的组件、token/recipe 和状态。委派时传递适用规范与验收条件，由委派方验收。
2. 从 DESIGN.md「十、落地检查清单」选择本次改动涉及的项目。渲染和交互用 `bun run web:preview` 验证；涉及真实 IPC、主进程、文件/系统能力、原生窗口或完整业务流程时，用 `bun run electron:dev` 复验受影响路径。
3. 截图、测试、lint 互不替代；纯文档改动只做一致性与链接检查，不宣称 UI 验收。

## 编码规范

- TypeScript，函数组件 + Hooks；2 空格、单引号、分号；组件 `PascalCase`，函数/变量 `camelCase`，Redux slice `*Slice.ts`。
- 禁止 `any`（确需时旁注理由）；第三方类型先查 `node_modules` 声明；禁止内联 `await import()`，一律顶层 import。
- 大范围改动前完整读相关文件；过期依赖类型错误靠升级解决，不降级或删代码绕过；临时脚本写临时文件执行后删除，不在 bash 中嵌多行脚本。
- **文件大小与行数**：
  - CI（`scripts/ci/check-source-line-limit.mjs`）：检查 1000 行源码上限及 `scripts/ci/source-line-baseline.json` 存量 cap（cap 只缩不增，降至 ≤1000 行须移除）。
  - Pre-commit（`.husky/pre-commit` → `scripts/check-new-file-tokens.mjs`）：检查新增文件 5000 token 上限（`ceil(bytes / 4)`），Markdown、锁文件、二进制及生成文件豁免。
- **字符串常量**：判别值、状态码、IPC channel、模式选择器等多处比较的字符串禁止裸字面量，每模块一个 `constants.ts`（`as const` 对象 + 同名联合类型，范例 `src/scheduledTask/constants.ts`）。所有 `ipcMain.handle()` / `ipcRenderer.invoke()` 必须引用 `IpcChannel` 常量。外部平台透传标识、单点错误/日志文本、Tailwind/React UI 字符串豁免。
- **日志**：`src/main/logger.ts` 接管主进程 `console.*`，直接用 `console`，禁止另引日志库。级别：`error` 不可恢复、`warn` 可恢复/降级、`log` 关键生命周期、`debug` 细节。格式：`[ModuleName]` + 纯英文自然语句、一行一事、error/warn 带可追踪 ID、error 对象放最后参数；高频路径禁逐 tick info，不写函数入口日志。
- **i18n**：用户可见字符串一律走 `t()`（renderer：`src/renderer/services/i18n.ts`；main：`src/main/i18n.ts`），新键 zh/en 齐全（不确定先标 `// TODO: translate`）；仅 DevTools/日志可见豁免。
- **依赖**：必要时才新增并精确锁版本（`bun install`）；`bun.lock` 变更视同代码评审；含原生模块变更后跑 `bun run rebuild:electron-native`。

## 测试与验证

- 按 Ponytail 选择足以验证本次改动的检查；修改 token/recipe/生成器后跑 `bun run theme:generate`。
- **单测约定**：与源码同目录、只用 `.test.ts`、`import { test, expect } from 'vitest'`；避免 import Electron-only API；新建/修改的测试必须跑到通过。
- **Provider 回放（aimock，CI 门禁）**：`tests/aimockLongTaskReplay.test.ts` 用 `tests/replay/generated/aimock-longtask/` 回放完整 Pi adapter 栈 32 文档长任务（语义匹配 turnIndex/工具轮次，产物验收拦截发散）。重录：`AB_LONGTASK=record AB_PROVIDER=aimock AB_LONGTASK_MODEL=<模型> AB_LONGTASK_UPSTREAM=<网关> AB_LONGTASK_UPSTREAM_API_KEY=<token> bunx vitest run tests/abLongTask.harness.test.ts`（含 `tests/replay/aimockProvider.ts`）。旧 seq+hash 磁带（`tests/replay/tapes/`）与 `tests/piLongTaskReplay.test.ts` 已 skip，仅供 `AB_LONGTASK=replay-sequential` 排障。
- **混沌测试**：`tests/aimockChaos.test.ts` 经 `tests/replay/adapterBench.ts` 注入 429、断流、流终止符丢失、未知工具、非法工具参数，验证重试与容错。

## Git、PR 与协作

多 agent 可能并行共用工作区：

- 只提交本会话改动：`git add <显式路径>`，禁止 `git add -A` / `.`；提交前 `git status` 核对。
- 禁止 `git reset --hard`、`git checkout .`、`git clean -fd`、`git commit --no-verify`、`git push --force`。
- `git stash` 必带 `-m` 并尽快 pop；冲突只解自己改过的文件，否则中止问用户。
- 改高频共享文件（`AGENTS.md`、`package.json`、`src/shared/ipc/channels.ts` 等）前先 `git fetch origin main` 对齐基线。
- 评审 PR 用 `gh pr view` / `gh pr diff` / `gh api`，不 checkout 他人分支；报缺陷前对照 HEAD 验证根因，不确定按「疑似」上报。
- **维护本文件**：只保留跨模块红线与指向专项文档（`DESIGN.md`、`docs/`、`DEVOPS.md`、`README.md`）的指针，不抄正文、不把单次 bugfix 实现细节追加进 `AGENTS.md`（细节放专项单测或模块文档）；删改路径或脚本时顺手 grep 更新引用，写命令/门禁说明前先核对 `package.json` 与 `.github/workflows/`。
- **提交与 PR**：Conventional Commits（全英文 `type(scope): summary`，小写祈使 ≤72 字符无句号，body 写 why，破坏性加 `!` + `BREAKING CHANGE:`，每个 issue 写 `closes #N`，无 emoji/客套话）。PR 三段说明、bug fix 要素、review 与合并规则遵循 [DEVOPS.md](DEVOPS.md)；本仓补充：说明适用的 Electron 行为变化（IPC/存储/窗口），UI 变更记录适用的设计依据、验收结果、获准偏离及未验证项和原因，有未通过的设计项或缺必要验收时不得建议合并。
- **CI 与发布**：日常必需检查仅 `ci-gate`（lint、typecheck、build、四片单测），重检查统一在发布前手动 `release-preflight.yml`，发版与分支保护细节见 [DEVOPS.md](DEVOPS.md) 与 [RELEASING.md](RELEASING.md)。
- **项目管理**：使用 [知远数字员工平台](https://github.com/orgs/rongxinzy/projects/2)（团队 `opensource`），需求/缺陷/PR 统一入 Project 并互链，不另建台账。
- **沟通**：回答简洁直接；提问先答再动手；回应评审先明示同意/不同意再说明改动；解释非平凡设计按「问题 → 例子 → 方案 → 为何必须」。
