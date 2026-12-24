# Architecture

## 运行边界

```text
Electron（打包运行时）
  ├── 主进程：utilityProcess 托管 Gateway（动态端口 + 健康检查 + 日志）
  └── 渲染进程：React Web UI
        └── fetch + SSE → Node Gateway（Koa 2，127.0.0.1）
              ├── AgentRuntime          一次运行 = 装配 → 流式工具循环 → 落库 → 记忆提炼
              │     ├── ContextAssembler    token 预算 / 滚动摘要压缩 / 工具结果裁剪
              │     ├── MemoryService       模型提炼 + 规则兜底 / BM25 召回 / CRUD
              │     ├── KnowledgeService    段落感知切块 / BM25 检索
              │     ├── ToolRegistry        参数校验 / 权限策略 / 审批 / 超时 / 取消
              │     ├── ComputerAdapter   macOS JXA / Windows PowerShell+Win32
              │     └── Diagnostics       能力体检 / 运行成功率 / P50-P95 / 错误分类
              ├── Provider 层（Node fetch + SSE 解析、重试、空闲超时、取消、错误分类）
              │     └── OpenAI-compatible → Ollama / LM Studio / llama.cpp / vLLM / 远端
              └── @aster/db（node:sqlite，WAL，进程内版本化迁移）
```

v0.1 的 Python model-service 已合并进 Node：对话链路上的流式、重试、取消在 Node 里实现得更直接，部署也少一个 Python 运行时依赖。未来如果出现本地推理需求（embedding / rerank / transformers），可以把它作为**可选的推理旁路**重新引入，而不是放在对话主链路上——embedding 也可以直接走 Ollama / OpenAI-compatible 的 HTTP API。

## 数据模型（SQLite）

- `models`：provider、model_name、base_url、api_key_env、context_window、max_output_tokens、temperature
- `agents`：system_prompt、max_steps、model_id、tool_names(JSON)、memory_scope
- `conversations`：title、summary（滚动摘要）、summary_until_seq（已压缩到哪条消息）
- `messages`：seq 连续编号，role = user / assistant / tool；assistant 的 tool_calls 与 tool 结果都是一等公民，可完整回放给模型
- `runs`：一次执行的状态、输出、steps 轨迹（context / model / tool / memory / context_trim）、usage
- `memories`：(scope, key) 唯一；kind、confidence、source(manual/conversation)、status(active/archived)、use_count、last_used_at
- `knowledge_bases / knowledge_documents / knowledge_chunks`

seq 从 1 连续递增，`summary_until_seq` 因此同时是"已压缩的消息条数"。

## 上下文管理（核心）

`ContextAssembler` 每次运行前装配一次请求：

1. `outputReserve = min(maxOutputTokens, max(512, window × 35%))`，`inputBudget = window − outputReserve − 256`
2. 系统提示词 = agent.system_prompt + `<memory_context>` + `<knowledge_context>` + `<runtime>`（当前时间）
3. 从最新消息向前保留历史，超出 `historyBudget` 的旧消息标记为待压缩
4. 需要压缩时：把 `(summary_until_seq, compactUpToSeq]` 的消息渲染成文本记录，调用模型与旧摘要合并成 ≤400 字的滚动摘要，写回 conversation；失败则降级为截断提示（下次再试）
5. 摘要以独立 system 消息注入（`[历史对话摘要]`），不会和用户意图混淆
6. 工具循环中途：`fitMessagesToBudget` 先打桩最早的 tool 结果，仍超则整组丢弃最早的对话段（assistant + 其工具结果成组，保证 tool_call 配对永远完整），最新一组永远保留

token 估算为 CJK 感知的启发式（CJK ≈ 1 token/字符，ASCII ≈ 1/3.6），刻意偏高估；模型返回真实 usage 时以真实值为准（plan.measured）。

## 流式运行协议（SSE）

`POST /api/conversations/:id/messages` 返回 `text/event-stream`，事件序列：

```
run_started → context（plan + 可选 compaction） → message_delta* → [tool_call → tool_result]* 
→ message_delta* → usage → [memory] → done（succeeded | cancelled | failed）
```

- 取消：`POST /api/runs/:id/cancel` 或客户端断开连接（`res.close`）都会中止上游 fetch；已生成文本会落库并标注"已停止生成"，run 状态记为 cancelled
- 失败：error 事件 + done(failed)，错误与部分轨迹都会落库，服务本身不受影响
- 心跳：每 15s 发 `: ping` 注释行保活

## 记忆

- **提炼**（每次成功运行后）：用当前模型做一次 JSON 提炼（最多 3 条 upsert；可输出 archive 归档被取代的旧记忆）；模型不可用/解析失败时回退到规则提炼（只作用于用户输入，key = 类型 + 内容哈希，多条偏好互不覆盖）
- **写入**：`(scope,key)` upsert；内容相同跳过；手工记忆置信度更高时不覆盖；与现有记忆 token Jaccard ≥ 0.78 视为近重复跳过
- **召回**：BM25（中文 bigram 分词）+ 新鲜度加成 + `use_count` 加成，top 6，注入块 ≤ 800 tokens；召回后更新 use_count / last_used_at
- 记忆是用户可管的：增删改查、搜索、归档/恢复都在侧栏「记忆」入口完成

## 知识库

资料由 **Gateway 服务端自动解析、段落感知递归切块（空行 → 句子边界 → 硬切，目标 700 字符，块间 80 字符重叠且不超块长）并建立索引**；客户端只负责选择/传输原始内容，不参与切片算法。检索与记忆共用 BM25 + bigram，可选 Embedding 混合检索；注入块 ≤ 1000 tokens。Web 主流程使用“资料 / 知识片段 / 智能检索 / 重建索引”等用户术语，Embedding 与权重收进高级设置。

## Provider 层

- `OpenAICompatibleProvider`：fetch 流式 + 手写 SSE 解析（跨 chunk 聚合 tool_calls、usage、`[DONE]`）；服务端忽略 stream 参数时自动按完整 JSON 处理；按模型声明的 `reasoningEfforts` 透传对话级 `reasoning_effort`，并解析流式 / 非流式 `reasoning`、`reasoning_content` 为可见运行轨迹
- 重试：仅对可重试错误（连接失败 / 408 / 429 / 5xx）且**尚未输出任何文本**时重试 2 次（500ms / 1500ms 退避；参考 `Retry-After` 并封顶 5s）
- 超时：流式按**空闲超时**（`MODEL_TIMEOUT_MS`，默认 120s，收到数据即重置）；`complete()` 内部调用按总超时（`INTERNAL_MODEL_TIMEOUT_MS`，默认 30s）
- 取消：外部 AbortSignal 直接透传
- 边界与错误分类：`ProviderError` 保留 HTTP 状态码、`category`（auth / not_found / rate_limit / timeout / network / server / invalid_request / context_length / protocol）、`retryable`、`code` 与 `retryAfterMs`；流式非法 JSON、空响应、流中断都会被归类，`runs.steps` 追加 error 步骤，SSE error 事件携带同样的结构化字段
- 模型连接测试 `/api/models/test` 返回相同的错误分类与提示；评测页的“运行体检”直接从 `runs` 聚合最近窗口的成功率、P50/P95、平均工具步骤和失败分类，不依赖外部遥测
- `MockProvider`：离线诊断，确定性回显，按 8 字符流式吐出

## 工具 / 工作区 / 审批（二期）

- 工作区：`workspaces` 表 + `conversations.workspace_id`；文件工具只接受工作区内路径（`resolveWorkspacePath`：`path.relative` + `realpathSync` 检查，防 `..` 与符号链接逃逸）。
- 内置工具：`calculator`、`current_time`、`inspect_project`、`list_dir`、`glob`、`grep`、`read_file`、`write_file`、`edit_file`、`apply_patch`（unified diff）、`run_command`（zsh -lc，环境变量白名单，超时 / 进程组回收，输出 60KB 截断 + spill 文件）、`ssh_exec`（系统 OpenSSH，非交互、超时、取消、输出截断）、`git_status`、`git_diff`、`web_search`、`web_fetch`、`read_image`、`ask_user_question`、`todo_write`、`load_skill`、`run_subagent`、`computer`。
- 执行管线：JSON 解析 → schema 校验 → `evaluateToolPolicy`（readonly / ask / auto；越界与危险命令 → ask(high)）→ 审批（`approval_request` SSE ↔ `POST /api/runs/:id/approvals/:approvalId`；`approvals` / `approval_rules` 表）→ 执行（`tool_output` 流式输出）→ `tool_result`（含 fileChanges）→ 写入 `runs.steps` 与 `file_changes`。
- 工具调用逐个顺序执行，便于审批与结果可预测。`ask_user_question` 与 `todo_write` 由 runtime 特殊处理（`question` / `todo` SSE 事件）。
- 改动回滚：`POST /api/runs/:id/rollback` 按 `file_changes.before_content` 逆序恢复；新建文件删除。
- 上下文：`@file` / `@dir` / `@conv:<id>` 引用注入；`planMode` 时工具列表置空并附加计划指令；`TOOL_RESULT_MAX_CHARS`（默认 8000）可配。

## Computer Use / 编码闭环（v1.1 → v1.2）

- **编码工具**：`inspect_project` 读取语言分布、项目清单、package scripts、依赖技术栈和 Git 信息；`git_status` / `git_diff` 只读查看分支、工作区状态与 unified diff。内置「编码工程师」助手由迁移 v11 与新库种子共同提供。
- **工程规范基线**：编码类助手（拥有写文件 / patch / run_command 等工具）在规则开启时额外注入 `<engineering_baseline>`，要求先读项目规则与相邻实现、沿用命名与目录、最小改动、用项目脚本验证并审阅 diff；项目规则排在用户规则之前，优先级更高。规则页可把 `CODING_RULE_TEMPLATE` 插入用户规则编辑器。
- **Computer Use**：`computer` 是统一入口（`state / screenshot / list_apps / open_app / open_url / click / drag / scroll / type / key`）。平台适配器：
  - macOS：`osascript`（CoreGraphics / System Events）发送输入、`screencapture` 抓主屏；
  - Windows：PowerShell + Win32 `SetCursorPos / mouse_event / SendInput / keybd_event`，`System.Drawing.CopyFromScreen` 截图，`Start-Process` 打开应用或 URL；
  - 其它平台：明确返回不支持。
  Windows 适配器在无 Windows 环境下只通过纯函数测试与 TypeScript 构建，真机验收明确留待 Windows 设备。
- **截图与视觉**：截图存 `<dataDir>/computer-screenshots`（保留最近 40 张）；工具结果先移除 `dataUrl`，再由 runtime 仅对声明 `vision` 的模型追加 `image_url` 消息；SSE / trace 保留 `previewPath` 与元信息，Web 通过 `/api/computer/screenshots/:file` 预览。
- **权限策略**：`computer` 的只读模式直接拒绝；每步询问模式返回 high risk ask，runtime 禁止用已保存的会话 / 工作区 / 全局规则绕过；自动模式直接执行。`GET /api/computer/status` 返回平台、屏幕、当前应用与辅助功能权限诊断。

## 远程执行（SSH，v1.2）

`ssh_exec` 参数化调用系统 OpenSSH：默认 `BatchMode=yes`、`ConnectTimeout`、`ServerAliveInterval`、`StrictHostKeyChecking=accept-new`，支持主机名 / IP / `~/.ssh/config` 别名、`user`、`port`、`identity_file`、远端 `cwd`（POSIX shell 引号转义）、总超时与取消。禁止选项注入；输出 60KB 捕获上限、20KB 返回上限并写 spill 文件。认证失败、主机密钥变更、DNS、端口、超时均有可读错误；只读模式拒绝，询问模式每次 high-risk 确认且不可保存为永久规则，自动模式允许。

## 运行体检 API

`GET /api/diagnostics/overview?days=14` 聚合：
- 运行时版本 / 平台 / Node / 数据目录；
- 模型数量与能力统计、工具数、Computer Use 状态、SSH 客户端状态、规则状态、知识库片段与索引失败数、有效/归档记忆数；
- 最近 N 天主运行的成功率、P50/P95 耗时、平均工具步骤和失败分类。

## 前端分包

Web 端使用 React.lazy 按页面拆分 Chat / Library / Settings / Evals，Vite `manualChunks` 将 React、React Router 依赖拆为 vendor chunk；主入口只保留布局与路由骨架。Electron 安装包发行体系和 Gateway 单 bundle 仍属于后续发行工程。

## 桌面端（Electron）

- 开发模式（`ELECTRON_RENDERER_URL`）：直接加载 vite dev server，gateway 由 `pnpm dev` 的 concurrently 提供
- 运行/打包模式：主进程找空闲端口 → `utilityProcess.fork(gateway/dist/bundle.mjs)`（esbuild 单文件 bundle，env 传 `GATEWAY_PORT` 与 `ASTER_DATA_DIR=userData`）→ 轮询 `/api/health` → 加载 `web/dist/index.html`；API 地址经 `additionalArguments` 由 preload 注入 `window.desktopRuntime.apiBaseUrl`
- 启动失败弹错误框并附日志路径（`userData/logs/gateway.log`）；单实例锁；退出时终止 gateway

## 后续演进

1. 记忆/知识检索接入 embedding（Ollama `/api/embeddings` 或 OpenAI-compatible），与 BM25 混合排序
2. 工具扩展：web_search / web_fetch、read_image、更强沙箱（macOS sandbox-exec / 容器）、MCP 客户端
3. 运行轨迹 trace span 与更细的延迟指标；多会话并发控制
4. 打包：dmg 公证、自动更新；设置页里可切换数据目录与导出备份
