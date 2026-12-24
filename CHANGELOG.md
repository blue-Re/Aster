# Changelog

## 未发布 — v1.2 可信执行与能力边界

### 新增

- **本地模型推理能力适配**：Ollama 模型发现会读取 `/api/show` 的 `thinking.values`，把 `thinking → reasoning`、`vision → vision` 自动写入能力标签，并持久化每个模型实际支持的推理档位（`none / on / low / medium / high`）；布尔模型只展示自动 / 关闭 / 开启，分级模型只展示声明的档位。对话栏按模型档位过滤选项，运行时不再向未声明档位的模型发送 `reasoning_effort`。OpenAI-compatible 的 `reasoning` / `reasoning_content`（含流式 `delta.reasoning`）会实时进入对话与运行轨迹、可折叠查看并随 trace 导出。
- **对话过程展示与上下文压缩反馈**：推理状态改为“正在深度思考… / 已完成深度思考”，不再显示字符数；多轮 `ask_user_question` 未完成时只展开当前待回答项，历史问答收进“已回答 N 个问题”折叠条，工具调用组默认收起。手动或自动压缩上下文时在对话流中显示压缩中 / 已完成 / 摘要失败提示，并可展开查看摘要；聊天滚动区增加内容高度监听与“回到底部”按钮，修复长对话无法滚到最新内容的问题。
- **文件变更确认闭环**：文件改动卡片的“接受 / 回滚”操作改为持久化处理状态；接受或回滚成功后卡片立即消失，刷新或重新进入对话也不会再出现，重复操作期间按钮显示处理中并禁用。
- **新会话首条消息去重**：新会话首次发送后，路由切换不再提前拉取正在落库的半成品 run；同时流式期间会隐藏与当前 live 对应的 persisted turn，修复页面同时展示两次用户输入的问题。
- **知识引用相关性**：知识检索去掉“可以 / 怎么 / 你可”等高频停用词并按有效词覆盖率过滤弱相关结果，同时为 Embedding 混合检索设置语义阈值；对话页只展示回答中实际出现 `[n]` 引用编号的来源，避免正文未引用或与问题无关的文档出现在“引用来源”中。
- **桌面品牌与开发图标**：macOS 开发模式通过 `app.dock.setIcon` 使用 Aster 图标，不再显示 Electron 默认图标；确认 `productName / appId / CFBundleName / Aster.app / Aster.exe / NSIS / DMG / ZIP / latest*.yml` 均为 Aster，并清理 release 目录中旧名称的构建产物。旧数据目录仅作为升级兼容读取保留。
- **对话通用附件与剪贴板粘贴**：输入框 `@` 菜单、回形针按钮、拖拽和粘贴均可添加任意文件（图片、文档、代码、压缩包等）；桌面端通过主进程读取 Finder / Explorer 复制的文件 URL，解决只复制到文件名或图片预览的问题。附件支持 8 个/条、单文件 20MB、总计 40MB，服务端落盘并按类型提取文本或作为视觉输入，历史消息可下载，后续追问会继续带入最近附件上下文。
- **SSH 远程执行**：新增内置 `ssh_exec` 工具，复用系统 OpenSSH / `~/.ssh/config` / 私钥 / ssh-agent，非交互执行远端命令；支持端口、cwd 转义、连接/总超时、取消、stdout/stderr 截断与 spill、可读错误（认证 / DNS / 端口 / 主机密钥 / 超时）和只读 / 逐次确认 / 自动权限策略。
- **Windows Computer Use 适配层**：`computer` 在 macOS 之外增加 Windows PowerShell + Win32 / System.Drawing 实现，覆盖 state / screenshot / list_apps / open_app / open_url / click / drag / scroll / type / key；普通桌面无需辅助功能授权，锁屏与 UAC 提权窗口明确受限。**当前为代码完成，真机验收留待 Windows 设备。**
- **运行体检**：新增 `GET /api/diagnostics/overview` 与评测页“Harness 运行体检”，展示最近 14 天成功率、P50/P95、平均工具步骤、失败分类，以及模型 / 工具 / Computer Use / SSH / 规则 / 知识库 / 记忆能力状态。
- **云端模型边界分类**：`ProviderError` 增加 category / code / retryAfterMs，覆盖 auth、not_found、rate_limit、timeout、network、server、invalid_request、context_length、protocol；非法 SSE JSON、空响应、流中断、Retry-After 与连接测试都返回稳定分类和可操作提示。
- **工程规范基线**：编码类助手额外注入 `<engineering_baseline>`，要求先读项目规则与相邻实现、沿用命名和目录、最小改动、用项目脚本验证、检查 diff；项目规则优先于用户规则。规则页可插入“项目编码规范”模板。
- **知识库交互改版**：保持服务端自动解析/切块/索引不变，UI 改用“添加资料 / 知识片段 / 可以选择关键词或智能检索 / 重建索引”等用户语言；Embedding 与权重收进折叠的“高级检索设置”。明确提示用户不需要手动切分。
- **前端分包**：Chat / Library / Settings / Evals 使用路由级动态加载，React 与 React Router 拆为 vendor chunk；主入口从单包变为多个按需加载 chunk。

### 变更

- **品牌与桌面图标**：项目名、包作用域与界面品牌统一为 **Aster**（`@aster/*`）；新增暖琥珀星芒标识、macOS `.icns`、Windows 多尺寸 `.ico`、网页 favicon / touch icon，并接入 Electron 主窗口、关于面板与 NSIS 安装器。旧 `.agent-harness` 项目配置、`HARNESS_*` 环境变量、旧数据文件及 `glass-harness-plugin` 插件包保留兼容读取。
- **设置信息架构收敛**：顶层标签从「模型 / 助手 / 工具 / 扩展 / 自动化 / 通用 / 数据与备份」7 项收敛为「模型 / 助手 / 自动化 / 通用 / 高级」5 项；旧 `tools / extensions / data` 链接自动映射到「高级」对应分区。
- **工具从函数清单改为能力组**：助手编辑页默认只展示基础信息、工作区与编码、联网检索、电脑操控、远程服务器、任务与扩展 6 个能力组；单个函数名只在“查看单个工具”或高级页“开发者详情”中展开，助手列表改为能力摘要。
- **技术参数降噪**：模型协议 / 环境变量 / 上下文窗口 / 输出 / 温度折叠到高级设置；助手系统提示词 / 执行步数 / 记忆范围折叠；通用页诊断与支持折叠；数据页数据库路径 / Gateway / 运行计数折叠到“运行详情（开发者）”。
- **评测退出用户界面**：移除侧栏「评测」入口与面向用户的前端路由，评测 / 回放保留为内部 CLI 与 API 能力；旧 `/evals` 地址回到对话，排障诊断继续放在设置页。
- **知识库与记忆改为独立页面**：侧栏两个入口直达 `/knowledge` 与 `/memory`，移除页面内重复的二级标签；旧 `/library?tab=...` 地址自动跳转到对应页面。

### 验证

- 本次导航调整：`pnpm lint`、`pnpm test`（Gateway 87、Web 23、Desktop 6）、`pnpm build` 通过；浏览器验证知识库 / 记忆独立页与侧栏选中态、`/library?tab=...` 兼容跳转、英文文案、侧栏隐藏评测且 `/evals` 回落到对话。
- `pnpm lint`、`pnpm build`、`pnpm test` 通过；Gateway 测试 69 / 69，Web Markdown 4 / 4。
- 浏览器验收：5 个顶层标签、旧 `?tab=tools|extensions|data` 映射、模型高级参数折叠、助手能力组与单个工具展开、通用诊断折叠、高级能力页默认隐藏 22 个工具清单均通过。
- SSH 用可替换 ssh 二进制验证参数、stdout、认证失败与权限策略；真实远端连接需用户提供主机凭据后另行验证。
- Windows Computer Use 的按键与坐标映射有单测，TypeScript / Vite 构建通过；PowerShell 脚本需 Windows 真机逐项复验。
- Vite 构建产物拆为 index / vendor-react / vendor-router / chat / library / settings / evals；原单 JS 约 550KB，现最大初始 vendor 约 217KB（gzip 69KB），页面 chunk 19–79KB。

## 未发布 — v1.1 Computer Use + 编码闭环

### 新增

- **Computer Use**：统一 `computer` 工具（`state / screenshot / list_apps / open_app / open_url / click / drag / scroll / type / key`）；macOS 使用系统 `screencapture`、CoreGraphics 与 System Events；截图本地保存、工具卡片预览，并在 vision 模型下一轮作为多模态输入回传。
- **Computer Use 安全**：只读拒绝、每步询问逐次确认且不可永久放行、自动模式直接执行；`GET /api/computer/status` 返回平台 / 屏幕 / 当前应用 / 辅助功能权限提示；`/api/computer/screenshots/:file` 提供受限本地预览。
- **编码闭环**：内置「编码工程师」助手（24 步，迁移 v11 / 新库种子）；新增 `inspect_project`、`git_status`、`git_diff`；欢迎页新增 3 个工作区编码模板；设置 → 助手新增「编码助手预设」；设置 → 工具增加编码与 Computer Use 状态说明。
- **模型能力选择器优化**：统一横向卡片、勾选图标、焦点态与宽 / 窄屏响应式布局，修复文字竖排和截断。
- **工具调用收纳优化**：同一轮出现 2 次以上工具调用时，默认收敛为一条摘要（调用次数、类型分布、总耗时、执行中 / 失败状态），点击后展开逐次工具卡片；单次调用保持原样，失败会自动展开，避免长链路把消息区域完全铺满。
- **上下文窗口控件优化**：对齐模型选择器的 30px 高度、圆角与横向留白，把进度环收纳进 21px 图标底座；自定义窗口只轻量强调边框和图标，不再整块填充橙色，打开态、悬浮详情、键盘聚焦态保持清晰。

### 修复

- **云端模型对话黑屏 / 渲染进程崩溃**：根因是行内 Markdown 渲染器在递归解析 `**粗体**` 时复用同一个带 `/g` 的全局正则，内层解析重置 `lastIndex`，外层反复匹配同一段文本并耗尽内存。现改为每次解析创建独立正则实例，并增加递归深度保护与安全链接解析；DeepSeek 等云端模型返回粗体、行内代码、链接或流式片段时不再崩溃。补充 4 个 Web Markdown 回归测试。

### 验证

- `pnpm test`：网关 57 / 57 + Web Markdown 4 / 4、`pnpm build`、`pnpm lint` 通过。
- 复现与回归：修复前加载 DeepSeek 粗体回复会触发 Chromium `Target crashed` / V8 OOM；修复后同一会话在 Playwright 中正常渲染（粗体标题、列表、行内代码与引用来源均正常），Node SSR 渲染同一 530 字回复耗时约 3ms。
- macOS 真实 smoke：`computer state / list_apps / screenshot` 通过，视觉截图回传、审批拒绝、编码闭环与回滚有集成测试。
- Playwright 实测：模型能力按钮宽 / 窄布局、勾选 / 取消与焦点态，编码助手预设、欢迎页编码模板与工具页状态展示；5 次工具调用默认折叠为摘要条，展开后逐项可继续查看参数 / 输出，模拟失败时摘要自动展开。
- 未在自动化中向用户当前桌面真实发送点击 / 拖拽 / 键盘事件；Windows / Linux Computer Use 尚未实现。

## 未发布 — 对话控制与信息架构优化

### 新增

- **对话级推理强度**：新增 `conversations.reasoning_effort`（`auto` / `none` / `low` / `medium` / `high`）；对话输入栏可直接切换，创建新对话时即可带入；Gateway 仅对声明 `reasoning` 能力的模型透传 `reasoning_effort`，`auto` 时省略字段。
- **1M 上下文窗口快捷设置**：上下文浮层提供模型默认 / 32K / 128K / 256K / 1M 快捷项与 1,024–2,000,000 自定义输入；新对话在创建时写入覆盖值，已有对话立即保存，并在高于模型标称窗口时提示实际能力取决于服务端。
- **本地 / 云端模型选择器**：对话输入栏替换为分组模型选择面板，按本机 / 云端展示、可搜索，显示模型名、上下文、来源与推理 / 视觉能力标签，并可直接进入模型管理；选择结果按会话持久化。
- **@ 引用弹窗定位**：按 textarea 中 `@` 字符的实际坐标锚定并限制在视口内，浮层位于完整输入区上方；支持 ↑↓ 选择、Enter / Tab 插入、Esc 关闭，并补充引用类型标签。
- **知识与记忆导航**：侧栏「资料」拆分为「知识库」「记忆」两个入口，页面标题调整为「知识与记忆」，标签页增加图标与语义说明。

### 验证

- `pnpm build`、`pnpm lint`、`pnpm test` 52 / 52 通过。
- 浏览器实测：本机 / 云端模型切换、推理强度、新对话 1M 窗口及刷新后持久化、`@` 弹窗在输入框左侧与右侧触发时的跟随定位、知识库 / 记忆侧栏入口与选中态。

## v1.0.0 — 2026-12-23（五期：分发 + 商业化准备 · 含四期 A10）

### 新增

- **插件（四期 A10）**：内置精选插件目录（代码审查工具箱 / 周报与复盘 / 会议纪要 / 发布说明助手，各含 SKILL.md + 自定义命令）；插件包 `aster-plugin`（JSON）导出 / 导入（整体校验、同名覆盖、非法包拒绝）；设置 → 扩展 → 插件。
- **打包与分发**：electron-builder 配置 macOS `dmg + zip`（arm64 / x64，hardenedRuntime + entitlements）与 Windows NSIS x64；`pnpm package:mac` / `package:mac:arm64` / `package:mac:x64` / `package:win`；generic 更新源 publish 配置。
- **自动更新**：`electron-updater` 接入（检查 / 下载进度 / 重启安装 / 更新说明 / 错误状态 / 启动后静默检查），设置 → 通用 → 「版本与更新」；`ASTER_UPDATE_URL` 可覆盖更新源。
- **Onboarding 2.0 + 模板库**：8 个中英双语示例任务（写作 / 编程 / 分析 / 自动化）；对话欢迎页分类筛选 + 模板卡片；引导完成页可直接选模板开始（预填输入框）。
- **主题**：深色 / 浅色 / 跟随系统（设置 → 通用），语义色变量化并补齐浅色主题覆盖。
- **i18n（中 / 英）**：轻量词典 + Provider；覆盖侧栏导航、对话首页、模板库、设置页签与通用面板、引导、斜杠命令描述、评测页头；设置 → 通用切换语言。
- **诊断与反馈**：本地诊断快照（版本 / Electron / 平台 / 启动耗时 / 内存 / 日志目录）、opt-in 本地诊断记录（只写本机 `diagnostics/events.jsonl`，不上传）、复制诊断信息、打开日志目录、反馈入口。
- **文档**：`docs/releases/v1.0.0.md`、`docs/release.md`（签名 / 公证 / 更新源手册）、`docs/business-model.md`（商业化方案，待拍板）、`docs/site/index.html` 静态文档站。

### 验证

- `pnpm test` 50 / 50；`pnpm build`、web / gateway lint 通过。
- `electron-builder --mac --arm64` 实际构建：arm64 / x64 的 dmg、zip、blockmap、`latest-mac.yml`；`.app` 内含 `app-update.yml`、`web/dist`、`gateway/bundle.mjs`。
- 浏览器实测：浅色主题、英文界面、模板库、插件市场；主题 / 语言恢复默认。
- 未验证：代码签名与公证（需 Apple 证书）、Windows 真机安装与运行、真实更新服务器升级回归；当时应用图标为默认 Electron 图标（当前版本已补齐 Aster 图标）；i18n 尚未覆盖全部旧面板正文。
- 版本 0.6.0 → 1.0.0。

## v0.6.0 — 2026-12-23（四期：扩展生态 + 可验证）

### 新增

- **MCP 客户端**：stdio（子进程 + 按行 JSON-RPC）与 Streamable HTTP（会话 id、JSON / SSE 响应）双传输；`mcp_servers` 配置管理（增删改、启用 / 停用、状态、错误、连接测试、刷新工具 / 资源缓存）、资源列表与读取；启用服务端的工具自动以 `mcp__<server>__<tool>` 暴露给模型，并复用权限策略（只读拒绝 / 每步询问审批 / 自动放行）。设置 → 扩展 → MCP 服务。
- **Skills**：扫描用户级 `<dataDir>/skills` 与项目级 `<workspace>/.aster/skills`、`<workspace>/.claude/skills` 下的 `SKILL.md`（frontmatter name / description）；启停开关、用户级技能新建 / 删除；系统提示注入启用技能目录，新增内置工具 `load_skill` 按需加载正文。
- **斜杠命令**：内置 `/new` `/compact` `/plan` `/model` `/agent` `/clear`；自定义命令（`<dataDir>/commands/*.md`、`<workspace>/.aster/commands/*.md`，`$ARGUMENTS` / `$1…$9` 占位符）；输入 `/` 弹出命令面板，键盘上下选择 / Tab 补全；`PATCH /api/conversations/:id` 支持 `agentId`，`POST /api/conversations/:id/clear` 清空历史。
- **规则**：用户级（`<dataDir>/AGENTS.md`、`<dataDir>/rules/*.md`）与项目级（`<workspace>/AGENTS.md`、`<workspace>/.aster/rules/*.md`）自动注入系统提示 `<rules>` 区块，可整体开关；扩展页可编辑用户规则。
- **子 agent**：`run_subagent` 工具（1–4 个子任务并行、独立上下文、只读工具白名单、禁止递归）；子 run 独立入库（`runs.parent_run_id`、`conversation_id = NULL`），`subagent` SSE 事件 + 时间线 + 子 agent 结果卡片。
- **自动化**：`automations` / `automation_runs` 表；手动触发 / 固定间隔 / 每天 HH:MM；网关调度器每 30 秒检查到期任务，后台新建独立会话执行并保留记录；权限仅只读 / 自动；设置 → 自动化面板（增删改、启停、立即运行、运行记录）。
- **评测与回放**：`eval_suites` / `eval_cases` / `eval_runs` 表；断言 contains / not_contains / regex / tool_used / tool_not_used；评测页（侧栏「评测」）管理套件 / 用例、运行并查看逐用例结果、导出 Markdown / JSON 报告；`POST /api/runs/:id/replay` 回放历史 run 并对比输出 / 工具调用（运行详情「回放」按钮）；评测 CLI `pnpm eval -- --suite <套件>`。
- **迁移 v9**：`mcp_servers`、`automations`、`automation_runs`、`eval_suites`、`eval_cases`、`eval_runs`、`runs.parent_run_id`；默认助手工具追加 `load_skill` / `run_subagent`。

### 修复

- `.composer-wrap` 补充 `position: relative`：修复 @ 提及弹层、上下文详情浮层与斜杠命令弹层相对 `.chat-page` 定位而落在视口上方的问题。

### 验证

- `pnpm test` 49 / 49（新增 phase4 9 项，覆盖 MCP 双传输 / 审批 / 只读拒绝 / 资源、Skills、命令展开、规则注入、子 agent 隔离、自动化调度、评测 / 报告 / 回放、会话命令支撑）；`pnpm build`、web / gateway lint 通过。
- 浏览器实测：扩展（MCP / 技能 / 命令 / 规则）、自动化、评测页；输入 `/` 弹出命令面板、Tab 补全、`/plan` 切换计划模式；上下文详情浮层正常定位。
- 版本 0.5.0 → 0.6.0。

## Unreleased — 桌面端体验修复（2026-12-23）

### 修复

- 桌面端窗口无法拖拽：顶部新增 38 / 40px 透明拖拽条（`.window-drag`），侧边栏品牌区、对话标题栏空白处同样可拖拽，交互元素自动 `no-drag`。
- macOS 红绿灯 / Windows 窗口控制按钮遮挡内容：macOS 预留 38px、Windows 预留 40px 顶部安全区，`trafficLightPosition` 垂直居中，`titleBarOverlay` 高度与配色对齐主题。
- 自定义 `Select` 在窗口底部被裁切、无法滚动：空间不足时自动向上翻转，`max-height` 按可用空间收缩并在菜单内部滚动。
- 上下文圆环 hover 浮层新增可读单位：`已用 2,167 tokens（2.1K）· 共 30,464 tokens（30.5K）· 7%`、`模型窗口 32,768 tokens（32K）· 输出预留 2,048 tokens（2K）`；`formatTokenUnit` 同时用于上下文详情 / 运行详情 / 占用条（32768 → 32K、200000 → 200K、1048576 → 1M）。

### 验证

- `pnpm test` 40 / 40；`pnpm build`、`web` lint 通过；桌面端截图确认顶部安全区留白，浏览器实测下拉向上展开与浮层单位展示。

## v0.5.0 — 2026-12-23（三期：记忆 + 知识库 + 上下文）

### 新增

- 记忆 v3：作用域（全局 / 工作区 / 助手）筛选与多范围召回；近重复检测 + 一键清理；云端隐私开关（记忆 / 知识库）；管理 UX 收口。
- 知识库 v2：PDF / DOCX 解析（pdf-parse / mammoth）、URL 导入、文档索引状态与重新索引、Embedding（OpenAI-compatible `/embeddings` + Ollama `/api/embed`）、BM25 + 向量混合检索（权重可调）、按助手 / 会话挂载知识库、检索测试面板升级。
- 上下文：窗口覆盖（`contextWindowOverride`）、当前历史摘要查看、压缩失败降级标注、`@kb:<id>` / `@memory:关键词` 引用。
- 迁移 v8 + 新依赖 `pdf-parse@1.1.1`、`mammoth@1.13.1`。

### 验证

- `pnpm test`：40 / 40；`pnpm build` 通过；版本 0.5.0。

## v0.4.1 — 2026-12-23（二期收尾 + 三期开工）

### 新增

- 二期收尾：`web_search`（Tavily / Brave / DuckDuckGo 兜底）、`web_fetch`（http/https，SSRF 防护）、`read_image`（元信息 + vision 当轮多模态）、macOS `sandbox-exec` 命令沙箱、Git worktree（API + 文件面板「新建工作树」）、Electron「在文件夹中显示」。
- 通用 `Select` 组件（键盘导航 / 点击外部关闭 / 选中打勾 / field 变体），替换全站 8 处原生 `<select>`。
- 上下文圆环 hover 浮层：已用 / 共 / 百分比 + 模型窗口 + 输出预留。
- 三期开工：`conversations.memory_mode` 单对话自动记忆开关；记忆来源对话链接；记忆导出 / 导入；知识引用 `[n]` 溯源（`knowledgeSources`）；上下文浮层显示历史摘要；知识库文件上传（md / txt / html / json / csv，可拖拽）。

### 验证

- `pnpm test`：38 / 38（新增记忆来源 / 单对话关闭 / 导出导入、知识引用 knowledgeSources、web 工具 / read_image、sandbox-exec、worktree 测试）
- 浏览器实测：自定义 Select 下拉、上下文圆环 hover 浮层（已用 732 · 共 30,464 tokens）、工作区选择 / 文件面板 / 审批 / diff / 回滚 全流程

## v0.4.0 — 2026-12-23（二期：工作区 + 工具执行 + 权限）

### 新增

- **工作区**：`workspaces` 表 + 对话绑定（`conversations.workspace_id`）；选择工作区弹窗（最近工作区 / 目录浏览器 / 移除）；文件抽屉（文件树、过滤、预览、Git 分支与变更、引用到输入框）。
- **11 个新工具**：`list_dir`、`glob`、`grep`、`read_file`、`write_file`、`edit_file`、`apply_patch`（unified diff）、`run_command`（shell，超时 / 进程组回收 / 环境变量白名单 / 输出截断 + spill）、`ask_user_question`、`todo_write`；保留 `calculator` / `current_time`。
- **权限与审批**：`conversations.permission_mode`（readonly / ask / auto）；`approvals` / `approval_rules` 表；SSE `approval_request` / `approval_result` / `question` / `todo` / `tool_output`；审批卡 5 种决定；危险命令强制确认；等待审批时 run 状态 `waiting_approval`。
- **改动追踪与回滚**：`file_changes` 表（before/after + diff + 增删行数）；变更文件汇总条；接受 / 回滚；`POST /api/runs/:id/rollback`。
- **可观察性**：run 时间线（context / plan / model / tool / approval / question / todo / memory / trim）；耗时与 usage；复制 run id；`GET /api/runs/:id/export?format=markdown|json`。
- **上下文增强**：`@file` / `@dir` / `@conv:<id>` 引用；上下文详情浮层（系统 / 记忆 / 知识 / 工具 / 历史）；手动压缩上下文（`POST /api/conversations/:id/compact`）；`TOOL_RESULT_MAX_CHARS` 可配。
- **计划与任务**：计划模式（`planMode`，只出计划不调用工具 + 「按计划执行」按钮）；`todo_write` 清单；运行中计时与工具计数。
- **新文档**：`docs/phase2-security-review.md`（威胁模型、路径 / 命令 / 审批 / 密钥 / 回滚防护、已知限制）。

### 变更

- 数据库迁移 v4（workspace / file_changes / approvals / approval_rules）与 v5（默认助手补全新工具）。
- 工具调用从并行改为按顺序逐个审批执行（审批与结果更可预测）。
- 删除会话时清理 file_changes / approvals / runs / messages。
- 版本号 0.3.0 → 0.4.0；`ASTER_VERSION = 0.4.0`。

### 验证

- `pnpm test`：33 / 33（新增 6 个 phase2 测试）。
- `pnpm build`：通过。
- 浏览器 UI 实测：选择工作区 → 文件预览 → @ 引用 → edit_file 审批卡 → 允许一次 → 文件修改 + diff 条 → 回滚恢复。
- 未做（P1）：`web_search` / `web_fetch`、`read_image`、macOS `sandbox-exec`、worktree、打开所在文件夹。

## v0.3.0 — 2026-12-23（一期：产品骨架 + 对话主流程）

### 新增

- **首次启动引导**：选择云端 API / 本机 Ollama / 已有模型 → 配置并测试连接 → 选默认助手 → 完成；支持跳过与重新配置。
- **云端模型接入**：DeepSeek、OpenAI、OpenRouter、硅基流动、DashScope 等预设；自定义 OpenAI-compatible；连接测试；云端 `/models` 拉取；模型能力标签（tools / vision / reasoning）。
- **密钥安全**：Electron `safeStorage`（OS Keychain）加密保存 API Key；独立网关 / 开发模式写 0600 权限的 `secrets.json`；数据库只存 `apiKeyEnv` 引用名。
- **对话内模型切换**：`conversations.model_id` 覆盖；切换只影响后续请求。
- **消息操作**：复制、重新生成、编辑后重发、失败重试（`POST /api/conversations/:id/messages/:messageId/rerun`）。
- **会话管理**：分组（今天 / 昨天 / 7 天内 / 更早 / 已置顶）、搜索（标题 + 内容，`q=`）、置顶（`pinned`）、归档 / 恢复、重命名、删除。
- **数据与备份**：单会话导出 Markdown / JSON；`VACUUM INTO` 备份与备份列表；数据目录设置（重启生效）；重置数据（RESET 确认）；诊断信息折叠。
- **命令面板**：`⌘K` 打开；`⌘⇧O` 新对话；可聚焦输入框 / 搜索 / 跳转资料与设置。
- **资料页**：知识库 / 记忆两个 tab 重做；记忆与知识库设计文档 `docs/memory-knowledge-design.md`。

### 变更

- 信息架构：一级导航 7 → 3（对话 / 资料 / 设置）；移除总览页、hero、指标卡、全局状态栏、英文 eyebrow、runtime 常驻条。
- 对话页重做：极简顶栏、用户气泡 / 助手全宽 Markdown、工具卡片内联、运行详情默认折叠、上下文小环、流式自动跟随。
- 视觉系统 v1：中性深色 + 单一强调色；字号阶梯 12 / 13 / 15 / 20 / 26；去掉毛玻璃 / 光斑 / 渐变按钮 / 装饰 badge。
- 旧地址 `/overview`、`/models`、`/agents`、`/knowledge`、`/memory` 重定向到新位置。
- 数据库迁移 v2（`conversations.model_id`、`conversations.pinned`）、v3（`models.capabilities`）。
- 版本号 0.2.0 → 0.3.0；`ASTER_VERSION = 0.3.0`。

### 验证

- `pnpm test`：27 / 27（新增会话搜索、重跑、模型能力 / 连接测试 / 发现 / 密钥 / 备份 / 导出集成测试）。
- `pnpm build`：通过（contracts / db / gateway bundle / web）。
- 浏览器实测：首次引导、命令面板、内容搜索、新对话 → 发送 → 重新生成 → 编辑重发、模型连接测试、数据与备份页。
