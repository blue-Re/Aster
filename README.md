<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/aster-logo-dark.svg" />
    <img src="assets/brand/aster-logo-light.svg" alt="Aster" width="360" />
  </picture>
</p>

# Aster

一个本地优先的桌面 Agent 工作台：流式多轮对话、工具调用循环、上下文预算与自动摘要压缩、记忆提炼与召回、知识库检索，全部运行在一个 Node 进程里，数据落在本机 SQLite。

## 当前能力（v1.2）

- **真实的多轮对话**：会话（Conversation）→ 消息（Message）→ 运行（Run）三级模型；模型能看到完整历史，包括此前轮次的工具调用与结果。
- **流式输出**：网关通过 SSE 逐 token 推送，Web 端流式渲染 Markdown（自有安全渲染器），支持中途停止（取消运行并保存已生成的部分）。
- **上下文管理**：按模型的上下文窗口为系统提示词、记忆、知识库、工具定义和历史消息分配 token 预算；历史超预算时自动把早期消息压缩成滚动摘要（模型摘要，失败时降级截断）；工具结果过长时裁剪，工具循环中途仍有预算保护（先打桩旧工具结果、再整组丢弃，保持 tool_call 配对完整）。
- **工具循环**：OpenAI-compatible function calling；参数 JSON Schema 校验、超时、取消传播；内置 calculator / current_time，以及工作区 / 编码工具：`inspect_project` `list_dir` `glob` `grep` `read_file` `write_file` `edit_file` `apply_patch` `read_image` `run_command` `ssh_exec` `git_status` `git_diff` `web_search` `web_fetch` `ask_user_question` `todo_write` `load_skill` `run_subagent`，以及桌面操控 `computer`。
- **编码闭环（v1.1）**：内置「编码工程师」助手与编码助手预设；先 `inspect_project` 识别语言、脚本、技术栈与 Git 状态，再读代码、改文件、跑检查、看 `git_diff`，改动仍可从对话回滚；欢迎页提供工作区实现 / 修复测试 / 重构模板。
- **Computer Use**：对话驱动 `computer` 工具完成看屏、列应用、打开应用 / URL、点击、拖拽、滚动、输入文本和按键；vision 模型可接收本地截图并继续看屏确认。只读拒绝、每步询问逐次审批且不可永久放行、自动模式直接执行。macOS 已实测，需要辅助功能与屏幕录制权限；Windows 已加入 PowerShell / Win32 适配层，**代码完成，需在 Windows 真机复验**，普通桌面无需辅助功能授权，但锁屏和 UAC 提权窗口受系统保护。
- **远程执行（SSH，v1.2）**：新增 `ssh_exec` 工具，复用系统 OpenSSH、`~/.ssh/config`、密钥文件和 ssh-agent，以非交互方式执行远端命令；带连接/总超时、取消、输出截断、可读错误与高风险审批，不在对话中索取密码。
- **MCP 客户端**：stdio 与 Streamable HTTP 双传输（自实现 JSON-RPC，不引入 SDK）；MCP 服务配置 / 启停 / 状态 / 测试 / 刷新、资源读取；启用服务端的工具以 `mcp__<server>__<tool>` 自动进入模型工具列表，复用只读 / 每步询问 / 自动权限策略。
- **技能（Skills）**：扫描用户级 `<dataDir>/skills` 与项目级 `.aster/skills`（兼容旧 `.agent-harness/skills`）、`.claude/skills` 下的 `SKILL.md`；启停开关；系统提示只列目录，模型调用 `load_skill` 按需加载完整指令。
- **斜杠命令**：`/new` `/compact` `/plan` `/model` `/agent` `/clear` + 自定义命令（`$ARGUMENTS` / `$1…$9` 模板），输入 `/` 弹出命令面板。
- **规则与工程规范**：`AGENTS.md`（用户级 + 项目级）与 `rules/*.md` 自动注入系统提示；项目规则优先。编码类助手额外注入工程基线（跟随既有命名、减少无关改动、执行项目验证），规则页可一键插入项目编码规范模板。
- **子 agent**：`run_subagent` 并行委派 1–4 个独立上下文子任务（只读工具白名单、禁止递归），子 run 独立落库并回传结论，不污染主会话。
- **自动化**：手动 / 固定间隔 / 每天定时任务；后台调度器新建独立会话执行并记录；设置 → 自动化。
- **评测、回放与运行体检**：金标准用例 + 断言（contains / not_contains / regex / tool_used / tool_not_used）、逐用例报告导出、历史 run 一键回放对比；`pnpm eval -- --suite <套件>` CLI；评测页新增最近运行成功率、P50/P95、平均工具步骤、失败分类与 SSH / Computer Use / 模型 / 知识库能力状态。
- **插件**：内置精选插件目录（代码审查工具箱 / 周报与复盘 / 会议纪要 / 发布说明助手）+ 插件包（`aster-plugin` JSON）导入 / 导出（技能 + 自定义命令）；设置 → 扩展 → 插件。
- **示例任务库 & Onboarding 2.0**：11 个中英双语模板（写作 / 编程 / 分析 / 自动化），欢迎页分类筛选 + 一键填入；引导完成页可直接从示例任务开始。
- **主题与语言**：深色 / 浅色 / 跟随系统；简体中文 / English（核心界面文案，设置 → 通用切换）。
- **分发与自动更新**：electron-builder 产出 macOS dmg + zip（arm64 / x64）、Windows NSIS x64 配置；`electron-updater` 检查更新 / 下载进度 / 重启安装（设置 → 通用 → 版本与更新）；`latest-mac.yml` 更新元数据；签名与公证走环境变量（见 `docs/release.md`）。
- **诊断与反馈**：本地诊断快照（启动耗时 / 内存 / 日志目录）、opt-in 本地诊断记录（不上传）、复制诊断信息、反馈入口。
- **工作区**：每个对话可绑定一个本地目录（目录浏览器 + 最近工作区）；文件树 / 过滤 / 预览 / Git 分支与变更；路径边界 + 符号链接检查，越界需审批。
- **权限与审批**：只读 / 每步询问 / 自动 三种权限模式；macOS `sandbox-exec` 限制命令写入范围；写文件与命令执行前弹出审批卡（允许一次 / 本会话 / 本工作区 / 始终允许 / 拒绝）；危险命令强制确认；审批记录写入 run trace。
- **改动与回滚**：每次写文件记录 before/after 与 unified diff；文件面板支持 Git 分支 / 变更 / 新建工作树 / 「在文件夹中显示」；变更文件汇总条 + 一键回滚（逐字节恢复）；run trace 可导出 Markdown / JSON。
- **计划与任务**：计划模式（只出计划不调用工具 → 「按计划执行」）；`todo_write` 任务清单；`ask_user_question` 向用户提问；`@` 引用文件 / 目录 / 会话；手动压缩上下文（compact）。
- **记忆 v2**：每轮对话自动学习值得长期保留的偏好/身份/工作上下文/长期要求，无需“记住”等固定口令；模型自然语言提炼 + 规则补充，容错中文/非规范 key，过滤一次性任务与敏感信息；召回结合当前输入、最近对话与核心记忆优先级，不再只靠字面关键词命中；注入上下文受 token 预算约束，记忆页可检查、编辑、搜索、归档。
- **知识库**：资料上传或粘贴后由 **Gateway 服务端自动解析、切块和索引**，客户端不要求用户选择切片算法；默认 BM25 中文检索，可选 Embedding 混合检索。
- **模型接入（本地 + 云端）**：任何 OpenAI-compatible 服务（Ollama、LM Studio、llama.cpp、vLLM、DeepSeek、OpenAI、OpenRouter、硅基流动等）。服务商预设、自定义配置、模型能力标签（tools / vision / reasoning / embedding）、一键连接测试、云端 `/models` 拉取；Ollama 发现会读取 `thinking.values`，自动映射 reasoning / vision 能力并按模型实际支持生成推理档位（例如开关型或低 / 中 / 高档）；对话内可切换本机 / 云端模型，并按对话设置推理强度。模型返回的 `reasoning` / `reasoning_content` 会实时显示并保存在运行轨迹、Markdown / JSON trace 中。
- **密钥安全**：云端 API Key 通过 Electron `safeStorage`（OS Keychain）加密保存，或引用环境变量（`apiKeyEnv`）；数据库与日志不落明文。
- **产品化体验**：对话优先工作台（会话分组 / 搜索（标题 + 内容）/ 置顶 / 归档 / 重命名）、重新生成 / 编辑后重发 / 失败重试、上下文小环、运行详情折叠、首次启动引导、`⌘K` 命令面板；设置页收敛为「模型 / 助手 / 自动化 / 通用 / 高级」，默认只展示用户需要决定的内容，技术参数和开发者工具清单按需展开；单会话导出 Markdown / JSON、本地备份、数据目录设置、重置数据。
- **记忆 v3**：记忆全局保存在本机、不绑定模型，切换模型仍共享同一份记忆；作用域（全局 / 工作区 / 助手）多范围召回与筛选、单对话自动记忆开关、来源对话链接、近重复检测 + 一键清理、可选的手动补充 / 导出 / 导入、云端模型隐私开关；多语言提炼与 Unicode 多脚本分词，配置全局 Embedding 后支持跨语言语义召回；无字面关键词时核心记忆仍会注入上下文。
- **知识库 v2**：文件上传（md / txt / html / json / csv / pdf / docx，可拖拽）、URL 导入、索引状态与重试、Embedding 接入（OpenAI-compatible / Ollama）、BM25 + 向量混合检索、引用 `[n]` 溯源、按助手 / 会话挂载；v1.2 把“切分/权重/chunks”等实现术语收进高级设置并改用“知识片段 / 智能检索 / 重建索引”等用户语言。
- **上下文管理**：上下文详情浮层（各类 token 占比）、当前摘要查看、手动压缩、对话级窗口覆盖（快捷 32K / 128K / 256K / 1M 与 1,024–2,000,000 自定义，新对话发送前即可生效并随会话保存）、云端记忆/知识开关、`@kb:` / `@memory:` 引用。
- **知识与记忆导航**：侧栏拆分为「知识库」与「记忆」两个明确入口，统一落在「知识与记忆」页面，替代泛化的「资料」命名。
- **持久化**：Node 内置 `node:sqlite`（WAL），进程内版本化迁移，首次启动自动种子数据；重启不丢。
- **桌面端**：Electron 打包运行时用 `utilityProcess` 托管内置 gateway（动态端口 + 健康检查 + 日志），preload 注入 API 地址；单实例锁。
- **测试**：`node --test` 单元测试（tokenizer / BM25 / 切块 / 计算器 / 上下文装配 / 记忆规则 / 路径边界 / 工具策略 / diff+patch）+ 假 OpenAI-compatible 服务器的端到端集成测试（多轮、工具、记忆、压缩、取消、故障、工作区读→改→跑→审批→回滚、只读拒写、todo / ask_user_question、1M 上下文与推理强度透传；四期新增 MCP stdio / HTTP、Skills、自定义命令、规则、子 agent、自动化、评测 / 回放、插件安装 / 导入导出；v1.1 新增 Coding 工具、Computer Use 权限 / 坐标 / 截图 / 视觉回传、编码闭环与回滚），网关 69 个；Web Markdown 渲染另有 4 个回归测试（含粗体递归与流式前缀）。

## 启动

要求 Node >= 24（使用内置 `node:sqlite`）。

```bash
cd aster
pnpm install
pnpm dev          # gateway + web + electron 一起启动
```

首次打开默认模型指向本机 Ollama 的 `qwen2.5:3b`（`http://127.0.0.1:11434/v1`）。在「设置 → 模型」可以添加任何 OpenAI-compatible 服务；Ollama 在线时会自动发现本机模型并读取真实上下文长度。要让它真正操作文件，在对话顶部「选择工作区」指向一个本地目录，并在「设置 → 助手」里启用需要的工具；写代码可直接选内置「编码工程师」。电脑操控需在助手中启用 `computer`：macOS 按提示授予辅助功能 / 屏幕录制权限，Windows 走 PowerShell / Win32 适配层（需真机验证）；视觉模型才能理解截图。远程执行需启用 `ssh_exec`，并提前配置 SSH 密钥或 ssh-agent。

数据默认保存在 `~/.aster/harness.db`（可用 `ASTER_DATA_DIR` 覆盖；打包后的桌面端使用系统应用数据目录）。

常用命令：

```bash
pnpm dev                # 开发：gateway(4000) + web(5173) + electron
pnpm build              # 构建 contracts/db/gateway(bundle)/web
pnpm test               # 编译并运行网关全部测试
pnpm eval -- --list     # 列出评测套件；pnpm eval -- --suite <套件> [--out report.md] 重复执行评测
pnpm package            # 构建并打包当前平台（electron-builder）
pnpm package:mac        # macOS dmg + zip（arm64 与 x64）
pnpm package:win        # Windows NSIS x64（可在 macOS 交叉构建，建议在 Windows 真机复验）
```

只跑后端：

```bash
pnpm build:packages
pnpm dev:gateway        # http://127.0.0.1:4000/api/health
```

## 目录

```text
apps/gateway         Koa 2 网关：Agent 运行时、上下文管理、记忆、检索、SSE API
apps/web             React 工作台：对话 / 知识与记忆（知识库 · 记忆）/ 评测 / 设置（模型 · 助手 · 工具 · 扩展 · 自动化 · 数据与备份）
apps/desktop         Electron 主进程与 preload（打包时托管 gateway）
packages/contracts   前后端共享的 Zod 合约与流式事件类型
packages/db          node:sqlite 封装、schema 迁移（v1–v12）与种子数据
docs                 架构说明、产品路线图、发布手册、发布说明、商业化方案、静态文档站（docs/site/index.html）
```

## 关键 API

- `POST /api/conversations/:id/messages` → SSE：`run_started`、`context`、`message_delta`、`tool_call`、`tool_result`、`usage`、`memory`、`done`、`error`
- `POST /api/runs/:id/cancel` 取消运行
- `GET/POST/PATCH/DELETE /api/memories`、`/api/knowledge-bases`、`/api/models`、`/api/agents`、`/api/conversations` 等资源化接口
- `GET /api/health` 运行时状态（版本、存储位置、Ollama 探测、数据统计）；`GET /api/diagnostics/overview` 能力状态与最近运行质量
- `POST /api/models/test`、`POST /api/models/discover-remote`、`PUT/DELETE /api/models/:id/secret` 模型连接测试 / 发现 / 密钥；连接失败返回稳定类别（auth / rate_limit / timeout / protocol 等）与重试提示
- `POST /api/conversations/:id/messages/:messageId/rerun` 重新生成 / 编辑后重发 / 重试
- `GET /api/conversations?q=` 会话搜索（标题 + 内容）；`GET /api/conversations/:id/export?format=markdown|json` 导出
- `POST /api/backup`、`GET /api/backups`、`POST /api/reset`、`GET/PUT /api/settings/data-dir` 备份 / 重置 / 数据目录
- `GET/POST/DELETE /api/workspaces`、`GET /api/workspaces/:id/tree|file|git`、`GET /api/fs/list` 工作区与文件浏览
- `POST /api/runs/:id/approvals/:approvalId`、`POST /api/runs/:id/questions/:questionId` 审批 / 回答问题
- `POST /api/runs/:id/rollback`、`GET /api/runs/:id/export?format=markdown|json` 回滚 / 导出 trace
- `POST /api/runs/:id/replay` 回放历史 run；`/api/eval-suites`、`/api/eval-cases`、`/api/eval-runs` 评测套件 / 用例 / 运行与报告
- `/api/mcp-servers`（含 `/test`、`/:id/refresh`、`/:id/resources`、`/:id/resources/read`）、`/api/skills`、`/api/commands`、`/api/rules` 四期扩展
- `/api/computer/status`、`/api/computer/screenshots/:file`：Computer Use 权限诊断与本地截图预览
- `/api/automations`（含 `/:id/run`、`/:id/runs`）自动化任务；`POST /api/conversations/:id/clear` 清空会话历史
- `POST /api/conversations/:id/compact` 手动压缩上下文

更细的运行时设计见 [docs/architecture.md](docs/architecture.md)。

产品迭代与一期验收记录见 [docs/product-roadmap.md](docs/product-roadmap.md)；v1.2 产品迭代设计见 [docs/product-iteration-v2.md](docs/product-iteration-v2.md)；记忆与知识库设计见 [docs/memory-knowledge-design.md](docs/memory-knowledge-design.md)；版本变更见 [CHANGELOG.md](CHANGELOG.md)。

## 品牌与图标

- 品牌名：**Aster**（星；本地优先的 Agent 工作台）
- 主色：暖琥珀 `#E3A869` / 深墨玻璃 `#151821`
- 源文件：`assets/brand/aster-mark.svg`、`aster-logo-dark.svg`、`aster-logo-light.svg`
- 桌面图标：`apps/desktop/build/icon.icns`（macOS）、`apps/desktop/build/icon.ico`（Windows 7 档尺寸）、`apps/desktop/build/icon.png`（1024）
- 网页图标：`apps/web/public/favicon.*`、`apple-touch-icon.png`
- 详细规范：`assets/brand/README.md`
- 重新生成（macOS 自带 `sips` / `iconutil`）：`pnpm brand:build`

## 发布与文档

- 发布手册（打包 / 签名 / 公证 / 更新源）：`docs/release.md`
- 发布说明：`docs/releases/v1.0.0.md`
- 产品路线图（一至六期进度）：`docs/product-roadmap.md`
- 商业化方案（待拍板）：`docs/business-model.md`
- 静态文档站：`docs/site/index.html`
- 更新日志：`CHANGELOG.md`
