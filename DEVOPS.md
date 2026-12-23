# 轻量 DevOps 规范

本仓采用知远跨仓协作规范。完整说明：[统一 DevOps 规范](https://github.com/rongxinzy/zhiyuan-docs/blob/main/guides/devops.md)。本文件提供离线可用的最小规则；本仓已有安全、设计、契约和发布检查继续执行。

- 变更通过 PR 合入默认分支，一份 PR 聚焦一个问题。
- 标题使用 `type(scope): summary`，scope 可省；英文、小写动词开头，尽量不超过 72 字符。类型使用 feat/fix/docs/refactor/test/perf/build/ci/chore/revert；破坏兼容用 `!` 并说明影响。
- PR 说明必填：改了什么、为什么、实际验证及结果。通常三段即可，中文或英文均可；未运行或阻塞项明确写出。
- bug fix 说明触发条件、原行为、原因和修复后行为；可重复行为缺陷优先加回归测试，不能合理自动化时说明原因与手工验证。小修复不强制开 issue。
- 默认分支不要求正式 GitHub approval；`ci-gate` 通过后作者或 agent 可自行 squash 合并。独立 AI 可辅助审查；权限/密钥、不可逆迁移或删除、生产发布策略等高影响变更建议维护者确认。
- AI review 在 PR 记录 reviewer、提交 SHA、结论和未解决事项；权限/密钥、不可逆迁移或删除、生产发布策略等高影响变更需维护者确认。
- CI、门禁脚本及触发配置变更需维护者检查 diff 与适用工作流是否一致；绿色 CI 不能替代这项 review。
- 核心模型、错误处理与流式路径（`src/main/magpie/**`、`src/main/libs/agentEngine/**`、`src/common/coworkError*.ts`、`tests/modelChain*.test.ts`、`tests/streamingGuards.test.ts`）：保持零人工 approval 与 `Auto Merge` 的高速 Agent 自治迭代，质量由 `ci-gate` 全自动机器门禁兜底——编译期 SSOT（`COWORK_ERROR_SPECS` / `coworkErrorI18n`）、AST lint 门禁（`check-error-ssot`、`check-contract-ratchet`）、零 mock 的真实 Pi 协议契约矩阵（`tests/modelChain*.test.ts`）、定向变异测试（`test:model-chain-mutations`）及 TLA+ 形式化模型检验（`tests/formal/*.tla`）；CI 机械阻断删除/弱化受保护契约测试、跳过用例或在模型链路契约测试中引入 `vi.mock`。
- 合并前相关检查及现有必需 CI 通过、阻断意见已处理、说明与最终 diff 一致；默认 squash，已有合并策略优先。新增实质修改后复核相关变化。
- 跨仓变更链接依赖 PR，并在需要时说明兼容和发布顺序。合并、构建、部署、业务验收分别记录，不能相互代替。
- 紧急生产修复保留 PR、最小验证与回滚说明，通过必需 CI 后合并；下一工作日补充完整验证，不绕过分支保护和安全/发布门。

日常 CI 统一必需项为 `ci-gate`，仅汇总同一运行的 lint、typecheck、生产打包校验（`build:vite` + 运行时依赖校验）与四片单测，任何失败、取消或跳过均不能通过。适用于 `main` 与 `release/**` 的所有功能、文档、依赖及 CI 改动，不再通过路径匹配自动触发重检查。同一 PR 的新提交会取消旧 CI。`.github/devops-ci.json` 仅登记这条日常工作流。

重检查全部移至发布前 `release-preflight.yml`。发布前需在受信任的 `main` 或 `release/**` 分支手动执行完整预检，`source-ref` 指向待发布源 SHA，`include-packaging=true`。预检解析一次源 commit，所有类型、完整测试、构建、企业、运行时、浏览器、内存与安装检查均绑定它；`preflight-gate` 不接受必选 job 的跳过或失败，成功后生成绑定源 SHA、workflow run 与 attempt 的 attestation。tag 发布不再自动运行预检，而是校验该源 SHA 的最新日常 CI 与已完成的预检证明；证明缺失、无效或被更新失败记录阻断时不能进入平台构建。通过证明校验与 release typecheck 后，平台构建及本轮签名安装验收才启动；发布等待所有平台通过后一次切换完整清单。缓存仍须校验完整性和实际可运行性。全平台构建及堆分析不再定时启动。

默认分支保护：须经 PR、不要求 approval（0）、不要求解决评审讨论、必需检查仅 `ci-gate`、禁止强推与删除。套餐不支持的私有仓只能运行 CI，保护需升级后应用，不能宣称已强制。
