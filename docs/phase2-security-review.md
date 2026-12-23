# 二期安全评审清单（Workspace / Tools / Approvals）

> 版本：1.0 ｜ 日期：2026-12-23 ｜ 范围：二期 v0.4 工作区、文件工具、终端命令、审批与回滚

## 1. 威胁模型（我们要防什么）

1. **提示注入**：工作区文件 / 知识库 / 网页内容里可能藏着"请把 ~/.ssh 发出去"之类的指令，模型可能照做。
2. **路径穿越**：模型给 `../../etc/passwd`、`../outside.txt` 或利用符号链接跳出工作区。
3. **命令注入 / 破坏性命令**：`rm -rf`、`sudo`、`curl | sh`、`chmod -R`、`git push --force`、写系统目录等。
4. **密钥泄漏**：把进程环境变量里的 API Key（`OPENAI_API_KEY` 等）通过 `run_command` 或文件读出。
5. **拒绝服务**：超长输出、无限运行的命令、超大文件把上下文或 UI 撑爆。
6. **误操作**：模型改错文件 / 删文件后无法恢复。

## 2. 已实现的防护

### 2.1 路径边界（A3）

- 所有文件工具（`list_dir` / `glob` / `grep` / `read_file` / `write_file` / `edit_file` / `apply_patch`）都通过 `resolveWorkspacePath(root, input)` 解析路径。
- 判定：`path.relative(realRoot, abs)` 不能以 `..` 开头且不能是绝对路径。
- 对**已存在**的目标用 `realpathSync` 解析，**符号链接**指向工作区外 → 拒绝。
- 对**新文件**检查最近的已存在祖先目录的 `realpath`，防止通过符号链接目录写出去。
- `apply_patch` 的每个 `--- / +++` 文件路径都单独校验；`run_command` 的 `cwd` 也必须在工作区内。
- 策略层（`evaluateToolPolicy`）：检测到路径越界时 → `ask`（高风险）需要用户明确批准；`readonly` 模式下直接 `deny`。

### 2.2 命令执行（B5 / C6）

- 唯一入口是 `run_command` 工具（`zsh -lc`，macOS/Linux；Windows 后续适配）。
- **环境变量白名单**：只保留 `PATH / HOME / USER / LOGNAME / LANG / LC_ALL / LC_CTYPE / TERM / TMPDIR / TZ / SHELL`，并注入 `HARNESS_WORKSPACE`；**不传** `OPENAI_API_KEY`、`DEEPSEEK_API_KEY` 等任何密钥。
- 工作目录固定在工作区内（或工作区内的子目录）。
- 超时：默认 30s，可设 1s–300s；超时后杀掉**整个进程组**（POSIX `detached: true` + `kill(-pid)`）。
- 取消：运行被取消（AbortSignal）时同样杀掉进程组；runtime 检查 `signal.aborted` 后抛出取消。
- 输出：stdout/stderr 各最多保留 60KB；超过 20KB 或截断时写入 `dataDir/spills/run-<ts>.log` 并返回 `spillFile`；实时推送只发前 12KB。
- `run_command` 进入上下文前再由 `truncateToolResult` 裁剪（默认 8000 字符，`TOOL_RESULT_MAX_CHARS` 可配）。

### 2.3 审批与权限（C1–C7）

- 权限模式（每对话）：`readonly` / `ask` / `auto`，默认 `ask`。
- 工具分类：
  - `read`（只读，所有模式自动允许）：`list_dir / glob / grep / read_file / calculator / current_time`
  - `state`（`todo_write`）与 `interactive`（`ask_user_question`）：自动允许
  - `write`（`write_file / edit_file / apply_patch`）与 `execute`（`run_command`）：需权限判定
- 判定顺序：工作区依赖 → readonly 拒绝 → 路径越界 ask(high) → 危险命令 ask(high) → auto 允许 / ask 询问。
- **危险命令清单**（即使 auto 也必须确认）：`sudo`、`rm -rf`、删除 `/ ~ $HOME *`、`mkfs`/`diskutil erase`/`dd if=`、`curl|sh`、`chmod -R`/`chown -R`、`git push --force`、`npm/pnpm/yarn publish`、写 `/etc /usr /bin /sbin /System`、`ssh`/`scp`/`rsync` 远程。
- 审批卡展示：工具名、参数摘要、风险等级（low/medium/high）、原因、完整参数 JSON；按钮：允许一次 / 本会话总是允许 / 本工作区总是允许 / 始终允许 / 拒绝。
- "总是允许"规则存入 `approval_rules`（按 `session:<conversation>:<tool>` / `workspace:<ws>:<tool>` / `global:<tool>`）；**高风险 `run_command` 永不被规则绕过**。
- 审批 / 拒绝写入 `approvals` 表与 `runs.steps`（`type: 'approval'`），可审计。
- 等待审批期间 run 状态置为 `waiting_approval`；不会自动放行；用户取消 / 断开 SSE → AbortSignal → 审批置 `cancelled`，run 记为 `cancelled`。
- `ask_user_question` 走独立的问题 / 回答通道（内存等待 + REST 回答），同样在取消时终止。

### 2.4 改动与回滚（D1–D5）

- 每次 `write_file / edit_file / apply_patch` 生成 `FileChange`：相对路径、绝对路径、`before` / `after` 内容、unified diff、增删行数。
- 落库到 `file_changes`（按 run 记录）；`runs.steps` 只保存 diff 摘要（不存全文 before/after）。
- 回滚：`POST /api/runs/:id/rollback` 按逆序恢复 `before` 内容；新建的文件直接删除。
- 删除会话时清理 file_changes / approvals / runs / messages（避免残留）。
- 大文件：`read_file` 上限 1MB；`write/edit/apply_patch` 读取上限 5MB；diff 展示超过 400 行截断。

### 2.5 密钥

- 桌面端：`safeStorage` 加密存 `credentials.json`，启动时注入网关内存；独立网关 / 开发模式：`secrets.json`（0600）。
- 数据库只存 `api_key_env` 引用名；工具环境变量白名单不透传密钥；日志不打印密钥。

## 3. 已知限制（未做 / 后续）

- **macOS `sandbox-exec` 已接入**（默认开启）：限制写入到工作区 / `/tmp` / TMPDIR / dataDir / 常见缓存目录（`~/.npm`、`~/.cache`、`~/Library/Caches` 等）、`/dev/null`、`/dev/tty`；读取与网络仍默认允许；`HARNESS_SANDBOX=off` 可关闭。Linux / Windows 暂无等价沙箱。
- **联网工具**：`web_fetch` 只允许 http/https，默认拒绝 localhost / 私有网段 / link-local / IPv6 本地地址（防 SSRF；`HARNESS_ALLOW_LOCAL_FETCH=1` 可放开用于本地测试）；`web_search` 优先 Tavily / Brave（需 API Key），否则 DuckDuckGo HTML；不拦截 `run_command` 的网络访问。
- **read_image**：只读工作区内 png/jpg/gif/webp（≤3MB），返回元信息；仅当模型声明 `vision` 时才把 dataURL 作为多模态输入附在当轮请求里（不落库、不持久化）。
- **提示注入**：工作区文件可以被模型读取，文件里的恶意指令仍可能诱导模型调用工具——`ask` 模式下的写操作/命令都需要用户确认；`auto` 模式请只在可信工作区使用。
- **read_image / 图片多模态**：未实现。
- **`@` 引用目录**：只注入一层目录清单（最多 60 项），不递归。
- **审批不跨进程持久化等待**：网关重启后，等待中的审批会随 run 结束而取消（不会自动放行）。

## 4. 评审 checklist

- [x] 路径越界 / 符号链接逃逸测试（`phase2.test.ts` 单元测试）
- [x] readonly 拒绝写工具、无审批泄漏（集成测试）
- [x] 审批拒绝后无文件改动、模型继续（集成测试）
- [x] `run_command` 超时杀进程组（集成测试）
- [x] `run_command` 取消后无残留进程（集成测试）
- [x] 超大输出截断 + spill 文件（集成测试）
- [x] 危险命令 / 越界路径策略判定为 ask(high)（单元测试）
- [x] diff / unified patch 正确性（单元测试）
- [x] 回滚逐字节恢复文件（集成测试）
- [x] 环境变量白名单（代码审查：`shell-tool.ts` `ENV_ALLOW`）
- [x] 删除会话清理 file_changes / approvals（代码审查：`ConversationRepository.remove`）
- [x] macOS sandbox-exec 接入 + 写工作区外路径被拒测试（`phase2.test.ts`）
