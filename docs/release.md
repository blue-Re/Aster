# 发布手册（打包 / 签名 / 公证 / 更新源）

## 1. 前置

- Node >= 24、pnpm 11（仓库 `packageManager` 已固定）。
- 先跑通：`pnpm install` → `pnpm test` → `pnpm build`。
- 版本号同时存在于：根 `package.json`、`apps/*/package.json`、`packages/*/package.json`、`packages/contracts/src/index.ts` 的 `HARNESS_VERSION`、`CHANGELOG.md`、`docs/releases/<version>.md`；保持一致后再打包。

## 2. 构建命令

```bash
pnpm build                 # contracts / db / gateway(tsc + esbuild bundle) / web
pnpm package:mac           # macOS dmg + zip，arm64 与 x64 都构建（electron-builder）
pnpm --filter @agent-harness/desktop package:mac:arm64
pnpm --filter @agent-harness/desktop package:mac:x64
pnpm package:win           # Windows NSIS x64（需在 Windows 构建机 / CI 上执行）
pnpm --filter @agent-harness/desktop package:dir   # 仅解包目录，调试用
```

产物在 `apps/desktop/release/`：

- `Glass Harness-<version>-arm64.dmg` / `Glass Harness-<version>-arm64-mac.zip`（及 x64 同名产物）
- `*.blockmap`（增量更新用）
- `latest-mac.yml`（自动更新元数据；Windows 为 `latest.yml`）
- `mac-arm64/Glass Harness.app`、`mac/Glass Harness.app`

`.app/Contents/Resources` 内应包含：`app.asar`、`app-update.yml`、`web/dist/`、`gateway/bundle.mjs`。

## 3. macOS 签名与公证

electron-builder 通过环境变量读取签名与公证凭据，**不需要把证书写进仓库**：

```bash
# 方式 A：Developer ID Application 证书（.p12）
export CSC_LINK=/path/to/cert.p12
export CSC_KEY_PASSWORD='<p12 密码>'
# 方式 B：App Store Connect API Key（可选，替代 CSC_LINK）
# export CSC_KEYCHAIN=... / CSC_NAME="Developer ID Application: ..."

# 公证（Apple ID 方式）
export APPLE_ID='apple-id@example.com'
export APPLE_APP_SPECIFIC_PASSWORD='xxxx-xxxx-xxxx-xxxx'
export APPLE_TEAM_ID='XXXXXXXXXX'

pnpm package:mac
```

- 配置了上述环境变量后，electron-builder 会对 `.app` 做 hardened runtime 签名并自动提交公证；`build/entitlements.mac.plist` 提供 JIT / 未签名可执行内存 / 库校验豁免。
- 没有证书时（本地调试）可显式跳过签名：`CSC_IDENTITY_AUTO_DISCOVERY=false pnpm package:mac`，产物不可分发给外部用户。
- 公证完成后用 `xcrun stapler validate "apps/desktop/release/mac-arm64/Glass Harness.app"` 与 `spctl -a -vv` 验证。

## 4. Windows 构建

- 在 Windows 构建机（或 GitHub Actions `windows-latest`）执行 `pnpm install && pnpm build && pnpm package:win`。
- 安装包为 NSIS x64，产物见 `apps/desktop/release/*.exe`、`latest.yml`。
- 尚未在本仓库的 macOS 机器上验证过 Windows 产物；首次在 Windows 上构建时请确认：内置 gateway `bundle.mjs` 的 `utilityProcess.fork`、`node:sqlite` 的可用性（Electron 45 自带 Node 24 运行时），以及 `HARNESS_DATA_DIR` 指向 `app.getPath('userData')`。

## 5. 自动更新源

- 默认 publish 地址在 `apps/desktop/package.json` → `build.publish[0].url`（占位符 `https://updates.glass-harness.dev/desktop`），打包后会写入应用内 `app-update.yml`。
- 部署自己的更新源（generic 协议）时，把以下文件放到同一个目录（或替换 package.json 里的 url）：
  - `latest-mac.yml` + 全部 `*.zip` / `*.blockmap`（macOS 更新实际下载 zip）
  - `latest.yml` + `*.exe` / `*.blockmap`（Windows）
- 临时覆盖更新源：设置 `HARNESS_UPDATE_URL=https://your-host/path` 启动应用即可（主进程会用 `autoUpdater.setFeedURL` 覆盖）。
- 升级回归步骤：安装旧版本 → 发布新版本元数据 → 旧版本「设置 → 通用 → 检查更新」→ 下载 → 重启并安装 → 确认版本号与 `latest-mac.yml` 一致。

## 6. 发布检查单

- [ ] `pnpm test` 全部通过、`pnpm build` 通过、lint 通过
- [ ] 版本号 & `HARNESS_VERSION` 一致，`CHANGELOG.md` 与 `docs/releases/<version>.md` 已写
- [ ] （正式版）签名 / 公证成功；`spctl` 校验通过
- [ ] 安装包在干净机器上安装 → 引导 → 首次对话 → 工作区工具调用 → 自动更新检查通过
- [ ] 启动耗时、崩溃率记录（设置 → 通用 → 诊断与反馈）
- [ ] 上传产物与 `latest*.yml` 到更新源，并保留上一版本用于回滚（更新源只保留最新两个版本）
