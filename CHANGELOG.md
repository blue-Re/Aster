# Changelog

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
- 版本号 0.3.0 → 0.4.0；`HARNESS_VERSION = 0.4.0`。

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
- 版本号 0.2.0 → 0.3.0；`HARNESS_VERSION = 0.3.0`。

### 验证

- `pnpm test`：27 / 27（新增会话搜索、重跑、模型能力 / 连接测试 / 发现 / 密钥 / 备份 / 导出集成测试）。
- `pnpm build`：通过（contracts / db / gateway bundle / web）。
- 浏览器实测：首次引导、命令面板、内容搜索、新对话 → 发送 → 重新生成 → 编辑重发、模型连接测试、数据与备份页。
