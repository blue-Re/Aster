# Glass Harness 产品迭代文档

> 版本：Draft 1.1 ｜ 日期：2026-12-23 ｜ 适用范围：agent-harness 桌面版
> 关联文档：[README](../README.md) · [架构说明](architecture.md) · [v1.2 产品迭代设计](product-iteration-v2.md)
> 使用方式：**一次只做一期，一期里按编号顺序做**。完成一项就把 `[ ]` 改成 `[x]`，并在 CHANGELOG 记一行；没列进本期的想法一律进 backlog 标阶段，不写代码。
> 优先级：`P0` 必须做 ｜ `P1` 重要、可后置 ｜ `P2` 以后再说

---

## 0. 一页纸结论

**一句话定位**：Glass Harness 是一个**本地优先、模型无关、过程可观察**的通用 Agent 工作台——把本地或云端模型接进来，给它工作区、工具和记忆，让它把任务干完。

**目标用户**：想把大模型真正用起来的人——个人开发者、技术型知识工作者、需要在本地/私有模型与云端模型之间切换的团队。

**产品大框架（先定这个）**

- **一个主场**：对话线程（Conversation）。所有任务都从一条线程开始。
- **三块能力**：模型（Model）× 工具（Tool / Workspace）× 记忆与知识（Memory / Knowledge）。
- **一层底座**：运行（Run）/ 上下文（Context）/ 权限（Permission）/ 轨迹（Trace）/ 本地存储（SQLite）。

**迭代主线**

| 期 | 版本 | 主题 | 回答的问题 | 出口标准（一句话） |
|---|---|---|---|---|
| 一期 | v0.3 | 产品骨架 + 对话主流程 | 它能像成熟产品一样好用吗？ | 陌生人 3 分钟完成第一次对话，界面只剩一条主线 |
| 二期 | v0.4 | 工作区 + 工具执行 + 权限 | 它能真的替我干活吗？ | 在工作区完成 读→改→跑 的真实任务，可审批、可回滚 |
| 三期 | v0.5 | 记忆 + 知识 + 上下文 | 它越用越懂我吗？ | 第二周不用重复交代；回答能点回原文 |
| 四期 | v0.6 | 扩展生态 + 可验证 | 它能扩展、能被信任吗？ | MCP / 技能 / 子 agent 可用，trace 可回放、可评测 |
| 五期 | v1.0 | 分发 + 商业化 | 它能装、能更新、能卖吗？ | 双平台安装包、自动更新、引导与文档就绪 |
| 六期 | v1.1 | Computer Use + 编码闭环 | 它能直接操作电脑，并把代码任务真正做完吗？ | 对话驱动看屏 / 点按 / 输入；编码助手完成 读→改→测→验 并可回滚 |
| 迭代 | v1.2 | 可信执行与能力边界 | 它能不能安全地连服务器、跨平台操作，并让我知道边界和失败原因？ | SSH / Windows 适配 / 错误分类 / 运行体检 / 工程规范 / 知识库交互改版；Windows 真机另验收 |

**五条铁律（整个路线图的约束）**

1. **每期只打一个主题**。不在本期清单里的功能一律不做。
2. **界面做减法**：默认只出现当前任务需要的东西，其余折叠或隐藏。
3. **一条黄金路径**：打开 → 输入任务 → 回答 / 工具 / 审批 → 继续。任何功能都要能挂到这条路径上。
4. **对用户说人话**：不把 SQLite、BM25、token 预算、max steps 这类实现词放到主界面。
5. **先有状态，再有动作**：每个功能必须补齐 空态 / 加载 / 错误 / 取消 / 恢复。

---

## 1. 产品定位与边界

### 1.1 我们为谁解决什么问题

| 用户 | 场景 | 现在的问题 | 用我们之后 |
|---|---|---|---|
| 个人开发者 | 本地 Ollama + 云端 API 混用，想让模型读代码、改文件、跑命令 | CLI 门槛高、模型配置分散、看不到模型在干什么 | 桌面一键接入；给它工作区；每一步可看 |
| 技术型知识工作者 | 长文档、知识库、长期偏好 | 每次重新喂背景；对话不能沉淀 | 记忆 + 知识库 + 引用 |
| 企业私有化用户 | 内网模型 / 云端模型混用，数据不能出内网 | 商业产品不能接自有模型；数据不能上云 | 本地优先、模型无关、数据在本地 |

### 1.2 差异化（为什么不是"又一个聊天壳"）

1. **本地 + 云端混合**：同一个工作台里切本地模型（Ollama / LM Studio / vLLM）和云端 API，不是二选一。
2. **过程可观察**：上下文怎么装、调了什么工具、结果是什么、花了多少 token，都能展开看到。
3. **可沉淀**：记忆、知识库、技能是产品的一等公民，不是要装插件才有的附加品。
4. **中文 + 桌面体验**：中文优先，不要求用户会命令行。

### 1.3 我们不是什么（一期明确不做）

- 不是模型 / 推理引擎（只做接入）
- 不是低代码 workflow 平台（不做 Dify / n8n 那种画布编排）
- 不是完整 IDE（不做编辑器插件 / 自动补全；重点做工作区级 读→改→补丁→运行→验证 闭环）
- 不是团队协作 / 云同步产品（服务器版单独排期，见 5.8）
- 一期不做：多 agent 团队、插件市场、定时任务、自动化触发器、移动端

---

## 2. 产品大框架（先定框架，再做功能）

### 2.1 三层结构

```
┌──────────────────────────────────────────────────────────────────┐
│ 交互层   Conversation（唯一主场）                                 │
│          消息流 · 工具卡片 · 审批卡 · 产物 / diff · 输入框         │
├──────────────────────────────────────────────────────────────────┤
│ 能力层   Model(Provider)   Agent(提示词 + 工具 + 记忆范围)         │
│          Workspace + Tools  Memory  Knowledge  Skills / MCP       │
├──────────────────────────────────────────────────────────────────┤
│ 运行层   Run 状态机 · Context 装配与压缩 · Tool Executor           │
│          权限 / 审批 · Trace · SQLite 存储 · Provider 适配         │
└──────────────────────────────────────────────────────────────────┘
```

### 2.2 核心对象

| 对象 | 是什么 | 用户在哪里感知 | 现有表 |
|---|---|---|---|
| Model | 一个模型接入配置：服务商、base_url、模型名、密钥引用、窗口大小、能力标签 | 输入框旁的模型 chip / 设置-模型 | `models` |
| Agent（助手） | 一套可复用的运行配置：模型 + 系统提示词 + 工具 + 记忆范围 + 最大步数 | 新对话 / 设置-助手 | `agents` |
| Conversation（线程） | 一条任务线，界面的主角 | 左侧会话列表 | `conversations` |
| Message | 线程里的一条消息（user / assistant / tool） | 消息流 | `messages` |
| Run | 一次执行，记录 steps（上下文 / 模型 / 工具 / 记忆 / 错误） | 运行详情（折叠） | `runs` |
| Tool | 模型可调用的能力（读写文件、命令、搜索、MCP…） | 工具卡片 / 设置-工具 | 暂无（代码内置） |
| Workspace | 绑定的本地目录（二期引入） | 输入框上方工作区名 | 新增 |
| Memory | 长期记忆条目 | 资料-记忆 | `memories` |
| Knowledge | 知识库 / 文档 / 切片 | 资料-知识库 | `knowledge_*` |

### 2.3 信息架构（一级只留 3 个入口）

**页面树**

- **对话**（默认首页）
  - 左侧：`＋ 新对话`、搜索、会话列表（今天 / 昨天 / 更早）、底部 `资料`、`设置`
  - 主区：消息流 + 输入框
  - 顶部（极简）：会话标题 · 模型 chip · 工作区 chip（二期）· 运行状态（仅运行中显示）
- **资料**（二级）
  - 知识库
  - 记忆
- **设置**（二级）
  - 模型（Providers）
  - 助手（Agents）
  - 工具（工具开关 / MCP / 技能）
  - 数据与备份（数据目录 / 导出 / 备份 / 重置）
  - 通用（主题 / 语言 / 关于 / 诊断）

**删掉的东西**：总览页、顶栏全局状态（SQLite 已就绪 / Ollama 在线）、英文 eyebrow、常驻 runtime bar、首页 hero banner、指标数字卡。

### 2.4 核心循环（黄金路径）

1. **打开** → 有上次会话就打开上次会话；没有就进入新对话输入框。
2. **选模型**（可省略，用默认）→ 输入框旁 chip 切换本地 / 云端模型。
3. **提任务** → 支持 `@文件`、`@知识库`（二期 / 三期）；Enter 发送，Shift+Enter 换行。
4. **流式回答** → 文本逐字出现；需要工具时出现**内联工具卡片**。
5. **审批**（二期）→ 卡片里「允许一次 / 本会话总是允许 / 拒绝」，拒绝后模型继续。
6. **结果** → 文件改动显示 diff，可接受 / 回滚；回答带引用可点。
7. **继续** → 追问 / 重新生成 / 编辑重发 / 复制。
8. **收尾** → 记忆自动提炼（可关、可看、可删）；运行详情可展开（上下文、工具、token）。
9. **下次** → 会话列表里能找回来；导出 / 备份可带走。

### 2.5 界面铁律（review 时逐条检查）

1. 对话页 ≥ 80% 面积属于消息 + 输入框。
2. 默认折叠：上下文详情、运行详情、工具完整输出、系统提示词。
3. 字号阶梯：12 / 13 / 15 / 20 / 28（正文 15，最小 12；禁用 9–11px）。
4. 颜色：1 套中性色 + 1 个强调色；语义色只有成功 / 警告 / 错误。
5. 圆角 8–12；阴影 0–1 级；不用毛玻璃、光斑、渐变按钮。
6. 中文优先；不出现英文 eyebrow / 装饰性 jargon。
7. 状态只显示用户需要知道的：运行中、等待审批、失败、离线。
8. 每个空态都要有下一步按钮。

### 2.6 数据与部署边界

- 默认：本地 SQLite（WAL）单文件，`~/.agent-harness/harness.db`（打包后 userData）。
- 云端模型 = 一个 Provider，不改变数据存储位置；密钥存 OS Keychain（Electron `safeStorage`），DB 只存引用。
- 服务器 / 团队版（独立泳道）：Postgres + 鉴权 + 多租户；触发条件见 5.8。
- 数据可携带：对话导出 Markdown / JSON；数据库备份；一键重置。

### 2.7 记忆与知识库（核心能力，贯穿各期）

harness 和"聊天壳"的区别之一：**能记住你、能用你的资料、能说明依据**。产品里把它们分成三层，不混在一起：

| 层 | 存什么 | 生命周期 | 谁写入 | 怎么用 | 数据表 |
|---|---|---|---|---|---|
| 会话上下文 | 本次对话的消息 + 滚动摘要 | 一次会话 | Runtime | 每轮装配，超预算自动压缩 | `messages` / `conversations.summary` |
| 长期记忆 | 偏好、身份、工作上下文、长期要求、事实 | 跨会话 | 模型提炼 + 规则兜底 + 手动 | 召回后注入 system 块（≤ 800 tokens） | `memories` |
| 知识库 | 用户提供的文档 / 切片 | 长期 | 用户添加 / 导入 | 检索后注入 system 块（≤ 1000 tokens） | `knowledge_bases / documents / chunks` |

- **记忆**：`(scope, key)` 唯一；kind / confidence / source / status / use_count；写入前近重复检测与置信度保护；BM25 + 中文 bigram + 新鲜度 + 使用频次召回 top 6。
- **知识库**：知识库 → 文档 → 切片（段落感知切块，700 字符、80 重叠）；当前 BM25 中文检索；三期升级为 BM25 + embedding 混合检索 + 引用溯源。
- **管理**：都在 `资料` 二级页（知识库 / 记忆 两个 tab）；用户能看、能改、能删、能关。
- **设计定稿**：[docs/memory-knowledge-design.md](memory-knowledge-design.md)。

---

## 3. 市场功能盘点：主流 harness 都有什么

> 盘点时间：2026-12。参考：Claude Code、OpenAI Codex、DeepSeek Harness（DSH）、Cline / Roo Code、OpenCode、Goose、OpenHands、Aider、Dify / n8n。

### 3.1 代表产品速览

| 产品 | 形态 | 定位 | 值得抄的强项 |
|---|---|---|---|
| Claude Code | 终端 / IDE / 桌面 / Web | 编码 agent | plan mode、权限模式、subagents、skills、hooks、MCP、checkpoints、worktrees、agent teams、routines |
| OpenAI Codex | CLI / IDE / 桌面 App / Cloud | 编码 agent 平台 | thread 为中心、多项目、worktree、diff / review、审批 + 沙箱两层安全、automations、skills、MCP、memory |
| DeepSeek Harness | Web / Desktop / CLI / SDK | 插件化通用 harness | everything-is-a-plugin、workspace、approval / sandbox、subagent / team、todo / plan、schedule、skills、MCP、browser、office、LSP、web |
| Cline / Roo Code | VS Code 插件 | 编码 agent | Plan / Act 双模式、diff 审批、auto-approve、checkpoints、MCP marketplace、rules |
| OpenCode | TUI / 桌面 | 开源 coding agent | provider 多、MCP、subagent、LSP、分享链接 |
| Goose | 桌面 / CLI | 本地 agent | recipes、extensions（MCP）、session 管理 |
| OpenHands | Web（自托管） | agent 平台 | 容器沙箱、terminal / browser、trajectory 回放、多 agent |
| Aider | CLI | 结对编程 | git 原生编辑、repo map |
| Dify / n8n | Web | 工作流编排 | RAG、工具 / 插件、可观察性 |

### 3.2 能力地图（主流有 → 我们怎么落）

| 能力域 | 主流能力点 | 代表产品 | 我们的落点 |
|---|---|---|---|
| 会话与线程 | 线程列表、搜索、重命名、置顶、归档；编辑重发、重新生成、分支 | 全部 | 一期 P0 |
| 模型接入 | 多 provider、自定义 base_url、Ollama 发现、连接测试、能力标签、对话内切换、用量成本 | OpenCode、Cline、DSH、Codex | 一期 P0 |
| 流式与运行 | SSE、停止、重试、超时、取消传播 | 全部 | 一期 P0（已有基础） |
| 上下文管理 | token 预算、自动压缩、手动 compact、使用量可视化、@ 引用 | Claude Code、Codex、DSH、Cline | 一期 P0（可视化）、三期 P0（管理） |
| 工具执行 | 文件读 / 写 / 改 / patch、glob / grep、bash / pwsh、web search / fetch、代码执行、LSP、office | DSH、Claude Code、Codex、Cline、OpenHands | 二期 P0（文件 + 终端）、四期 P1（web 等）、六期 P0（项目检查 + Git diff） |
| Computer Use | 看屏、列应用、打开应用 / URL、点击、拖拽、滚动、键盘输入、审批与紧急停止 | Codex、Claude Computer Use、OpenHands、CUA | 六期 P0（macOS 原生工具，视觉模型看图，每步可审计） |
| 工作区 | 选目录、边界、文件树、worktree / 隔离、项目栈识别 | Codex、DSH、Claude Code | 二期 P0、六期 P0（编码工作流） |
| 权限与审批 | 允许一次 / 本会话 / 始终；plan / ask / auto / 只读；危险命令提示；审批记录 | Claude Code、Codex、DSH、Cline | 二期 P0 |
| 沙箱 | 工作区写限制、命令沙箱、容器、网络策略 | Codex（seatbelt / landlock）、OpenHands（docker）、DSH | 二期 P1（基础边界）、三期加强 |
| 改动审阅 | diff 视图、接受 / 拒绝、checkpoint / rewind、快照 | Codex、Claude Code、Cline | 二期 P0 |
| 计划与任务 | plan mode、todo、goal、步骤进度、ask_user | DSH、Claude Code、Codex | 二期 P0（plan + todo） |
| 记忆 | 自动提炼、可编辑 / 删除 / 归档、作用域、来源、开关 | Claude Code、DSH（mcp-memory）、ChatGPT | 已有基础 → 三期 P0 |
| 知识库 / RAG | 文件上传 / 解析、切块、BM25 / 向量 / 混合、引用溯源、索引管理 | Dify、OpenHands、Cursor、DSH | 已有 BM25 → 三期 P0 |
| 技能与指令 | Skills、slash commands、rules（AGENTS.md / CLAUDE.md） | Claude Code、Codex、DSH、Cline | 四期 P0 |
| MCP | MCP client、stdio / HTTP、工具发现、资源 | Claude Code、Codex、DSH、Cline | 四期 P0 |
| 子 Agent | subagent、上下文隔离、委派、团队任务板 | DSH、Claude Code、Codex | 四期 P1 |
| 自动化 | 定时 / 周期任务、后台 jobs、webhook / trigger | Codex automations、DSH schedule、Claude routines | 四期 P1 |
| 可观察性 | run trace、工具 IO、耗时、token / 成本、上下文计划、导出 trace | DSH、OpenHands、Codex | 一期基础 → 二期完整 |
| 数据管理 | 本地 SQLite、备份、导入导出、数据目录、迁移 | Codex、OpenCode、Goose | 一期 P0 |
| 产品化 | onboarding、模板、快捷键、命令面板、i18n、自动更新、签名 | Codex、Claude Code | 一期 P0 + 五期 |
| 协作 / 云端 | 云任务、分享链接、远程、团队空间 | Codex Cloud、Claude Code web、OpenHands | 不做 / 5.8 单独评估 |
| 评测 | golden tasks、trace replay、benchmark | DSH、OpenHands | 四期 P1 |

### 3.3 三条结论

**必须具备（table stakes，不做就不像 harness）**

1. 云 + 本地多 provider 接入、连接测试、对话内切换
2. 线程管理：搜索 / 重命名 / 置顶 / 归档；重新生成 / 编辑重发 / 复制
3. 真实工具：工作区文件读写 + 终端命令 + 可验证的编码闭环
4. 电脑操控：对话驱动看屏 / 点按 / 输入，且每步受审批约束
5. 审批与权限模式 + 危险操作提示
6. diff 审阅 + 回滚
7. 上下文可视化 + 压缩
8. run trace（每步可看）+ 用量
9. 计划 / todo
10. 记忆 + 知识库 + 引用溯源
11. 导出 / 备份 / 数据可携带
12. 首次启动引导 + 自动更新 + 签名

**我们的差异化（值得投入）**

- 本地 / 云端模型一处切换（不是二选一）
- 运行过程默认可观察（trace / context / 记忆写入都能展开）
- 记忆 + 知识库是一等公民（很多 harness 要装插件才有）
- 中文 + 桌面 GUI（不用 CLI，不要求会写代码）
- 单文件 SQLite，好备份、好带走

**明确不做（至少在 v1.0 前）**

- 多 agent 团队 / 工作流画布（DSH workflow、Dify / n8n 那条路）
- 插件市场（四期后看情况）
- IDE 补全 / 重构（Cursor 的赛道）
- 自建云任务调度（Codex Cloud 的赛道）
- 多租户 SaaS（如有企业需求走 5.8）

---

## 4. 现状与差距（v0.2 → 目标）

### 4.1 v0.2 已经有的（底子不差）

| 能力 | 现状 | 评价 |
|---|---|---|
| 多轮对话 | Conversation → Message → Run；SSE 流式；停止 | 完整，UI 需要重做 |
| 工具循环 | JSON Schema 校验、并行、超时、取消；但只有 calculator / current_time | 框架有，工具是玩具级 → 二期补真实工具 |
| 上下文管理 | token 预算、自动摘要压缩、工具结果裁剪 | 后端完整，UI 没有可视化 → 一期 / 三期 |
| 记忆 v2 | 提炼 + 规则兜底 + 去重 + BM25 召回 + CRUD | 后端可用，入口混乱 → 三期收口 |
| 知识库 | 切块 + BM25 中文检索 + 文档管理 | 仅粘贴文本，无文件解析 / 向量 → 三期 |
| 模型接入 | OpenAI-compatible + Ollama 自动发现 | 无云端预设、无 key 安全存储、无连接测试 → 一期 |
| Agents | 系统提示词 + 工具 + 记忆范围 + 最大步数 | 可用，但被做成一级导航 → 一期收进设置 |
| 运行轨迹 | runs.steps + RunDetails | 有基础，展示塞在对话里 → 一期降级折叠、二期完善 |
| 桌面端 | Electron + utilityProcess 托管 gateway | 可用 |
| 测试 | 24 个 node:test 全过 | 继续维护，补 UI / E2E |

### 4.2 关键差距（按阶段）

| ID | 差距 | 归属 |
|---|---|---|
| G1 | 信息架构按后端模块铺开，7 个一级入口 | 一期 |
| G2 | 对话页 5 层 chrome，没有对话主流程 | 一期 |
| G3 | 无 onboarding；无模型时不会引导 | 一期 |
| G4 | 云端模型接入体验缺失（预设 / 密钥 / 测试 / 能力） | 一期 |
| G5 | 会话管理弱（搜索 / 置顶 / 归档 / 自动标题 / 重命名） | 一期 |
| G6 | 消息操作缺失（重新生成 / 编辑重发 / 复制 / 重试） | 一期 |
| G7 | 没有真实工具（文件 / 终端）与工作区 | 二期 |
| G8 | 没有审批 / 权限 / 沙箱 / 回滚 | 二期 |
| G9 | 知识库无文件上传、无 embedding / 混合检索、无引用 | 三期 |
| G10 | 记忆管理体验与质量 | 三期 |
| G11 | 无 MCP / Skills / 子 agent | 四期 |
| G12 | 无评测 / 回归与 trace 导出 | 四期 |
| G13 | 无自动更新 / 签名 / 遥测 | 五期 |

---

## 5. 迭代路线图

### 5.1 总览

建议节奏（单人 + AI 协作估算，按实际调整）：一期 3–4 周、二期 3–4 周、三期 2–3 周、四期 3–4 周、五期 2–3 周、六期 2–3 周。

---

### 5.2 一期（v0.3）：产品骨架 + 对话主流程

**目标**：把产品从"功能控制台"重做成"对话工作台"。不新增重能力，只做减法 + 主流程打磨 + 云端模型接通。

**用户故事**：我是个新用户，装了 Glass Harness，打开就能选 / 配一个模型（本地 Ollama 或云端 API），3 分钟内发出第一句话并拿到流式回答；下次打开还能接着上次的会话聊。

#### A. 信息架构与页面

- [x] **A1** 导航重做：一级只剩「对话 / 资料 / 设置」；删除总览页、hero、指标卡、全局状态栏、英文 eyebrow
- [x] **A2** 首页 = 对话：有上次会话就自动打开；否则进入空会话输入框（不再要求先点新对话再选 Agent）
- [x] **A3** 对话页布局重做：顶栏只留 会话标题 · 助手名；模型 chip 与上下文指示器放进输入框；删除 runtime 常驻条
- [x] **A4** 右侧三张卡不再常驻：系统提示词 / 工具 / 配置收进「设置」与运行详情（默认隐藏）
- [x] **A5** 二级页面归位：Agents → 设置-助手；模型 → 设置-模型；知识库 / 记忆 → 资料；设置 → 设置
- [x] **A6** 视觉系统 v1：颜色 / 字号 / 间距 token；中性色 + 1 accent；去掉毛玻璃、光斑、渐变按钮、装饰 badge；正文 15px，最小 12px
- [x] **A7** 全站文案中文化、去 jargon（见附录 B 术语表）

#### B. 对话体验

- [x] **B1** 消息排版：用户消息淡底色气泡；助手消息无气泡全宽 Markdown；代码块高亮 + 复制；删除 USER / ASSISTANT 小标签
- [x] **B2** 输入框：自动增高、Enter 发送、Shift+Enter 换行、发送 / 停止态、禁用态说明、草稿保留
- [x] **B3** 消息操作：复制、重新生成、编辑后重发（用户消息）、失败重试
- [x] **B4** 空态 / 加载 / 错误态：未配模型 → 引导；无会话 → 示例任务；流式失败 → 可重试错误卡
- [x] **B5** 上下文指示器：输入框旁小环，hover 显示 已用 / 窗口（估算 / 实测）；不再常驻整条
- [x] **B6** 运行详情折叠：保留现有 RunDetails（步骤 / 工具 / 记忆 / 用量），默认收起，失败时自动展开；工具卡片内联显示
- [x] **B7** 自动滚动与"回到底部"：流式时跟随，用户上滚后不被强行拉回

#### C. 会话管理

- [x] **C1** 会话列表：按 今天 / 昨天 / 7 天内 / 更早 分组；当前会话高亮
- [x] **C2** 新建 / 重命名 / 删除（二次确认）/ 置顶 / 归档
- [x] **C3** 会话搜索（标题 + 内容，SQLite LIKE / FTS）
- [x] **C4** 自动标题：首轮对话后用小模型 / 规则生成标题（失败不阻塞）
- [x] **C5** 会话排序：置顶优先，其余按更新时间

#### D. 模型接入（本地 + 云端）

- [x] **D1** Provider 预设：DeepSeek、OpenAI、OpenRouter、SiliconFlow、DashScope（OpenAI 兼容模式）、Moonshot 等（首批 4–6 个，可增删）
- [x] **D2** 自定义 OpenAI-compatible：base_url + model 名 + API Key + context window + 能力标签（tools / vision / reasoning）
- [x] **D3** 连接测试：一键验证 base_url + key + model 是否可用，失败给出可读原因
- [x] **D4** 密钥安全：云端 API Key 存 OS Keychain（Electron safeStorage），DB / 日志不落明文；保留 env 引用方式
- [x] **D5** 模型发现：Ollama 自动发现（已有）；云端若支持 `/models` 则拉取列表，否则手填
- [x] **D6** 对话内模型切换：输入框旁 chip；切换只影响后续请求，保留历史
- [x] **D7** 默认模型 & 助手：首次引导选择；之后新对话默认沿用

#### E. 首次启动引导（Onboarding）

- [x] **E1** 首次启动向导：① 选"本地 Ollama"或"云端 API" ② 填 key / 测试连接 ③ 选默认助手 ④ 完成
- [x] **E2** 没有任何模型时：对话页给出"去配置模型"的单一行动按钮
- [x] **E3** 示例任务（3 条可点击 starters）

#### F. 数据与设置

- [x] **F1** 设置页重构：模型 / 助手 / 工具 / 数据与备份（含「关于 / 诊断信息」折叠）
- [x] **F2** 数据目录显示与修改（重启生效提示）
- [x] **F3** 导出：单个会话导出 Markdown / JSON；全量备份（SQLite `VACUUM INTO`）
- [x] **F4** 重置数据（二次确认）
- [x] **F5** 诊断信息折叠：版本、存储路径、gateway 日志入口（从主界面挪进设置）
- [x] **F6** 快捷键：新对话、聚焦输入框、命令面板（可选 Cmd+K）

#### G. 质量

- [x] **G1** 回归测试 + 新功能单测；关键流程手工验收清单
- [x] **G2** 空态 / 错误态 / 加载态逐页过一遍
- [x] **G3** README / CHANGELOG 更新

#### H. 记忆与知识库（核心能力，一期收口 + 设计）

- [x] **H1** `资料` 页重做：知识库 / 记忆 两个 tab；保留现有能力（知识库列表 / 添加文档 / 检索测试；记忆列表 / 搜索 / 新建 / 编辑 / 归档 / 删除）
- [x] **H2** 记忆与知识库设计定稿：[docs/memory-knowledge-design.md](memory-knowledge-design.md)（分层、数据模型、写入 / 召回、引用、隐私、分期）
- [x] **H3** 保留对话内"本次写入记忆"提示（MemoryChips），不打扰主流程

**明确不做（一期）**：真实文件 / 终端工具、工作区、审批、MCP、Skills、向量检索（三期）、子 agent、多用户、自动更新。记忆 / 知识库一期只做 UX 收口与设计，检索升级放三期。

**一期验收标准**

1. 全新用户（未配置任何模型）按引导 3 分钟内完成首次对话。
2. 打开 app 默认进入对话；一级导航 ≤ 3；对话页 ≥ 80% 面积属于消息 + 输入框；无 9–11px 字号；无英文 eyebrow。
3. 能配置 DeepSeek 或任意 OpenAI-compatible 云端模型并完成对话；API Key 不以明文出现在 DB、日志。
4. 会话可新建 / 重命名 / 搜索 / 置顶 / 删除；刷新 / 重启后仍在。
5. 回答可复制 / 重新生成；失败可重试；生成中可停止。
6. 上下文占用可见（小环 + hover）；运行详情可展开查看工具 / 步骤 / 用量。
7. 可导出单会话；可做一次数据库备份。
8. `pnpm test` 全绿 + 新增测试通过 + 手工验收清单打勾。

**一期指标**

- 首次成功对话耗时（打开 → 第一句回答）中位数 < 3 分钟
- 新用户首日成功对话率 ≥ 80%
- 会话 → 发送消息转化率 ≥ 70%
- 前端未捕获错误 = 0；首 token 时间（本地 / 云分别）记录 p50 / p95

---

### 5.3 二期（v0.4）：工作区 + 工具执行 + 权限

**目标**：从"能聊"变"能干活"。给 agent 一个工作区、真实工具和安全边界。

**用户故事**：我把 agent 指向一个项目目录，说"找到这个 bug 修了，再跑测试"，它读文件、给方案、改文件（我审批）、跑命令、把 diff 和测试结果给我；不满意我能回滚。

#### A. 工作区（Workspace）

- [x] **A1** 选择本地目录作为工作区；对话绑定工作区；顶栏显示工作区名
- [x] **A2** 文件树 / 文件搜索面板（可折叠）；点击文件预览
- [x] **A3** 路径边界：默认禁止读写工作区外的文件；越界需明确审批
- [x] **A4** 工作区管理：最近工作区、移除、只读模式
- [x] **A5**（P1）Git 感知：当前分支、变更文件列表（文件面板显示分支 / 变更数；支持「新建工作树」并切换为工作区）

#### B. 内置工具（Tool Registry 扩展）

- [x] **B1** `list_dir` / `glob` / `grep`（在 workspace 内搜索）
- [x] **B2** `read_file`（支持 offset / limit；大文件保护）· `read_image`（元信息 + vision 模型当轮多模态注入）
- [x] **B3** `write_file`
- [x] **B4** `edit_file`（字符串替换 / 行编辑）；`apply_patch`（unified diff）
- [x] **B5** `run_command`：shell（zsh / bash），工作目录、超时、输出流式、退出码、输出截断
- [x] **B6** 保留 calculator / current_time；工具注册表支持按 Agent 开关（已有 tool_names）
- [x] **B7** 工具输出治理：超长结果裁剪 / 落盘（spill），不撑爆上下文
- [x] **B8** `ask_user_question`：工具里向用户提一个问题，等回答继续
- [x] **B9**（P1）`web_search` / `web_fetch`（Tavily / Brave / DuckDuckGo 兜底；web_fetch 只允许 http/https，默认拒绝本机 / 内网地址防 SSRF）

#### C. 审批与权限

- [x] **C1** 审批卡：允许一次 / 本会话总是允许 / 拒绝；显示工具名、参数摘要、风险提示
- [x] **C2** 权限模式（每对话可切换）：只读 / 每步询问 / 自动（仅工作区内）
- [x] **C3** 危险命令提示：rm -rf、sudo、chmod、curl | sh、网络外发等 → 强制确认
- [x] **C4** 记住选择：按工具 + 作用域（会话 / 工作区 / 全局）持久化
- [x] **C5** 审批 / 拒绝写进 run trace
- [x] **C6**（P1）基础沙箱：工作区边界 + 环境变量白名单 + 超时 / 进程组回收（macOS sandbox-exec 已接入，`HARNESS_SANDBOX=off` 可关闭；写入限制在工作区 / 临时目录 / 缓存目录）
- [x] **C7** 审批超时 / 取消：用户离开时 run 进入 waiting_approval，不自动放行

#### D. 改动审阅与回滚

- [x] **D1** 文件改动 → diff 卡片（unified diff，文件级 + 行级）
- [x] **D2** 接受 / 回滚（run 级 checkpoint：记录改动前快照 / git patch）
- [x] **D3** 变更文件汇总条（类似 Codex review）；点击跳转 diff
- [x] **D4** run 前自动快照；回滚后状态可复现
- [x] **D5** 产物面板：文件树 / 预览 / 引用到输入框（文件预览 + 「在文件夹中显示」通过 Electron shell.openPath）

#### E. 计划与任务

- [x] **E1** Plan 模式：先产出计划（不执行），用户确认后执行
- [x] **E2** todo_write：任务清单可视化（pending / in_progress / done）
- [x] **E3** 运行进度：当前步骤、已用时间、可停止
- [x] **E4** 失败重试 & 自我纠错：工具失败回传模型继续（已有循环）；重试额度

#### F. 上下文增强

- [x] **F1** `@文件` / `@目录` 引用（选择器，注入路径与摘要）
- [x] **F2** `@会话` 引用（把某段历史作为上下文）
- [x] **F3** 手动 compact（"压缩一下上下文"按钮 / 命令）
- [x] **F4** 上下文明细面板：系统提示 / 工具 / 记忆 / 知识 / 历史 各占多少
- [x] **F5** 工具结果裁剪策略可配置

#### G. 可观察性

- [x] **G1** run 时间线：每步（context / model / tool / approval / memory）可点击看详情
- [x] **G2** 导出 trace（Markdown / JSON）；复制 run id
- [x] **G3** 每 run token 用量与耗时汇总

#### H. 质量

- [x] **H1** 工具单测：路径越界、超时、取消、超大输出、审批拒绝
- [x] **H2** E2E：在工作区完成 读→改→跑 的脚本化验收
- [x] **H3** 安全评审清单：命令注入、路径穿越、符号链接、密钥泄漏

**二期验收标准**

1. 在工作区完成一个真实任务：定位问题 → 修改文件 → 运行测试 → 输出 diff 与结果，全程可审批。
2. "每步询问"模式下，任何写入 / 命令执行前都有审批；拒绝后模型继续且不产生改动。
3. 改动可一键回滚到 run 前；回滚后文件逐字节恢复。
4. 取消运行能中止正在执行的命令（子进程无残留）。
5. 超长工具输出不会导致上下文超限或 UI 卡死。
6. trace 能导出，另一个工程师能读懂（Markdown）。

**二期指标**

- 含工具调用的会话占比（目标 ≥ 30% 活跃会话）
- 工具调用成功率 ≥ 90%
- 审批通过率、每任务平均审批次数（目标 ≤ 3）
- 回滚使用次数 / 任务；工具平均耗时 p95

---

### 5.4 三期（v0.5）：记忆 + 知识库 + 上下文

**目标**：让重复使用产生复利：记住偏好、沉淀知识、上下文可控。

#### A. 记忆 v3

- [x] **A1** 自动提炼开关（全局 `MEMORY_EXTRACTION` / 单对话 `conversation.memoryMode`）；提炼结果 MemoryChips 提示
- [x] **A2** 记忆管理：列表 / 搜索 / 编辑 / 删除 / 归档 / 恢复（已有基础，重做 UX）
- [x] **A3** 作用域：全局 / 工作区 / 助手
- [x] **A4** 记忆来源：metadata.conversationId + 「查看来源对话」链接
- [x] **A5** 去重 / 冲突处理（已有 Jaccard，补 UI 提示）；一键清理
- [x] **A6** 记忆导出 / 导入（`GET /api/memory/export`、`POST /api/memory/import` + 资料-记忆按钮）
- [x] **A7** 隐私开关：哪些记忆 / 知识允许发给云端模型

#### B. 知识库 v2

- [x] **B1** 文件上传：md / txt / html / json / csv / pdf / docx（网关本地解析，前端可拖拽）
- [x] **B2** URL 导入（可选 P1）
- [x] **B3** 文档管理：更新 / 删除 / 重新索引 / 索引状态与进度
- [x] **B4** Embedding 接入：Ollama embeddings / OpenAI-compatible embeddings
- [x] **B5** 混合检索：BM25 + 向量，可调权重；性能达标
- [x] **B6** 引用溯源：context 步骤 / SSE 带 `knowledgeSources`；回答下方引用来源可展开原文片段（编号 [n] 对应）
- [x] **B7** 知识库挂载：助手级 `knowledgeBaseIds`（UI 可勾选）+ 会话级覆盖字段（API）；不选 = 全部
- [x] **B8** 检索测试面板（已有基础，重做）

#### C. 上下文管理

- [x] **C1** 上下文详情面板：系统提示 / 记忆 / 知识 / 工具 / 历史 各自 token 占比（二期已做，三期沿用）
- [x] **C2** 查看当前滚动摘要 + 手动压缩（compact）按钮（详情浮层显示摘要，压缩后提示条数）
- [x] **C3** 预算与窗口设置：默认按模型 context window 自动算；上下文浮层可覆盖窗口（`contextWindowOverride`）
- [x] **C4** 压缩质量：摘要失败降级在时间线标注「压缩失败，已降级截断」；摘要 prompt 要求保留关键事实
- [x] **C5** `@kb:<id>` 知识库速览 / `@memory:关键词` 记忆引用；@ 提及弹层包含知识库与记忆提示

**三期验收标准**

1. 第二次对话无需重复说明偏好，且用户能在"资料-记忆"里看到 / 修改 / 删除它。
2. 上传 10 篇文档后提问，回答带 [1] 引用且可点回原文。
3. 混合检索 1000 chunks p95 < 800ms；无 embedding 时自动退回 BM25。
4. 上下文详情面板数字与真实预算一致；手动压缩后摘要生效。
5. 关闭自动记忆后不再写入；删除记忆后不再被召回。

**三期指标**

- 记忆命中 / 采纳率
- 知识问答引用点击率
- 检索 p95 时延
- 重复提问率下降

---

### 5.5 四期（v0.6）：扩展生态 + 可验证

**目标**：可扩展（MCP / Skills / 子 agent）+ 可验证（trace 回放 / 评测）。

- [x] **A1** MCP 客户端：stdio / HTTP；配置管理（增删、启用 / 停用、状态）
- [x] **A2** MCP 工具自动发现并进入工具列表；复用审批与权限
- [x] **A3** MCP 资源读取（list / read resources）
- [x] **A4** Skills：扫描 SKILL.md（用户级 / 项目级），按需加载；技能列表与开关
- [x] **A5** Slash commands：内置 /new /compact /plan /model /agent /clear；自定义命令
- [x] **A6** Rules：AGENTS.md / 项目规则 / 用户规则自动注入
- [x] **A7**（P1）子 agent：独立上下文委派、并行、结果回传
- [x] **A8**（P1）自动化：定时任务 / 后台 jobs（先做手动触发的 job）
- [x] **A9**（P1）评测：golden tasks、trace 回放、回归报告
- [x] **A10**（P2）技能 / 插件导入导出；插件市场（内置精选目录 + 插件包导入导出，离线可用）

**四期验收标准**

1. 接入一个官方 MCP server 后，其工具可被模型调用并走审批。
2. 一个 SKILL.md 被识别并按需加载生效。
3. 可回放一条历史 run 做回归；评测脚本可重复执行。
4. 子 agent 任务不污染主会话上下文，结果可汇总。

---

### 5.6 五期（v1.0）：分发 + 商业化

**目标**：能装、能更新、能持续交付。

- [x] **A1** 打包：macOS arm64 / x64 签名 + 公证；Windows x64（需要 Windows 构建机）—— 构建配置与 dmg / zip 产物已验证；**签名 / 公证需证书环境变量**（本机无证书，未实际签名）；Windows NSIS 配置就绪，待 Windows 构建机验证
- [x] **A2** 自动更新（Electron updater）+ 版本检查 + 更新说明 —— electron-updater 接入 + 设置→通用更新 UI + latest-mac.yml 生成；需部署更新源并配置 URL 后做真实升级回归
- [x] **A3** Onboarding 2.0 / 模板 / 示例任务库 —— 8 个中英双语模板（4 类）、欢迎页模板库、引导完成页可直接选模板开始
- [x] **A4** 主题（浅色）+ i18n（中 / 英）—— 深色 / 浅色 / 跟随系统主题；i18n 覆盖主框架 / 欢迎页 / 设置通用 / 引导 / 斜杠命令（旧面板正文仍为中文，逐步补齐）
- [x] **A5** 崩溃与遥测（opt-in）、反馈入口 —— 本地诊断（opt-in，不自动上传）、启动耗时、复制诊断信息、打开日志目录、反馈入口
- [x] **A6** 文档站 / CHANGELOG / 发布说明 —— `docs/site/index.html`、`docs/releases/v1.0.0.md`、`docs/release.md`、CHANGELOG / README
- [ ] **A7** 商业：开源核心 + Pro（云同步 / 团队 / 托管额度）+ 企业私有化（服务器版）—— 待拍板（方案见 `docs/business-model.md`）

**五期验收标准**：官网下载 dmg → 安装 → 引导 → 首次对话 → 自动更新可用；崩溃率 / 启动耗时达标。

---

### 5.7 六期（v1.1）：Computer Use + 编码闭环

**目标**：让 Glass Harness 既能「在对话里把代码任务做完」，也能「根据对话真正操作电脑」。不是增加两个聊天模板，而是把工具、权限、视觉回传、项目检查、验证和轨迹连成可工作的闭环。

**用户故事**

- 编码：我把对话绑定到一个项目目录，说“实现这个需求并跑测试”，编码助手先检查项目结构和 Git 状态，再读代码、写多文件改动、运行检查、给出 diff 和验证结果；不满意可以回滚。
- 电脑操控：我说“打开这个应用，帮我把设置改成……”，助手先看当前屏幕，确认当前应用，再在审批下打开应用、点击、输入、按键和滚动；每一步都能在运行轨迹中看到参数和结果。

#### A. Computer Use（对话驱动桌面操控）

- [x] **A1** 统一 `computer` 工具：支持 `state` / `screenshot` / `list_apps` / `open_app` / `open_url` / `click` / `type` / `key` / `scroll` / `drag`；macOS 使用系统自带 `screencapture`、CoreGraphics 事件与 System Events，不依赖额外安装的鼠标工具
- [x] **A2** 视觉闭环：截图保存到本地数据目录，返回逻辑屏幕尺寸、像素尺寸、缩放比例、当前前台应用；模型声明 `vision` 时，把截图作为下一轮多模态输入注入；未声明视觉能力时明确提示“只看得到元信息，无法看图”
- [x] **A3** 对话可用：默认助手内置启用 `computer`；工具描述明确说明“先 state / screenshot，再操作，操作后再截图确认”；支持坐标使用截图像素或屏幕逻辑点两种空间
- [x] **A4** 安全与审批：`readonly` 一律拒绝；`ask` 模式下每次电脑操作单独确认，不提供永久放行；`auto` 模式下才直接执行；审批卡显示动作摘要、坐标 / 文本参数和风险说明
- [x] **A5** 权限与错误：`state` 返回辅助功能权限状态；无权限、非 macOS、命令超时、应用不存在、坐标越界、无法看到屏幕等情况给出可执行的中文提示；截图失败 / 疑似空白时给出屏幕录制权限提示
- [x] **A6** 可观察与预览：工具卡片展示动作参数和结果，截图结果在卡片内显示本地预览；截图文件不进入模型上下文原始 JSON，只注入受控图片消息
- [x] **A7** 测试：工具 schema、动作摘要、权限策略、坐标映射、平台不支持和模拟错误单测；macOS 真实 smoke 验证 `state`、`list_apps`、`screenshot`（验证尺寸 / 文件 / 权限返回，不自动点击用户界面）

#### B. 代码编写闭环（编码助手）

- [x] **B1** 内置「编码工程师」助手：24 步上限、编码专用系统提示词、项目检查 / 文件读写 / 补丁 / 终端 / 待办 / 子 agent 工具；新库种子与已有库迁移都能获得该助手
- [x] **B2** `inspect_project` 工具：识别语言分布、项目清单（package.json / pyproject.toml / Cargo.toml / go.mod 等）、可用脚本、Git 分支与变更摘要，供编码助手先摸清项目再动手
- [x] **B3** `git_status` / `git_diff` 只读工具：返回分支、工作区 / 暂存区变更、可选路径过滤的 unified diff；只读模式可用，不触发审批
- [x] **B4** 对话欢迎页增加工作区代码模板：「在当前工作区实现需求」「定位并修复测试失败」「重构并跑通检查」；保留原有代码审查 / 报错解释模板
- [x] **B5** 助手设置增加「编码助手预设」：新建助手时可一键填入编码系统提示词、24 步上限和完整编码工具集
- [x] **B6** 工具设置页补充编码与 Computer Use 两组说明，明确工作区、权限模式、视觉模型和 macOS 辅助功能 / 屏幕录制权限前提
- [x] **B7** 集成测试：假模型驱动 `inspect_project → write_file → run_command 测试 → git_diff` 的编码闭环；验证文件改动、测试结果、diff、trace 与回滚均正常

#### C. 模型设置交互修复

- [x] **C1** 优化「模型能力」选择按钮：统一高度与点击区域、文字不拆行、选中态用明确勾选图标 + 高亮，宽屏四列、窄屏自动换行；保持原生 checkbox 的键盘可达性与可访问名称

**六期验收标准**

1. 在一个真实工作区里，用内置编码工程师完成“读项目 → 改代码 → 跑测试 → 看 diff”；改动可一键回滚，测试命令和结果留在 run trace 中。
2. 新建或迁移后的数据库均能看到「编码工程师」助手；默认助手和编码助手不会因升级丢失已有工具配置。
3. 在对话中要求执行 GUI 操作时，模型可调用 `computer` 完成看屏、打开应用、点击、输入、按键、滚动；使用视觉模型时可读取截图，非视觉模型会得到明确限制提示。
4. 只读模式拒绝全部 Computer Use；每步询问模式对每次电脑操作弹审批且不可永久记住；自动模式直接执行。审批拒绝后不产生任何鼠标键盘事件。
5. Computer Use 工具轨迹记录动作、参数、耗时、执行结果和截图路径；截图预览可在工具卡片中查看。
6. 「模型能力」四个选择按钮在宽 / 窄布局下均为统一横向按钮，文字不竖排、不溢出，键盘可切换且选中态明确。
7. `pnpm test`、`pnpm build`、web / gateway lint 通过；macOS 真实 smoke 验证系统能力与权限诊断。

---

### 5.8 独立泳道：服务器 / 团队版（可选，看需求）

**触发条件**（出现任一再启动）：多用户共享同一批会话 / 知识库；一台机器或盒子多人用；企业要 SSO / 审计 / 配额；需要团队协作。

**范围**：Postgres + 鉴权 / 用户 + 租户隔离 + RBAC + 审计 + 共享知识库 + 配额 / 用量；复用 service 层，独立 storage 实现（所以从一期起 repository 边界保持 async 友好）。

> 注意：**云端模型 ≠ 需要服务器版**。桌面版接云端模型仍然是本地 SQLite。

---

## 6. 一期 Sprint 计划（历史记录）

> 原则：先框架（能看见主线），再体验（对话顺手），再接通（模型），最后收口（管理 / 导出）。

| Sprint | 主题 | 内容 | 出口 |
|---|---|---|---|
| S0 | 拍板 + 冻结 | 回答第 10 节 Open Questions；截 v0.2 全量截图存档；定 design tokens | 决策记录写入本文档 |
| S1 | 骨架 | A1–A7；对话页布局；会话自动打开；删总览 / 顶栏 | 首页像 Claude / Codex 的"对话产品"；review 通过 |
| S2 | 对话体验 | B1–B7；C1–C2 | 新对话 → 流式 → 停止 → 重生成 → 重试全通；截图对比 |
| S3 | 模型 + 引导 | D1–D7；E1–E3 | 新用户按引导完成第一次云端或 Ollama 对话；key 安全 |
| S4 | 会话 + 收口 | C3–C5；F1–F6；G1–G3 | 全部验收标准打勾；发 v0.3 |

每个 Sprint 结束：demo + 截图 + 打勾 + 更新 CHANGELOG。

---

## 7. 产品化 DoD（每个功能都适用）

- [ ] 有 loading / empty / error / 取消 状态
- [ ] 键盘可达；焦点可见；中文文案
- [ ] 前端不出现未处理异常；错误给人话 + 下一步
- [ ] 后端有 Zod 校验与单测；关键路径有集成测试
- [ ] 数据变更走 migration（版本化）；可回滚
- [ ] 涉及外部调用：超时、重试、取消、密钥安全
- [ ] 更新 CHANGELOG；必要时更新 README
- [ ] 有可复现验收步骤（命令或脚本）

---

## 8. 指标体系

| 层 | 指标 | 目标 |
|---|---|---|
| 北极星 | 每周成功完成的任务数（有回答且用户继续 / 标记完成） | 持续上升 |
| 激活 | 首次成功对话耗时 | < 3 分钟 |
| 激活 | 新用户首日成功对话率 | ≥ 80% |
| 留存 | 次日 / 7 日回访 | 记录基线，逐期提升 |
| 质量 | 运行失败率（未恢复） | < 2% |
| 质量 | 工具调用成功率 | ≥ 90%（二期起） |
| 体验 | 首 token 时延 p50 / p95 | 按模型基线记录 |
| 成本 | 每会话 token / 成本 | 可见、可导出 |
| 信任 | 审批拒绝后正确停止率 | 100%（二期起） |

---

## 9. 风险与应对

| 风险 | 表现 | 应对 |
|---|---|---|
| 范围爆炸 | 每期都想加功能，回到"什么都有什么都不精" | 铁律 1：本期清单外不做；新想法进 backlog 标阶段 |
| 安全 | 工具能执行命令 / 改文件，真会破坏数据 | 默认"每步询问" + 工作区边界；危险命令强确认；快照回滚 |
| 平台差异 | Windows 的 shell / 路径 / 沙箱不同 | 二期先 macOS；shell / 路径抽象；Windows 排五期 |
| 模型差异 | 不同 provider 的 tool call / 流式 / 报错格式不一 | provider 适配层 + mock + 真实 smoke test（每家一条） |
| 上下文成本 | 云模型按 token 计费，长上下文烧钱 | 显示用量；压缩；预算上限提示 |
| 依赖约束 | node:sqlite 在 Node 24 仍 Active development；默认 node 可能 < 24 | 固定 Electron / Node 版本；README / 引导检查；备选 better-sqlite3 |
| 迁移成本 | 以后要做服务器版 | repository 接口 async 友好；SQL 收口在 repository |
| 单点数据 | 本地 db 损坏 / 误删 | 自动备份（每日 / 每次退出）+ 导出 |
| 电脑操控安全 | 误点、误输入、读取敏感屏幕或应用状态失控 | 默认只读 / 每步询问；Computer Use 每次单独审批、不永久放行；截图仅存本地；只允许模型显式调用并全程留痕 |
| Computer Use 能力差异 | 非视觉模型看不懂截图，macOS 未授权辅助功能 / 屏幕录制 | 工具明确返回权限和能力诊断；视觉模型注入截图；无权限时不伪造成功；Windows 另排期 |

---

## 10. 已拍板决策（2026-12-23）

| # | 问题 | 决策 | 对路线图的影响 |
|---|---|---|---|
| Q1 | 产品定位 | **通用 agent 工作台，并可以延伸为编码 agent** | 二期工具先做文件 + 终端（编码是最高频场景）；通用任务同样是一等公民 |
| Q2 | 一期平台 | **一期 macOS；Windows 后续继续做** | Windows 打包排到五期前；从二期起 shell / 路径 / 沙箱注意跨平台抽象 |
| Q3 | 首批云端 provider | **按建议：OpenAI-compatible 系（DeepSeek、OpenAI、OpenRouter、硅基流动）为主**；Anthropic / Responses 协议二期 | 一期 D1 按此实现；D2 自定义 OpenAI-compatible 保留；D4 密钥安全仍为 P0 |
| Q4 | 团队 / 服务器版时间点 | **先不做** | 5.8 泳道挂起；SQLite 是唯一存储，只保持 repository 边界（async 友好） |
| Q5 | 开源 / 商业化 | **先不做** | 不写商业模式代码；五期再议 |
| Q6 | 记忆 / 知识库 | **是 harness 的核心：要设计、也要做** | 新增 [docs/memory-knowledge-design.md](memory-knowledge-design.md)；一期收口入口 + 基础 UX 重做；三期做记忆 v3 / 知识库 v2 增强 |
| Q7 | Computer Use + 写代码 | **两项都作为 v1.1 六期能力开发** | 新增 5.7：统一 `computer` 工具、视觉回传、逐次审批；新增编码工程师、项目检查、Git diff、工作区模板与编码闭环测试 |

**决策带来的范围调整**

- 一期新增 **H. 记忆与知识库（核心能力，一期收口 + 设计）**：`资料` 页重做（知识库 / 记忆两个 tab，保留现有能力）+ 设计文档定稿。
- 记忆 / 知识库不再只是"收口入口不投入"：三期是正式的能力建设期（文件上传、embedding、混合检索、引用溯源、作用域、来源）。
- 一期不做服务器版、不做商业化；所有数据仍在本地 SQLite，云端模型只是 provider。
- 六期（v1.1）把“会写代码”和“能操作电脑”从零散工具升级为可验收的完整能力：编码助手负责工作区交付，Computer Use 负责真实桌面操作，两者都复用现有 Run / Tool / Approval / Trace 底座。

---

## 11. 进展记录

### 2026-12-23 · 一期开工（S1 骨架 + S2 部分对话体验）

**已完成**

- 信息架构：一级导航 7 → 3（对话 / 资料 / 设置）；删除总览页、hero、指标卡、全局状态栏、英文 eyebrow、runtime 常驻条（A1–A7）
- 对话页：新布局（极简顶栏 + 消息流 + 输入框）；用户气泡 / 助手全宽 Markdown；无 USER / ASSISTANT 标签；上下文小环 + hover；运行详情默认折叠；工具卡片内联（B1、B2、B4–B7）
- 会话：今天 / 昨天 / 7 天内 / 更早 / 已置顶 分组；新建 / 重命名 / 删除 / 置顶 / 归档 / 已归档区；自动标题（运行时已有并验证）；置顶优先排序（C1、C2、C4、C5）
- 首页：`/` 自动打开最近会话；`/chat` 欢迎页 + 示例任务；无会话直接输入即可创建（A2、B4）
- 模型：添加模型表单内置服务商预设（DeepSeek / OpenAI / OpenRouter / 硅基流动 / DashScope / Ollama / 自定义）（D1）
- **对话内模型切换**：`conversations.model_id` 覆盖（迁移 v2）；输入框旁模型选择器；切换只影响后续请求（D6）
- 置顶：`conversations.pinned`（迁移 v2）+ 侧栏操作 + 列表排序（C2、C5）
- 资料页：知识库 / 记忆 两个 tab 重做（H1、H3）；设计文档 [memory-knowledge-design.md](memory-knowledge-design.md) 定稿（H2）
- 视觉系统 v1：中性色 + 单一 accent、12 / 13 / 15 / 20 / 26 字号阶梯、去掉玻璃拟态 / 光斑 / 渐变按钮 / 装饰 badge
- 旧地址兼容：`/overview`、`/models`、`/agents`、`/knowledge`、`/memory` 重定向到新位置

**验证**

- `pnpm test`：24 / 24 通过
- `pnpm --filter @agent-harness/web build`：通过
- 浏览器实测：新对话 → 直接输入 → Enter 创建会话 → 流式回答 → 落库 → 侧栏更新；无 console error
- API 实测：`PATCH /api/conversations/:id { pinned, modelId }` 生效；列表按置顶优先排序；测试会话已删除

### 2026-12-23 · 一期收尾（v0.3 完成）

**本轮补齐**

- **B3 消息操作**：后端新增 `POST /api/conversations/:id/messages/:messageId/rerun`（复用用户消息、删除其后旧回复、重新流式生成）；前端「重新生成」「编辑后重发」「失败重试」都用它；编辑框 + hover 编辑按钮
- **C3 会话搜索**：`GET /api/conversations?q=` 同时匹配标题与消息内容（SQLite LIKE，转义 `%` / `_`）；侧栏输入防抖 220ms 走服务端搜索
- **D2 模型能力**：迁移 v3 给 `models` 加 `capabilities`（tools / vision / reasoning）；模型表单可勾选；关闭「工具调用」时运行时不再向模型发送工具定义
- **D3 连接测试**：`POST /api/models/test`（真实一次 `chat/completions` 探活，20s 超时，401/403/404/429/5xx 可读原因）；模型列表行和表单里都可测试
- **D4 密钥安全**：网关内存密钥表 + `GET/PUT/DELETE /api/models/:id/secret(s)`；Electron 主进程用 `safeStorage` 加密存 `credentials.json`，通过 utilityProcess 消息 / 启动 env 注入网关；独立网关/开发模式落 `dataDir/secrets.json`（0600）。DB / 日志不存明文，仍保留 `apiKeyEnv` 环境变量方式
- **D5 模型发现**：`POST /api/models/discover-remote` 调服务商 `/models` 拉取列表（表单可点选）；Ollama 自动发现保留
- **D7 默认模型 / 助手**：首次引导选择后写入本地偏好；`/` 新对话与「新对话」默认沿用（`defaultAgentId` / `defaultModelId`）
- **E1–E3 首次启动引导**：4 步向导（选来源 → 配置 / 测试连接 / 拉取模型 → 选默认助手 → 完成）；支持本机 Ollama、云端 API、已有模型、跳过；无模型空态单一行动按钮 + 3 条示例任务
- **F1–F6 数据与设置**：设置页 4 tab（模型 / 助手 / 工具 / 数据与备份）；数据目录可改（写 settings.json，重启生效）；`POST /api/backup`（VACUUM INTO）+ 备份列表；单会话导出 MD / JSON；重置数据（输入 RESET + 二次确认）；诊断信息折叠（版本 / gateway / 数据文件 / 日志 / 设置文件）；`⌘K` 命令面板 + `⌘⇧O` 新对话 + 聚焦输入框 / 搜索
- **G1–G3 质量与文档**：新增 3 个集成测试（搜索 / 重跑 / 能力+测试+发现+密钥+备份+导出），测试总数 24 → 27；全站 loading / 空态 / 错误态复查；README / CHANGELOG / 版本号（0.3.0）更新

**验证**

- `pnpm test`：27 / 27 通过
- `pnpm --filter @agent-harness/web lint` / `gateway lint`：通过
- `pnpm build`：通过（contracts / db / gateway bundle / web）
- 浏览器实测：首次引导（已有模型路径）→ 完成；`⌘K` 命令面板；侧栏按内容搜索命中；新对话 → 发送 → 重新生成 → 编辑「香蕉」并重发 → 消息落库；模型「测试」显示连接成功（233ms）；数据与备份页渲染正常、无 console error
- API 实测：模型测试 `{ok:true, latencyMs:233}`；discover-remote 返回 5 个 Ollama 模型；临时模型密钥写入后 `secrets.json` 为 `-rw-------`，删除模型后密钥同步清除；backup 生成 `harness-backup-20261223-114627-612.db`（139264 B）
- 清理：测试会话已删除、临时模型与测试密钥已删除

**一期状态：v0.3 全部 Checkbox 完成（127 / 127）；进入二期前先做一次真实云端模型的端到端验收（需要用户提供 API Key）。**

---

### 2026-12-23 · 二期（v0.4）主体完成

**数据与后端**

- 迁移 v5：新增 `workspaces`、`file_changes`、`approval_rules`、`approvals` 表；`conversations.workspace_id`、`conversations.permission_mode`（readonly / ask / auto）；默认助手 Glass Assistant 自动补齐新工具
- 工作区 API：`GET/POST/DELETE /api/workspaces`、`GET /api/workspaces/:id/tree|file|git`、`GET /api/fs/list`（目录浏览器）
- 工具（11 个新增）：`list_dir` `glob` `grep` `read_file` `write_file` `edit_file` `apply_patch` `run_command` `ask_user_question` `todo_write`（+ 原有 calculator / current_time）
- 工具循环改为逐个执行：策略判定 → 审批（SSE `approval_request` / REST 决定）→ 执行（`tool_output` 流式输出）→ `tool_result`（含 fileChanges）→ 落库 steps
- 审批：5 种决定（allow / allow_session / allow_workspace / allow_global / deny），规则持久化到 `approval_rules`；高风险命令永不由规则放行；等待时 run 状态 `waiting_approval`；取消 / 断开自动取消审批
- 改动追踪与回滚：`file_changes` 记录 before/after + unified diff；`POST /api/runs/:id/rollback` 逐字节恢复；`GET /api/runs/:id/export?format=markdown|json` 导出 trace
- 上下文：`@path` / `@dir` / `@conv:<id>` 引用注入；`POST /api/conversations/:id/compact` 手动压缩；`TOOL_RESULT_MAX_CHARS` 可配；`planMode` 只出计划不调用工具
- 工具输出治理：stdout/stderr 各 60KB 上限、spill 到 `dataDir/spills/`、`truncateToolResult` 二次裁剪

**前端**

- 顶栏：工作区 chip（弹窗：最近工作区 / 目录浏览器 / 移除 / 不使用工作区）→ 绑定到当前对话；「文件」按钮打开文件抽屉（文件树 + 过滤 + 预览 + Git 分支/变更 + 引用到输入框）
- 输入框：权限模式选择（只读 / 每步询问 / 自动）、计划模式开关、`@` 提及弹层（文件 + 历史会话）、上下文详情浮层（系统 / 记忆 / 知识 / 工具 / 历史 + 压缩上下文按钮）
- 审批卡（风险标签、参数、5 个决定按钮）、提问卡（选项 / 输入回答）、待办清单、运行中计时与工具计数
- 工具卡：命令实时输出、diff 着色视图；变更文件汇总条（接受 / 回滚）；「按计划执行」按钮
- 运行详情：完整时间线（context / plan / model / tool / approval / question / todo / memory / trim）、耗时、usage、复制 run id、导出 trace MD/JSON

**验证**

- `pnpm test`：33 / 33（新增 phase2 测试：路径越界 / 符号链接 / 策略 / diff+patch、run_command 超时 / 取消 / 超大输出落盘、工作区 E2E 读→改→跑→审批→diff→回滚、审批拒绝、只读拒写、todo + ask_user_question）
- `pnpm build`：通过（contracts / db / gateway bundle / web）
- 浏览器 UI 实测（Fake 模型）：选择工作区 → 文件面板预览 → 引用到输入框 → 发送触发 edit_file 审批卡 → 允许一次 → 文件被修改 + 变更条 → 回滚 → 文件恢复 + 提示；无 console error
- API 实测：工作区创建 / tree / file / fs list / 删除；`run_command` `cat note.txt` 等
- 清理：UI 测试会话 / 临时 Agent / 临时模型 / workspace 均已删除，「你好」会话 workspace 恢复为空

**二期遗留（P1 / 后续）**

- B9 `web_search` / `web_fetch`（P1 未做）
- B2 `read_image`（P1 未做）
- C6 macOS `sandbox-exec` 实际接入（基础边界 / 环境白名单 / 超时 / 进程组已做）
- A5 worktree、D5「打开所在文件夹」
- 工具调用从并行改为按顺序逐个审批执行（为了审批可预测；并行可后续按批处理恢复）

---

### 2026-12-23 · 二期收尾（v0.4.1）+ 三期开工

**二期收尾（二期 41 / 41 全部完成）**

- 补齐 `web_search` / `web_fetch`（Tavily / Brave / DuckDuckGo fallback；SSRF 防护：仅 http/https，默认拒绝本机与内网地址）
- 补齐 `read_image`（png/jpg/gif/webp 元信息 + `ProviderMessage` 多模态 content parts，vision 模型当轮附图片）
- `run_command` 接入 macOS `sandbox-exec`：默认开启（darwin），写入限制在工作区 / 临时目录 / 缓存目录；`HARNESS_SANDBOX=off` 可关闭
- Worktree：`POST /api/workspaces/:id/worktree` + 文件面板「新建工作树」，创建后自动切换为新工作区
- 「在文件夹中显示」：Electron `shell.openPath` + preload `openPath`
- 迁移 v6：默认助手补上 `read_image` / `web_search` / `web_fetch`

**UI 体验（本轮用户要求）**

- 新增通用 `Select` 组件（`components/select.tsx`：触发器 / 弹层 / 键盘上下选择 / 点击外部关闭 / 选中打勾 / 小尺寸 / field 变体），替换全站 8 处原生 `<select>`（模型、权限模式、服务商预设、协议、Agent 模型、记忆类型 ×2、Onboarding 服务商）
- 上下文圆环 **hover 自定义浮层**：`已用 732 tokens · 共 30,464 tokens（2%）` + `模型窗口 32,768 tokens · 输出预留 2,048`；点击仍打开上下文详情浮层

**三期开工（首批，v0.5 WIP）**

- 迁移 v7：`conversations.memory_mode`（auto / off）；上下文浮层可切换「本对话自动记忆」，关闭后不再提炼新记忆
- 记忆来源：`metadata.conversationId` + 资料-记忆「查看来源对话」链接
- 记忆导出 / 导入：`GET /api/memory/export`、`POST /api/memory/import` + 记忆页按钮
- 知识引用溯源：知识块带 `[n]` 编号并提示模型引用；context 事件 / steps 带 `knowledgeSources`；回答下方显示引用来源，可展开片段
- 上下文浮层显示「当前历史摘要」（C2 查看摘要）
- 知识库「上传文件（可拖拽）」：支持 md / txt / html / json / csv（PDF / DOCX 待做）
- `pnpm test` 38 / 38（新增：记忆来源 / 单对话关闭 / 导出导入、知识引用 knowledgeSources）

**三期剩余（待续）**

- 记忆：A2/A3/A5/A7（作用域 preset、去重冲突 UI、一键清理、隐私外发开关）
- 知识库：B1 的 PDF / DOCX、B2 URL 导入、B3 索引状态、B4/B5 embedding + 混合检索、B7 挂载、B8 检索面板升级
- 上下文：C3 预算覆盖、C4 压缩质量指标、C5 @知识库 / @记忆 引用

---

### 2026-12-23 · 三期完成（v0.5.0）

**记忆 v3（A1–A7 全部完成）**

- 作用域：记忆页 scope 选择器（全部 / 全局 default / 工作区 `workspace:<id>` / 助手 `agent:<id>`）；运行时多范围召回（agent.memoryScope + default + 当前工作区 + 当前助手）
- 去重 / 冲突：`GET /api/memory/duplicates`（Jaccard ≥ 0.78）、`POST /api/memory/cleanup-duplicates`（保留置信度最高/最新，其余归档）；记忆页相似提示 + 「一键清理重复」
- 隐私开关：`conversations.allow_memory_to_cloud` / `allow_knowledge_to_cloud`；云端模型（非本机/非局域网端点）在关闭时不再召回对应内容；上下文浮层可切换
- 管理 UX：scope 筛选 + 搜索 + 手动添加 + 编辑 + 归档/恢复 + 删除 + 导出/导入 + 来源对话链接

**知识库 v2（B1–B8 全部完成）**

- 文件上传：md / txt / html / json / csv / **pdf（pdf-parse）** / **docx（mammoth）**；网关本地解析，前端可拖拽
- URL 导入：`POST /api/knowledge-bases/:id/documents/from-url`（走 `webFetchUrl`，带 SSRF 校验）
- 文档管理：`index_status`（ready / embedded / failed）+ `index_error` + `embeddedChunks`；`PATCH /api/knowledge-documents/:id`、`POST .../reindex`；UI 显示向量状态 + 重新索引
- Embedding：模型能力新增 `embedding`；`GET/PUT /api/knowledge/settings` 选择 embedding 模型与混合权重；OpenAI-compatible `/embeddings` + Ollama `/api/embed` 兼容
- 混合检索：BM25 归一化 + 向量余弦加权（`hybrid_weight`，UI 滑杆 0–1）；无向量时自动退回 BM25；结果标注 `bm25` / `hybrid`
- 知识库挂载：`agents.knowledge_base_ids`（设置-助手里勾选）+ `conversations.knowledge_base_ids`（会话级覆盖，null 跟随助手）；运行时只召回挂载范围内的库
- 检索测试面板：embedding 模型选择、权重滑杆、模式/得分显示

**上下文管理（C1–C5 全部完成）**

- 上下文浮层：分项 token 占比 + 当前历史摘要 + 手动压缩 + 自动记忆开关 + 云端隐私开关 + 窗口覆盖
- 窗口覆盖：`conversations.context_window_override`，运行时按覆盖值装配上下文（默认按模型 context window 自动算）
- 压缩质量：时间线标注「压缩失败，已降级截断」；摘要 prompt 保留关键事实 / 未完成事项 / 标识符
- 引用：`@kb:<id>` 注入知识库速览、`@memory:关键词` 召回记忆；@ 提及弹层包含知识库与记忆提示

**迁移 / 依赖**

- 迁移 v8：`settings` 表；`knowledge_chunks.embedding`；`knowledge_documents.index_status/index_error`；`agents.knowledge_base_ids`；`conversations.knowledge_base_ids / context_window_override / allow_memory_to_cloud / allow_knowledge_to_cloud`
- 新依赖：`pdf-parse@1.1.1`、`mammoth@1.13.1`（gateway）

**验证**

- `pnpm test` 40 / 40（新增：知识库 v2 embedding / 混合检索 / 上传 / URL 导入 / 重新索引 / 挂载过滤；记忆重复清理 / 作用域召回 / 上下文窗口覆盖）
- `pnpm build`、`web` / `gateway` lint 通过
- 真实库清理后保持原始数据；版本 0.4.1 → 0.5.0

---

### 2026-12-23 · 桌面端体验修复（v0.5.0 之后，四期开工前）

**窗口与系统标题栏**

- 拖拽：桌面端在 `<html>` 标记 `is-desktop` / `platform-*`；`AppLayout` 顶部渲染透明 `.window-drag` 拖拽条（`-webkit-app-region: drag`），侧边栏品牌区、对话标题栏空白处也可拖拽，按钮 / 输入框等交互元素 `no-drag`
- 安全区：macOS `--window-chrome: 38px`（sidebar / main-area 顶部内边距），`trafficLightPosition` 调为 `{ x: 16, y: 12 }` 垂直居中；Windows `--window-chrome: 40px`，`titleBarOverlay` 高度 40、颜色对齐主题 `#111214`；`backgroundColor` 同步为 `#111214`
- web 端不受影响：无 `window.desktopRuntime` 时不加类，拖拽条 `display: none`

**组件与上下文浮层**

- `Select`：打开时 `useLayoutEffect` 测量触发器位置与菜单自然高度，下方放不下且上方空间更大时向上翻转（`.select-root.drop-up .select-menu`）；`max-height` 按视口可用空间动态收缩并保留内部滚动；`resize` / 滚动时重新定位；菜单 `overscroll-behavior: contain`
- 上下文圆环 hover 浮层新增可读单位：`已用 2,167 tokens（2.1K）· 共 30,464 tokens（30.5K）· 7%` / `模型窗口 32,768 tokens（32K）· 输出预留 2,048 tokens（2K）`
- 新增 `lib/tokens.ts`：`formatTokenUnit` 同时按十进制 / 二进制口径取更整的一种（32768 → 32K、200000 → 200K、1048576 → 1M）；上下文详情、运行详情、上下文占用条统一复用

**验证**

- `pnpm test` 40 / 40；`pnpm build`、`web` lint 通过
- 桌面端窗口截图确认顶部 38px 安全区（红绿灯不再遮挡品牌与对话标题）；Electron 内实测权限模式下拉在窗口底部向上展开、三项全部可见；浏览器实测 hover 浮层单位展示

---

### 2026-12-23 · 四期完成（v0.6.0）

**MCP 客户端（A1–A3）**

- 传输：stdio（子进程 + 按行分隔 JSON-RPC，stderr 尾部进错误信息）与 Streamable HTTP（`Mcp-Session-Id` / `MCP-Protocol-Version`、JSON 或 SSE 响应、服务端 ping 应答、DELETE 结束会话）；协议版本 2025-06-18
- 配置管理：`mcp_servers` 表 + `GET/POST/PATCH/DELETE /api/mcp-servers`、`POST /api/mcp-servers/test`（未保存配置测试）、`POST /:id/refresh`、启停（停用 → disabled，启用 → 自动重连并刷新缓存）、状态 / 错误 / serverInfo / 工具与资源缓存
- 工具接入：启用服务端的工具以 `mcp__<server>__<tool>` 自动暴露给模型（不依赖助手 toolNames）；`evaluateMcpToolPolicy` 复用权限：只读拒绝 / 每步询问逐次审批（可本会话 / 工作区 / 全局总是允许）/ 自动放行
- 资源：`GET /api/mcp-servers/:id/resources`、`POST /api/mcp-servers/:id/resources/read`，扩展页可点开查看资源内容

**Skills（A4）**

- 扫描用户级 `<dataDir>/skills/<name>/SKILL.md`、项目级 `<workspace>/.agent-harness/skills` 与 `<workspace>/.claude/skills`；解析 YAML frontmatter（name / description，支持 `|` / `>` 块）
- 启停状态存 `settings.skills.disabled`；`GET/POST /api/skills`、`POST /api/skills/:id/toggle`、`DELETE /api/skills/:id`（仅用户级）
- 系统提示注入启用技能的 `<skills>` 目录（只含名称 / 描述 / id）；新增内置工具 `load_skill` 按需返回 SKILL.md 正文（上限 24k 字符）

**斜杠命令（A5）**

- 内置 `/new` `/compact` `/plan` `/model` `/agent` `/clear`（前端执行）；自定义命令扫描 `<dataDir>/commands/*.md`、`<workspace>/.agent-harness/commands/*.md`，支持 `$ARGUMENTS` 与 `$1…$9`、frontmatter description / argument-hint；`GET/POST /api/commands`、`DELETE /api/commands/:name`
- 输入框键入 `/` 弹出命令面板（上下键 / Tab / Enter / Esc），`/agent` 通过 `PATCH /api/conversations/:id { agentId }` 切换助手，`/clear` 走 `POST /api/conversations/:id/clear`
- 顺手修复：`.composer-wrap` 缺 `position: relative`，导致 @ 提及 / 上下文详情 / 斜杠命令弹层相对 `.chat-page` 定位而落在视口上方

**规则（A6）**

- 用户级 `<dataDir>/AGENTS.md`、`<dataDir>/rules/*.md`；项目级 `<workspace>/AGENTS.md`、`<workspace>/.agent-harness/rules/*.md`；单文件 12k 字符 / 总量 24k 字符截断
- 运行时拼进系统提示 `<rules>` 区块；`settings.rules.enabled` 总开关；`GET /api/rules`、`PUT /api/rules/user`、`PUT /api/rules/settings`

**子 agent（A7）**

- 内置工具 `run_subagent`（1–4 个子任务并行）：每个子任务独立上下文（仅系统提示 + 任务说明）、只读工具白名单（calculator / current_time / list_dir / glob / grep / read_file / read_image / web_search / web_fetch / load_skill）、最多 6 步、禁止递归
- 子 run 独立写入 `runs`（`conversation_id = NULL`、`parent_run_id = 主 run`）；`GET /api/runs?parentRunId=` 可查；主 run 步骤记录 `type: subagent` 并推 `subagent` SSE 事件；界面渲染子 agent 结果卡片

**自动化（A8）**

- 表：`automations` / `automation_runs`；支持「仅手动 / 固定间隔（1–10080 分钟）/ 每天 HH:MM」；权限仅只读 / 自动（无人值守不走逐次审批）；每次运行新建独立会话（标题「任务名 · 时间」，memoryMode off）
- 网关调度器每 30 秒检查到期任务（`HARNESS_SCHEDULER=off` 可关闭）；`GET/POST/PATCH/DELETE /api/automations`、`POST /:id/run`、`GET /:id/runs`；设置 → 自动化面板（新建 / 编辑 / 启停 / 立即运行 / 运行记录 / 打开会话）

**评测与回放（A9）**

- 表：`eval_suites` / `eval_cases` / `eval_runs`；断言 `contains` / `not_contains` / `regex` / `tool_used` / `tool_not_used`；用例可指定助手 / 模型 / 工作区；评测会话固定「自动」权限、不写记忆
- `GET/POST/PATCH/DELETE /api/eval-suites`、`GET/POST /api/eval-suites/:id/cases`、`PATCH/DELETE /api/eval-cases/:id`、`POST /api/eval-suites/:id/run`、`GET /api/eval-runs`、`GET /api/eval-runs/:id`、`GET /api/eval-runs/:id/report?format=markdown|json`
- 回放：`POST /api/runs/:id/replay`（相同输入在新会话重跑，可选覆盖 agent / model，对比输出与工具调用是否一致）；对话「运行详情」新增「回放」按钮
- 评测页（侧栏「评测」）：套件 / 用例 / 断言编辑、运行、逐用例结果（断言勾叉 + 输出 + 会话链接）、历史运行与报告导出；CLI：`pnpm eval -- --list` / `pnpm eval -- --suite <id|名称> [--out report.md]`（全通过退出码 0）

**迁移 / 依赖**

- 迁移 v9：`mcp_servers`、`automations`、`automation_runs`、`eval_suites`、`eval_cases`、`eval_runs`、`runs.parent_run_id`；默认助手工具追加 `load_skill` / `run_subagent`（JSON 追加，不覆盖已有工具）
- 无新增第三方依赖（MCP 客户端为自实现 stdio / Streamable HTTP JSON-RPC）

**验证**

- `pnpm test` 49 / 49（新增 phase4 9 项：MCP stdio 生命周期与资源读取、Streamable HTTP 调用 + 审批 + 只读拒绝、Skills 扫描 / 启停 / load_skill、自定义命令扫描与展开、规则注入与开关、子 agent 隔离并行与只读限制、自动化手动 + 定时触发、评测 / 报告 / 回放、`/agent` 切换与 `/clear`）
- `pnpm build`、web / gateway lint 通过；浏览器实测扩展（MCP / 技能 / 命令 / 规则）、自动化、评测页，斜杠命令面板与 Tab 补全、`/plan` 切换、上下文详情浮层
- 版本 0.5.0 → 0.6.0；A10（P2，技能 / 插件导入导出与市场）留待后续

---

### 2026-12-23 · 四期补全（A10）+ 五期（v1.0.0）

**四期补全：插件导入导出 + 插件市场（A10）**

- 内置精选插件目录（4 个）：代码审查工具箱 / 周报与复盘 / 会议纪要 / 发布说明助手，每个 = 技能（SKILL.md）+ 自定义命令
- 插件包格式 `glass-harness-plugin`（JSON）：`GET /api/plugins/export` 导出全部用户级技能 + 自定义命令；`POST /api/plugins/import` 导入（先整体校验名称 / 长度 / 数量，再写入，同名覆盖；非法包整体拒绝）
- `GET /api/plugins`（目录 + 已安装计数）、`POST /api/plugins/catalog/:id/install` 一键安装；设置 → 扩展 → 插件（市场卡片、安装、导出 .json、导入文件）

**五期：分发 + 商业化准备（A1–A6，A7 待拍板）**

- **打包（A1）**：electron-builder 配置升级：macOS `dmg + zip` × `arm64 / x64`、hardenedRuntime + entitlements（`build/entitlements.mac.plist`）、Windows NSIS x64、`publish` generic 更新源、`package:mac[:arm64|x64]` / `package:win` / 根脚本 `pnpm package:mac` `pnpm package:win`。本机实际构建出 `Glass Harness-1.0.0-arm64.dmg / .zip` 与 x64 同名产物 + blockmap + `latest-mac.yml`，`app-update.yml` 已打进 `.app`（未签名 / 未公证：无证书，按 `docs/release.md` 配环境变量即可）
- **自动更新（A2）**：`electron-updater` 6.8.11；主进程状态机（checking / available / downloading / downloaded / error）+ IPC + preload；设置 → 通用 → 「版本与更新」：检查更新、下载进度、重启并安装、更新说明；打包版启动 8s 后静默检查一次；`HARNESS_UPDATE_URL` 可覆盖 feed
- **Onboarding 2.0 + 模板（A3）**：`lib/templates.ts` 8 个双语示例任务（写作 / 编程 / 分析 / 自动化）；对话欢迎页分类筛选 + 模板卡片；引导完成页新增「从一个示例任务开始」（点击后关闭引导并预填输入框）；引导文案接入 i18n
- **主题 + i18n（A4）**：`lib/theme.ts`（system / dark / light，localStorage + 跟随系统变化），`html[data-theme='light']` 变量覆盖 + 语义色变量（`--inset / --hover-bg / --danger-text / --success-text / --overlay-bg` 等）替换硬编码色；`lib/i18n.tsx`（zh / en 词典 + Provider + `pickText`），覆盖侧栏 / 对话首页 / 设置页签与通用面板 / 引导 / 斜杠命令描述 / 评测页头；设置 → 通用可切换
- **诊断与反馈（A5）**：主进程本地诊断快照（版本 / 启动耗时 / 内存 / 运行时长 / 日志目录）、`telemetry.json` opt-in 开关（只写本机 `diagnostics/events.jsonl`，不上传）、复制诊断信息、打开日志目录、反馈入口（`openExternal`）；设置 → 通用显示启动耗时
- **文档与发布说明（A6）**：`docs/releases/v1.0.0.md` 发布说明、`docs/release.md` 发布 / 签名 / 公证 / 更新源手册、`docs/site/index.html` 静态文档站、`docs/business-model.md` 商业化方案（待拍板）、CHANGELOG v1.0.0、README 更新
- **商业化（A7）**：仅产出方案文档（开源核心 + Pro 订阅 + 企业私有化），**未写任何计费 / 账号代码，待拍板**

**验证**

- `pnpm test` 50 / 50（新增插件目录安装 / 导出 / 导入 / 非法包拒绝 1 项）；`pnpm build`、web / gateway lint 通过
- `electron-builder --mac --arm64` 实际产出 arm64 + x64 的 dmg / zip / blockmap / latest-mac.yml，`.app/Contents/Resources` 内含 `web/dist`、`gateway/bundle.mjs`、`app-update.yml`
- 浏览器实测：设置 → 通用（主题切换深色 ↔ 浅色、语言切换中 ↔ 英）、英文欢迎页模板库、扩展 → 插件市场；恢复默认深色 / 中文
- **未验证 / 已知限制**：签名与公证（无 Apple 证书，未跑 `CSC_LINK` / `APPLE_ID` 流程）；Windows 打包未在 Windows 机器上实际构建；自动更新未对接真实更新服务器做升级回归；应用图标仍为 Electron 默认图标；i18n 未覆盖所有旧面板正文

---

### 2026-12-23 · 六期完成（v1.1：Computer Use + 编码闭环）

**已完成**

- **Computer Use**：新增统一 `computer` 工具，支持 `state / screenshot / list_apps / open_app / open_url / click / drag / scroll / type / key`；macOS 原生调用 `screencapture`、CoreGraphics 与 System Events，不依赖第三方鼠标工具。截图保存到本地数据目录并限制保留 40 张，支持工具卡片内预览。
- **视觉闭环**：截图结果从 SSE / trace 中剥离原始 `dataUrl`，仅在模型声明 `vision` 时把图片作为下一轮多模态输入注入；非视觉模型收到明确限制提示。
- **安全与审批**：只读模式拒绝 Computer Use；每步询问模式对每次电脑操作单独确认，`computer` 与高风险 `run_command` 不提供本会话 / 工作区 / 全局永久放行；审批拒绝后不执行。设置 → 工具显示平台、主屏、当前应用、辅助功能权限提示与操作规则。
- **编码闭环**：新增内置「编码工程师」（24 步，迁移 v11 + 新库种子）以及 `inspect_project`、`git_status`、`git_diff`；编码助手可完成 检查项目 → 读代码 → 写文件 / 补丁 → 跑测试 → 看 diff，并能从对话回滚文件改动。
- **编码入口**：欢迎页新增 3 个「工作区编程」模板（实现需求 / 修复测试 / 重构检查）；设置 → 助手新增「编码助手预设」；工具页增加编码闭环与 Computer Use 说明。
- **模型能力按钮优化**：将竖排拥挤的胶囊改为统一高度的横向选择卡，明确勾选图标与焦点态，宽屏四列、窄屏自动换行；保留原生 checkbox 语义和键盘可达性。

**验证**

- `pnpm test`：网关 57 / 57 + Web Markdown 4 / 4 通过（新增 Coding 工具 / Computer Use 权限、坐标与按键映射、macOS 真实 `state / list_apps / screenshot`、逐次审批、截图视觉回传、编码闭环 E2E 与回滚等 5 项；Web 侧覆盖粗体递归、流式前缀、行内代码与安全链接）
- `pnpm build`、`pnpm lint` 通过；数据库迁移 v11 已在现有本地库应用，默认助手包含 `computer / inspect_project / git_status / git_diff`，同时生成「编码工程师」
- macOS 真实 smoke：`state` 返回主屏 1512×982（2x）、`list_apps` 返回运行应用、`screenshot` 生成 3024×1964 PNG 并成功回传视觉输入；CoreGraphics 鼠标 / 滚动事件对象创建检查通过（未向用户界面真实发送点击或键盘事件，避免干扰当前桌面）
- Playwright 实测：模型能力按钮宽屏四列、窄屏 3+1 换行且无截断，勾选 / 取消与焦点态正常；编码助手预设可预填 24 步与完整编码工具集；欢迎页编码模板可一键填入输入框；工具页正确展示 Computer Use 权限状态

**限制 / 待后续**

- Computer Use 当前仅支持 macOS；Windows / Linux 平台检测会返回明确不支持提示，后续按路线扩展。
- 开发模式由网关子进程执行系统命令，需给对应宿主（终端 / Electron / 打包后的 Glass Harness）授予 macOS「辅助功能」和「屏幕录制」权限；未授权时工具返回可执行的中文提示，不会伪造成功。
- 真实 GUI 点击、拖拽、输入和按键未在自动化中向用户桌面发送；已在权限策略、坐标映射、按键映射、事件对象创建和截图视觉链路上验证，实际使用仍受当前模型工具调用质量与“每步询问 / 自动”权限模式约束。

---

### 2026-12-23 · 云端模型对话黑屏修复

- **现象**：接入 DeepSeek 后发送消息，桌面窗口变黑并退出；Gateway 的 run 实际已 `succeeded`，回复也已落库。
- **根因**：行内 Markdown 渲染器共享一个带 `/g` 的正则；遇到 `**粗体**` 时递归解析内层文本会把 `lastIndex` 重置为 0，回到外层后再次命中同一 token，形成死循环并最终 OOM，导致 Chromium / Electron 渲染进程崩溃。
- **修复**：抽离 `parseInline`，每次递归创建独立 RegExp 实例，并增加递归深度上限；保留代码、粗体、删除线、斜体与 http/https 链接语义。
- **回归**：新增 4 个 Web Markdown 测试（粗体递归、同行多段粗体 / 代码、安全链接、流式前缀）；修复前 Playwright 加载该 DeepSeek 会话返回 `Target crashed`，修复后同一会话正常显示完整回复与引用来源。

---

### 2026-12-23 · 工具调用列表收敛

- 同一轮 2 次以上工具调用改为外层聚合摘要：默认只显示「工具调用 N 次」、工具类型分布、累计耗时和状态点；点击后再展开逐次工具卡片。
- 单次工具调用保持原卡片形态；存在失败的工具组自动展开，正在执行的调用在摘要上显示当前工具名与脉冲状态。
- Playwright 实测现有 5 次调用会话：默认折叠后占一行，展开后 5 张卡片可分别查看参数 / 输出；注入失败状态后摘要会自动展开。

---

### 2026-12-23 · 上下文窗口控件样式优化

- 将输入栏「上下文 1M」控件与模型 / 推理 / 权限选择器统一为 30px 高、8px 圆角、12.5px 字号的工具栏样式。
- 进度环收进 21px 图标底座；自定义窗口不再整块染橙色，仅用轻量边框与图标颜色区分；打开态、悬浮详情、键盘焦点态保持明确。
- Playwright 实测当前 1M 覆盖会话：控件与相邻按钮高度对齐，展开上下文面板和关闭交互正常。

---

## 附录 A：v0.2 → v0.3 页面改造对照

| v0.2 现在 | v0.3 之后 |
|---|---|
| 一级导航 7 项：对话 / 总览 / Agents / 模型 / 知识库 / 记忆 / 设置 | 一级 3 项：对话 / 资料 / 设置（资料、设置从侧栏底部进） |
| 顶部同栏：AGENT RUNTIME / LOCAL DESKTOP、本地 Agent 工作台、SQLite / Ollama 状态 | 删除；诊断信息进 设置-通用-诊断（折叠） |
| 总览页：hero + 4 数字卡 + 系统状态 | 删除 |
| 对话页：标题区 + 控制条 + runtime bar + 会话侧栏 + 右侧 3 卡 | 会话侧栏 + 消息流 + 输入框；模型 chip 在输入框旁；运行详情折叠 |
| "新对话使用" Agent 下拉 + 必须先建会话 | 新对话默认沿用上次助手 / 模型；直接可输入 |
| 模型页：Ollama 发现 + 卡片列表 + 表单 | 设置-模型：预设 / 自定义 / 连接测试 / 模型切换器 |
| Agents 一级页 | 设置-助手 |
| 知识库 / 记忆一级页 | 资料-知识库 / 资料-记忆 |
| 设置：环境变量表 + 路径 | 设置：模型 / 助手 / 工具 / 数据与备份 / 通用与关于 |

## 附录 B：术语对照（主界面文案）

| 不要用 | 用 |
|---|---|
| AGENT RUNTIME / CONVERSATION RUNTIME | （删除） |
| Agents | 助手 |
| provider / 模型接入 | 模型服务 / 模型 |
| max steps | 最多执行步数（高级设置里） |
| memory scope | 记忆范围（高级设置里） |
| 上下文 tokens / context plan | 上下文占用 / 上下文详情 |
| Run / steps | 运行记录 / 步骤 |
| knowledge base | 知识库（资料） |
| embedding / BM25 / 召回 | 检索（细节放"检索设置"） |

## 附录 C：参考资料

- DeepSeek Harness 文档（本机 `/Users/guozhen/Desktop/mb-dsh/docs`）：architecture、tool-catalog、subsystems/{approval, sandbox, plan, skills, mcp, subagent, schedule, todo, token-meter, ...}
- Claude Code 文档：https://code.claude.com/docs/en/overview
- OpenAI Codex 文档：https://developers.openai.com/codex/
- Cline 文档：https://docs.cline.bot/
- OpenCode：https://opencode.ai/docs/
- OpenHands：https://docs.all-hands.dev/
- Dify：https://docs.dify.ai/
