# Zhiyuan 企业扩展宿主

[English](enterprise-extension.md)

Zhiyuan 社区构建与闭源企业模块分别保存在独立仓库。公开应用只从固定制品位置加载可选、版本化的主进程扩展，不包含 AEP 地址、租户配置、客户策略或私有实现代码。

## API v1

企业构建将独立 CommonJS bundle 放置在：

```text
resources/zhiyuan-enterprise/extension.cjs
```

Bundle 导出 `createZhiyuanEnterpriseExtension`。返回对象声明 `apiVersion: 1`、稳定的小写 ID，以及异步 `initialize` 和 `dispose` 生命周期方法。初始化会收到冻结的上下文，其中只包含 Zhiyuan 版本、运行平台、是否已打包、资源目录和用户数据目录。

社区安装包不包含该资源，因此会继续正常启动。已打包应用永远不接受环境变量控制的模块路径；只有开发构建可以通过 `ZHIYUAN_ENTERPRISE_EXTENSION_DEV_PATH` 指定绝对 bundle 路径。

如果扩展文件存在但无效或版本不兼容，应用会关闭启动门，不能带病继续初始化。退出时宿主只调用一次 `dispose`，使私有服务可以在应用数据库关闭前停止轮询并释放本地状态。

## 构建边界

私有仓库负责扩展 bundle、企业测试与发布清单，并必须锁定准确的 Zhiyuan tag 与 commit。企业构建不能覆盖 `src/` 文件、不能在打包时修改公开应用源码，也不能依赖未版本化分支。

API v1 有意只开放生命周期和非敏感宿主上下文。认证 IPC、托管模型投影、Skill 收敛和管控事件操作必须作为明确的版本化能力逐步加入，不能直接导入 Renderer 状态或应用私有内部模块。

### 会话能力 v1

API v1 上下文提供可选、独立版本化的 `capabilities.session` 对象。企业扩展可以注册一个密码会话 provider，并必须在退出时注销。社区构建保留相同的固定 Renderer 接口，但未注册 provider 时只返回 `UNAVAILABLE`。

Preload 桥只允许 `snapshot`、`login`、`changePassword` 和 `logout`。主进程会复制并校验有长度边界的输入字段、规范化身份快照、禁止返回任何 token，并在进入 Renderer 前将 provider 异常替换为通用错误。该桥不开放任意扩展方法或任意 IPC channel 名称。

### 设置页与受管供应商能力 v1

企业扩展可以使用稳定 ID 注册多个设置页。Zhiyuan 会把每个页面渲染为设置侧边栏中的独立入口，因此企业账户和企业模型即使复用同一个 Renderer bundle，也保持为两个同级目的地。

`capabilities.managedProvider` 只接受一个受管配置源。配置源必须使用现有 `custom_` 供应商命名空间，并返回公开应用标准的 `ProviderConfig`。宿主把该配置同步到 `app_config.providers`，模型选择、OpenAI 兼容传输、能力判断、reasoning 兼容和 Pi runtime 均复用用户自建自定义供应商的同一条代码路径。独占配置源会隐藏可编辑供应商和本地推理入口，但不会建立第二套模型运行时。

## 企业版 Windows 通用安装包

本仓库的 `Build Zhiyuan Enterprise Windows package (manual)` 入口校验 `version`（例如 `v1.0.0`）和可从 main 到达的 `source_ref` 后，以 `enterprise-extension: true` 调用普通版 `build-windows-release.yml`，无需填写 AEP 地址。两版共用运行时准备、Certum 签名、Velopack 打包流水线和签名/产物验收；企业选项额外构建 `enterprise/`，经 `scripts/packaging/product-identity.ts` 切换独立产品标识（`ZhiYuanEnterprise.exe`），省略在线 VC++ 引导并同时产出离线 `Setup.exe` 与 `.msi`。本地 `bun run dist:win:enterprise` 与普通版离线/签名构建共用 `scripts/build-windows.cjs`。首次构建需先准备锁定的 Go 工具链、执行 `bun run magpie:build -- --target win32-x64`，并安装 .NET 8 SDK 与 `vpk 1.3.39-g8d2844f`。

AEP 服务端地址在企业版客户端登录页填写，可在退出登录后随时修改。地址通过主进程校验后原子保存到企业版 `userData/zhiyuan-enterprise/connection.json`，退出、重启和升级后保留，并在登录页自动回填；即使服务器暂时离线也会保存合法地址。密码不写入该配置，刷新令牌通过系统加密存储并按服务端地址隔离。分离部署的 Agent 控制地址由服务元数据发现并保存，切换服务端时重新发现，不沿用上一个部署的地址。安装包内的配置没有默认服务端地址。

旧 `Sign Zhiyuan Enterprise Windows package` 入口仍校验私有仓库未签名构建的 run ID 与版本，随后复用上述通用安装包流程。该来源 commit 仅作为交接溯源；客户端源码使用触发签名时本仓库的精确 main commit，不再重建私有仓库中的旧客户端，也不再接受打包时注入地址。

共用验收 action（`.github/actions/verify-windows-package`）在上传前校验 Certum 公钥指纹与时间戳、`app-manifest.json`、Velopack feed SHA-256 及 `SHA256SUMS.txt`，企业版另运行 `enterprise/scripts/verify-electron-package.mjs`、`verify-electron-rc.mjs` 与 `verify-release-artifacts.mjs`。签名后的 `Setup.exe`、`.msi`、`SHA256SUMS.txt` 和验收记录作为 Actions artifact 保留 14 天。签名使用本仓库 `release` 环境既有的 Certum 凭据。
