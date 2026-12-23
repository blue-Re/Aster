import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type Ref,
} from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, assetUrl, rerunMessage, streamMessage } from '../../api';
import { Icon } from '../../components/icons';
import { Markdown } from '../../components/markdown';
import { ModelPicker } from '../../components/model-picker';
import { Select } from '../../components/select';
import { FilesPanel, WorkspaceModal } from '../../components/workspace-panels';
import {
  BUILTIN_COMMANDS,
  expandCommandTemplate,
  parseSlashInput,
  slashQueryOf,
} from '../../lib/commands';
import { useI18n, pickText } from '../../lib/i18n';
import { modelLocationLabel } from '../../lib/models';
import { TASK_TEMPLATES, TEMPLATE_CATEGORIES, type TemplateCategory } from '../../lib/templates';
import { formatTokenUnit, formatTokenWithUnit } from '../../lib/tokens';
import { useAppData } from '../../state/app';
import { getPref, removePref, setPref } from '../../state/prefs';
import type {
  CommandInfo,
  ContextPlan,
  ConversationDetail,
  FileChangeSummary,
  KnowledgeBase,
  KnowledgeSource,
  MemoryEventItem,
  Message,
  ReasoningEffort,
  Run,
  RunStep,
  StreamEvent,
  TodoItem,
  Workspace,
} from '../../types';

type LiveToolCall = {
  callId: string;
  name: string;
  arguments: unknown;
  result?: unknown;
  ok?: boolean;
  durationMs?: number;
  output?: string;
};

type LiveApproval = {
  approvalId: string;
  callId: string;
  tool: string;
  arguments: unknown;
  summary: string;
  risk: string;
  reason?: string;
  decision?: string;
};

type LiveQuestion = {
  questionId: string;
  question: string;
  options?: string[];
  answer?: string;
};

type SubagentTaskSummary = {
  title: string;
  ok: boolean;
  output: string;
  error?: string;
  subRunId?: string;
  durationMs?: number;
  steps?: number;
};

type LiveSubagent = { callId: string; tasks: SubagentTaskSummary[] };

type LiveTurn = {
  input: string;
  runId?: string;
  text: string;
  tools: LiveToolCall[];
  subagents: LiveSubagent[];
  approvals: LiveApproval[];
  questions: LiveQuestion[];
  todos: TodoItem[];
  plan?: ContextPlan;
  compaction?: { summarized: boolean; upToSeq: number; messageCount: number };
  usage?: { promptTokens?: number; completionTokens?: number };
  memoryItems?: MemoryEventItem[];
  knowledgeSources?: KnowledgeSource[];
  error?: string;
  status: 'streaming' | 'succeeded' | 'cancelled' | 'failed';
};

type PersistedTurn = {
  key: string;
  input: string;
  run?: Run;
  assistantTexts: string[];
  toolSteps: RunStep[];
  memoryItems: MemoryEventItem[];
  contextPlan?: ContextPlan;
  compaction?: { summarized: boolean; upToSeq: number; messageCount: number };
  usage?: { promptTokens?: number; completionTokens?: number };
};

function formatValue(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function formatTokens(value: number): string {
  return formatTokenUnit(value);
}

function formatContextPercentage(value: number, hasUsage = false): string {
  if (!Number.isFinite(value) || value <= 0) return hasUsage ? '<1%' : '0%';
  if (value < 1) return '<1%';
  return `${Math.round(value)}%`;
}

const MAX_CONTEXT_WINDOW = 2_000_000;

const CONTEXT_PRESETS: Array<{ value: number | null; label: string; hint?: string }> = [
  { value: null, label: '模型默认' },
  { value: 32_768, label: '32K' },
  { value: 131_072, label: '128K' },
  { value: 262_144, label: '256K' },
  { value: 1_000_000, label: '1M', hint: '长上下文' },
];

const REASONING_OPTIONS: Array<{ value: ReasoningEffort; label: string; hint: string }> = [
  { value: 'auto', label: '推理 · 自动', hint: '模型默认' },
  { value: 'none', label: '推理 · 关闭', hint: '不启用' },
  { value: 'low', label: '推理 · 低', hint: '更快' },
  { value: 'medium', label: '推理 · 中', hint: '平衡' },
  { value: 'high', label: '推理 · 高', hint: '更深' },
];

const REASONING_LABELS: Record<ReasoningEffort, string> = {
  auto: '自动',
  none: '关闭',
  low: '低',
  medium: '中',
  high: '高',
};

type FixedPopoverPosition = { left: number; bottom: number; width: number; maxHeight: number };

/** 在 textarea 镜像节点里测量指定字符位置，用来把 @ 弹窗锚定到 @ 字符附近。 */
function textareaCaretCoordinates(
  textarea: HTMLTextAreaElement,
  position: number,
): { x: number; y: number } {
  const style = window.getComputedStyle(textarea);
  const mirror = document.createElement('div');
  const properties = [
    'boxSizing',
    'width',
    'borderTopWidth',
    'borderRightWidth',
    'borderBottomWidth',
    'borderLeftWidth',
    'paddingTop',
    'paddingRight',
    'paddingBottom',
    'paddingLeft',
    'fontStyle',
    'fontVariant',
    'fontWeight',
    'fontStretch',
    'fontSize',
    'lineHeight',
    'fontFamily',
    'letterSpacing',
    'textTransform',
    'textIndent',
    'wordBreak',
    'overflowWrap',
  ] as const;
  mirror.style.position = 'absolute';
  mirror.style.visibility = 'hidden';
  mirror.style.pointerEvents = 'none';
  mirror.style.left = '-9999px';
  mirror.style.top = '0';
  mirror.style.whiteSpace = 'pre-wrap';
  for (const property of properties) {
    mirror.style[property] = style[property];
  }
  mirror.textContent = textarea.value.slice(0, Math.max(0, Math.min(position, textarea.value.length)));
  const marker = document.createElement('span');
  marker.textContent = '\u200b';
  mirror.appendChild(marker);
  document.body.appendChild(mirror);
  const x = marker.offsetLeft + Number.parseFloat(style.borderLeftWidth || '0');
  const y = marker.offsetTop + Number.parseFloat(style.borderTopWidth || '0');
  mirror.remove();
  return { x, y };
}

const KIND_LABELS: Record<string, string> = {
  preference: '偏好',
  identity: '身份',
  work_context: '工作上下文',
  instruction: '长期要求',
  fact: '事实',
  note: '笔记',
};

const ACTION_LABELS: Record<string, string> = {
  created: '已记住',
  updated: '已更新',
  archived: '已归档',
  skipped: '未变更',
};

const DECISION_LABELS: Record<string, string> = {
  allow: '允许一次',
  allow_session: '本会话总是允许',
  allow_workspace: '本工作区总是允许',
  allow_global: '始终允许',
  deny: '已拒绝',
  cancelled: '已取消',
};

function downloadText(filename: string, text: string, mime: string): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function applyStreamEvent(current: LiveTurn, streamEvent: StreamEvent): LiveTurn {
  switch (streamEvent.type) {
    case 'run_started':
      return { ...current, runId: streamEvent.runId };
    case 'context':
      return {
        ...current,
        plan: streamEvent.plan,
        compaction: streamEvent.compaction,
        knowledgeSources: streamEvent.knowledgeSources,
      };
    case 'message_delta':
      return { ...current, text: current.text + streamEvent.text };
    case 'tool_call':
      return {
        ...current,
        tools: [
          ...current.tools,
          { callId: streamEvent.callId, name: streamEvent.name, arguments: streamEvent.arguments },
        ],
      };
    case 'tool_output':
      return {
        ...current,
        tools: current.tools.map((tool) =>
          tool.callId === streamEvent.callId
            ? { ...tool, output: (tool.output ?? '') + streamEvent.text }
            : tool,
        ),
      };
    case 'tool_result':
      return {
        ...current,
        tools: current.tools.map((tool) =>
          tool.callId === streamEvent.callId
            ? { ...tool, result: streamEvent.result, ok: streamEvent.ok, durationMs: streamEvent.durationMs }
            : tool,
        ),
      };
    case 'approval_request':
      return {
        ...current,
        approvals: [
          ...current.approvals,
          {
            approvalId: streamEvent.approvalId,
            callId: streamEvent.callId,
            tool: streamEvent.tool,
            arguments: streamEvent.arguments,
            summary: streamEvent.summary,
            risk: streamEvent.risk,
            reason: streamEvent.reason,
          },
        ],
      };
    case 'approval_result':
      return {
        ...current,
        approvals: current.approvals.map((approval) =>
          approval.approvalId === streamEvent.approvalId
            ? { ...approval, decision: streamEvent.decision }
            : approval,
        ),
      };
    case 'question':
      return {
        ...current,
        questions: [
          ...current.questions,
          { questionId: streamEvent.questionId, question: streamEvent.question, options: streamEvent.options },
        ],
      };
    case 'todo':
      return { ...current, todos: streamEvent.items };
    case 'subagent':
      return {
        ...current,
        subagents: [
          ...current.subagents.filter((item) => item.callId !== streamEvent.callId),
          { callId: streamEvent.callId, tasks: streamEvent.tasks },
        ],
      };
    case 'memory':
      return { ...current, memoryItems: streamEvent.items };
    case 'usage':
      return {
        ...current,
        usage: { promptTokens: streamEvent.promptTokens, completionTokens: streamEvent.completionTokens },
      };
    case 'error':
      return { ...current, error: streamEvent.message };
    case 'done':
      return {
        ...current,
        status:
          streamEvent.status === 'succeeded'
            ? 'succeeded'
            : streamEvent.status === 'cancelled'
              ? 'cancelled'
              : 'failed',
      };
    default:
      return current;
  }
}

function buildTurns(detail: ConversationDetail | null): PersistedTurn[] {
  if (!detail) return [];
  const runsById = new Map<string, Run>(detail.runs.map((run) => [run.id, run]));
  const turns: PersistedTurn[] = [];
  let current: PersistedTurn | null = null;

  const attachRun = (turn: PersistedTurn, runId: string | null): void => {
    if (turn.run || !runId) return;
    const run = runsById.get(runId);
    if (!run) return;
    turn.run = run;
    turn.toolSteps = run.steps.filter((step) => step.type === 'tool');
    turn.memoryItems = run.steps
      .filter((step) => step.type === 'memory')
      .flatMap((step) => (step.items ?? []) as MemoryEventItem[]);
    const contextStep = run.steps.find((step) => step.type === 'context');
    if (contextStep) {
      turn.contextPlan = contextStep.plan as ContextPlan | undefined;
      turn.compaction = contextStep.compaction as PersistedTurn['compaction'];
    }
    turn.usage = run.usage ?? undefined;
  };

  for (const message of detail.messages as Message[]) {
    if (message.role === 'user') {
      current = {
        key: message.id,
        input: message.content,
        assistantTexts: [],
        toolSteps: [],
        memoryItems: [],
      };
      turns.push(current);
      attachRun(current, message.runId);
      continue;
    }
    if (!current) continue;
    attachRun(current, message.runId);
    if (message.role === 'assistant' && message.content.trim()) {
      current.assistantTexts.push(message.content);
    }
  }
  return turns;
}

function ContextRing({
  plan,
  windowTokens,
  overrideActive,
  open,
  onClick,
  buttonRef,
}: {
  plan?: ContextPlan;
  windowTokens: number;
  overrideActive: boolean;
  open?: boolean;
  onClick?: () => void;
  buttonRef?: Ref<HTMLButtonElement>;
}) {
  const [hovered, setHovered] = useState(false);
  const radius = 8;
  const circumference = 2 * Math.PI * radius;
  const planMatchesWindow = Boolean(plan && Math.abs(plan.windowTokens - windowTokens) < 1);
  const percentage = plan && planMatchesWindow ? Math.max(0, Math.min(100, plan.percentage)) : 0;
  const label = windowTokens > 0 ? `上下文 ${formatTokenUnit(windowTokens)}` : '上下文';
  const ariaLabel =
    windowTokens > 0
      ? plan && planMatchesWindow
        ? `上下文窗口 ${formatTokenWithUnit(windowTokens)}，已用 ${formatTokenWithUnit(
            plan.totalTokens,
          )}，占 ${formatContextPercentage(plan.percentage, plan.totalTokens > 0)}`
        : `上下文窗口 ${formatTokenWithUnit(windowTokens)}，点击设置`
      : '上下文设置';
  return (
    <button
      ref={buttonRef}
      type="button"
      className={`context-ring ${open ? 'is-open' : ''} ${overrideActive ? 'is-overridden' : ''}`}
      onClick={onClick}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setHovered(true)}
      onBlur={() => setHovered(false)}
      aria-label={ariaLabel}
      aria-haspopup="dialog"
      aria-expanded={Boolean(open)}
    >
      {hovered && !open && (
        <span className="context-tooltip" role="tooltip">
          {windowTokens > 0 ? (
            <>
              <strong>窗口 {formatTokenWithUnit(windowTokens)}</strong>
              {plan && planMatchesWindow ? (
                <span>
                  已用 {formatTokenWithUnit(plan.totalTokens)} · 占 {formatContextPercentage(plan.percentage, plan.totalTokens > 0)} · 输出预留{' '}
                  {formatTokenWithUnit(plan.outputReserve)}
                </span>
              ) : (
                <span>{overrideActive ? '已覆盖当前对话，发送后按新窗口计算' : '发送消息后显示实际用量'}</span>
              )}
              {overrideActive && <span>当前对话已自定义窗口</span>}
            </>
          ) : (
            <strong>选择上下文窗口</strong>
          )}
        </span>
      )}
      <span className="context-ring-icon" aria-hidden="true">
        <svg width="16" height="16" viewBox="0 0 20 20">
          <circle className="ring-bg" cx="10" cy="10" r={radius} />
          {(plan && planMatchesWindow) || overrideActive ? (
            <circle
              className="ring-fill"
              cx="10"
              cy="10"
              r={radius}
              strokeDasharray={circumference}
              strokeDashoffset={circumference * (1 - percentage / 100)}
              transform="rotate(-90 10 10)"
            />
          ) : null}
        </svg>
      </span>
      <span className="context-ring-label">{label}</span>
      <Icon name="chevron" size={12} className="context-ring-chevron" />
    </button>
  );
}

function ContextMeter({ plan }: { plan?: ContextPlan }) {
  if (!plan) return null;
  const percentage = Math.min(100, plan.percentage);
  return (
    <div
      className="context-meter"
      title={`窗口 ${formatTokenWithUnit(plan.windowTokens)}，输出预留 ${formatTokenWithUnit(plan.outputReserve)}`}
    >
      <div className="context-meter-head">
        <span>上下文占用{plan.measured ? '' : '（估算）'}</span>
        <strong>
          {formatTokens(plan.totalTokens)} / {formatTokens(plan.inputBudget)}
        </strong>
      </div>
      <div className="context-meter-track">
        <span style={{ width: `${Math.max(plan.totalTokens > 0 ? 2 : 0, percentage)}%` }} />
      </div>
    </div>
  );
}

function extractSubagentTasks(result: unknown): SubagentTaskSummary[] | null {
  if (!result || typeof result !== 'object') return null;
  const tasks = (result as Record<string, unknown>).tasks;
  if (!Array.isArray(tasks)) return null;
  const parsed = tasks
    .filter((item) => item && typeof item === 'object')
    .map((item) => {
      const record = item as Record<string, unknown>;
      return {
        title: String(record.title ?? '子任务'),
        ok: Boolean(record.ok),
        output: String(record.output ?? ''),
        ...(typeof record.error === 'string' ? { error: record.error } : {}),
        ...(typeof record.subRunId === 'string' ? { subRunId: record.subRunId } : {}),
        ...(typeof record.durationMs === 'number' ? { durationMs: record.durationMs } : {}),
        ...(typeof record.steps === 'number' ? { steps: record.steps } : {}),
      };
    });
  return parsed.length > 0 ? parsed : null;
}

function SubagentCard({ tasks }: { tasks: SubagentTaskSummary[] }) {
  const doneCount = tasks.filter((task) => task.ok).length;
  return (
    <div className="subagent-card">
      <div className="subagent-head">
        <Icon name="spark" size={13} />
        <strong>子 agent 结果</strong>
        <span className="subagent-count">
          {doneCount}/{tasks.length} 完成 · 独立上下文 · 只读工具
        </span>
      </div>
      <div className="subagent-list">
        {tasks.map((task, index) => (
          <details className="subagent-item" key={`${task.title}-${index}`} open={!task.ok}>
            <summary>
              <span className={`tool-dot ${task.ok ? 'ok' : 'failed'}`} />
              <span className="subagent-title">{task.title}</span>
              <span className="subagent-meta">
                {typeof task.durationMs === 'number' ? `${task.durationMs} ms` : ''}
                {typeof task.steps === 'number' ? ` · ${task.steps} 步` : ''}
              </span>
              <Icon name="chevron" size={12} className="tool-chevron" />
            </summary>
            <pre className="subagent-output">{task.ok ? task.output || '（无输出）' : task.error ?? task.output ?? '失败'}</pre>
          </details>
        ))}
      </div>
    </div>
  );
}

function ToolCard({
  name,
  args,
  result,
  ok,
  durationMs,
  output,
}: {
  name: string;
  args: unknown;
  result?: unknown;
  ok?: boolean;
  durationMs?: number;
  output?: string;
}) {
  const pending = ok === undefined;
  const record = result && typeof result === 'object' ? (result as Record<string, unknown>) : null;
  const diffText = typeof record?.diff === 'string' ? record.diff : undefined;
  const screenshotPath = typeof record?.previewPath === 'string' ? record.previewPath : undefined;
  const subagentTasks = name === 'run_subagent' ? extractSubagentTasks(result) : null;
  return (
    <details
      className={`tool-card ${ok === false ? 'is-failed' : ''}`}
      open={ok === false || Boolean(pending && output)}
    >
      <summary>
        <span className={`tool-dot ${pending ? 'pending' : ok === false ? 'failed' : 'ok'}`} />
        <span className="tool-name">{name}</span>
        <span className="tool-status">{pending ? '执行中…' : ok ? '完成' : '失败'}</span>
        <span className="tool-grow" />
        {typeof durationMs === 'number' && <span className="tool-duration">{durationMs} ms</span>}
        <Icon name="chevron" size={13} className="tool-chevron" />
      </summary>
      {output && (
        <div className="tool-live-output">
          <pre>{output.length > 4000 ? output.slice(-4000) : output}</pre>
        </div>
      )}
      <div className="tool-body">
        <div className="tool-cmd">
          <span>$</span>
          <code>
            {name}({formatValue(args)})
          </code>
        </div>
        {!pending && subagentTasks ? (
          <SubagentCard tasks={subagentTasks} />
        ) : null}
        {!pending && !subagentTasks && screenshotPath && (
          <div className="tool-screenshot">
            <img
              src={assetUrl(screenshotPath)}
              alt="Computer Use 截图"
              loading="lazy"
              onError={(event) => {
                event.currentTarget.closest('.tool-screenshot')?.classList.add('is-missing');
              }}
            />
            <div className="tool-screenshot-caption">
              主屏幕截图
              {typeof record?.width === 'number' && typeof record?.height === 'number'
                ? ` · ${record.width}×${record.height}`
                : ''}
            </div>
          </div>
        )}
        {!pending && !subagentTasks &&
          (screenshotPath ? (
            <details className="sub-details">
              <summary>查看截图元信息</summary>
              <pre>{formatValue(result)}</pre>
            </details>
          ) : diffText ? (
            <pre className="diff-view">
              {diffText.split('\n').map((line, index) => (
                <span
                  key={index}
                  className={
                    line.startsWith('+')
                      ? 'diff-add'
                      : line.startsWith('-')
                        ? 'diff-del'
                        : line.startsWith('@@')
                          ? 'diff-hunk'
                          : 'diff-ctx'
                  }
                >
                  {line}
                  {'\n'}
                </span>
              ))}
            </pre>
          ) : (
            <pre>{formatValue(result)}</pre>
          ))}
      </div>
    </details>
  );
}

type ToolViewItem = {
  key: string;
  name: string;
  args: unknown;
  result?: unknown;
  ok?: boolean;
  durationMs?: number;
  output?: string;
};

function ToolCollection({ items }: { items: ToolViewItem[] }) {
  const failedCount = items.filter((item) => item.ok === false).length;
  const pendingCount = items.filter((item) => item.ok === undefined).length;
  const [open, setOpen] = useState(failedCount > 0);

  useEffect(() => {
    if (failedCount > 0) setOpen(true);
  }, [failedCount]);

  if (items.length === 0) return null;
  if (items.length === 1) {
    const item = items[0];
    return (
      <div className="tool-list">
        <ToolCard
          name={item.name}
          args={item.args}
          result={item.result}
          ok={item.ok}
          durationMs={item.durationMs}
          output={item.output}
        />
      </div>
    );
  }

  const kindCounts = new Map<string, number>();
  for (const item of items) kindCounts.set(item.name, (kindCounts.get(item.name) ?? 0) + 1);
  const kinds = [...kindCounts.entries()];
  const kindSummary = kinds
    .slice(0, 3)
    .map(([name, count]) => (count > 1 ? `${name} ×${count}` : name))
    .join(' · ');
  const moreKinds = kinds.length > 3 ? ` · +${kinds.length - 3}` : '';
  const totalDuration = items.reduce(
    (sum, item) => sum + (typeof item.durationMs === 'number' ? item.durationMs : 0),
    0,
  );
  const currentPending = [...items].reverse().find((item) => item.ok === undefined);
  const dotState = pendingCount > 0 ? 'pending' : failedCount > 0 ? 'failed' : 'ok';

  return (
    <details
      className={`tool-group ${failedCount > 0 && pendingCount === 0 ? 'has-failed' : ''}`}
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="tool-group-summary">
        <span className={`tool-dot ${dotState}`} />
        <span className="tool-group-title">工具调用 {items.length} 次</span>
        <span className="tool-group-kinds" title={kinds.map(([name, count]) => `${name} ×${count}`).join(' · ')}>
          {kindSummary}
          {moreKinds}
        </span>
        <span className="tool-grow" />
        {failedCount > 0 && (
          <span className="tool-group-status failed">{failedCount} 个失败</span>
        )}
        {currentPending && (
          <span className="tool-group-status pending">{currentPending.name} 执行中</span>
        )}
        {totalDuration > 0 && <span className="tool-duration">{totalDuration} ms</span>}
        <Icon name="chevron" size={13} className="tool-chevron" />
      </summary>
      <div className="tool-group-body">
        {items.map((item) => (
          <ToolCard
            key={item.key}
            name={item.name}
            args={item.args}
            result={item.result}
            ok={item.ok}
            durationMs={item.durationMs}
            output={item.output}
          />
        ))}
      </div>
    </details>
  );
}

function MemoryChips({ items }: { items: MemoryEventItem[] }) {
  if (items.length === 0) return null;
  return (
    <div className="memory-chips">
      {items.map((item, index) => (
        <span className="memory-chip" key={`${item.key}-${index}`} title={item.reason}>
          <Icon name="spark" size={12} />
          {ACTION_LABELS[item.action] ?? item.action}：{KIND_LABELS[item.kind] ?? item.kind} · {item.content}
        </span>
      ))}
    </div>
  );
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setDone(true);
      window.setTimeout(() => setDone(false), 1500);
    } catch {
      // 剪贴板不可用时静默
    }
  };
  return (
    <button className="msg-action" type="button" onClick={() => void copy()} title="复制回答">
      <Icon name={done ? 'check' : 'copy'} size={13} />
      <span>{done ? '已复制' : '复制'}</span>
    </button>
  );
}

function describeRunStep(step: RunStep): string {
  switch (step.type) {
    case 'context': {
      const plan = step.plan as ContextPlan | undefined;
      const compactionNote = step.compaction
        ? (step.compaction as { summarized?: boolean }).summarized === false
          ? '（压缩失败，已降级截断）'
          : '（已压缩历史）'
        : '';
      return `上下文：${formatTokens(plan?.totalTokens ?? 0)} / ${formatTokens(plan?.inputBudget ?? 0)} tokens${compactionNote}`;
    }
    case 'plan_mode':
      return '计划模式：只输出计划，不调用工具';
    case 'model':
      return `模型：请求了 ${String(step.toolCount ?? 0)} 个工具调用`;
    case 'tool':
      return `工具 ${String(step.name ?? '')}：${
        step.status === 'completed' ? '完成' : step.status === 'denied' ? '被拒绝' : '失败'
      } · ${Number(step.durationMs ?? 0)} ms`;
    case 'approval':
      return `审批 ${String(step.name ?? '')}：${DECISION_LABELS[String(step.decision ?? '')] ?? String(step.decision ?? '')}`;
    case 'question':
      return `提问：${String(step.question ?? '')}`;
    case 'question_answer':
      return `用户回答：${String(step.answer ?? '')}`;
    case 'todo': {
      const items = (step.items as TodoItem[] | undefined) ?? [];
      return `待办：${items.map((item) => `[${item.status}] ${item.content}`).join('；')}`;
    }
    case 'memory':
      return `记忆：写入 / 更新 ${((step.items as MemoryEventItem[] | undefined) ?? []).length} 条`;
    case 'subagent': {
      const tasks = (step.tasks as SubagentTaskSummary[] | undefined) ?? [];
      return `子 agent：${tasks.map((task) => `${task.title}（${task.ok ? '完成' : '失败'}）`).join('、')}`;
    }
    case 'context_trim':
      return `上下文裁剪：省略 ${String(step.droppedGroups ?? 0)} 组`;
    default:
      return String(step.type ?? 'step');
  }
}

function RunDetails({ turn }: { turn: PersistedTurn }) {
  const run = turn.run;
  const navigate = useNavigate();
  const [copied, setCopied] = useState(false);
  const [replaying, setReplaying] = useState(false);
  const [replayError, setReplayError] = useState('');
  if (!run) return null;

  const replay = async () => {
    if (replaying) return;
    setReplayError('');
    setReplaying(true);
    try {
      const result = await api.replayRun(run.id, {});
      navigate(`/chat/${result.replay.conversationId}`);
    } catch (reason: any) {
      setReplayError(reason?.message ?? '回放失败');
    } finally {
      setReplaying(false);
    }
  };
  const duration =
    run.startedAt && run.completedAt
      ? Math.max(0, new Date(run.completedAt).getTime() - new Date(run.startedAt).getTime())
      : null;
  const steps = (run.steps ?? []) as RunStep[];
  return (
    <details className="run-details" open={run.status === 'failed'}>
      <summary>
        <span className="run-details-title">运行详情</span>
        <span className="run-details-meta">
          {turn.toolSteps.length ? `${turn.toolSteps.length} 个工具` : '无工具'}
          {turn.memoryItems.length ? ` · ${turn.memoryItems.length} 条记忆` : ''}
          {turn.usage?.completionTokens ? ` · 输出 ${turn.usage.completionTokens} tokens` : ''}
          {duration !== null ? ` · ${duration} ms` : ''}
        </span>
        <Icon name="chevron" size={13} className="run-chevron" />
      </summary>
      <div className="run-body">
        <ContextMeter plan={turn.contextPlan} />
        {steps.length > 0 && (
          <div className="timeline">
            {steps.map((step, index) => (
              <div className="timeline-row" key={index}>
                <span className="timeline-dot" />
                <span className="timeline-text">{describeRunStep(step)}</span>
              </div>
            ))}
          </div>
        )}
        <div className="run-actions">
          <button
            className="msg-action"
            type="button"
            onClick={() => {
              void navigator.clipboard.writeText(run.id).then(() => {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1500);
              });
            }}
          >
            <Icon name={copied ? 'check' : 'copy'} size={12} />
            <span>{copied ? '已复制' : '复制 run id'}</span>
          </button>
          <button
            className="msg-action"
            type="button"
            onClick={() => {
              void api
                .exportRun(run.id, 'markdown')
                .then((text) => downloadText(`run-${run.id}.md`, text, 'text/markdown;charset=utf-8'))
                .catch(() => undefined);
            }}
          >
            <span>导出 trace MD</span>
          </button>
          <button
            className="msg-action"
            type="button"
            onClick={() => {
              void api
                .exportRun(run.id, 'json')
                .then((text) => downloadText(`run-${run.id}.json`, text, 'application/json;charset=utf-8'))
                .catch(() => undefined);
            }}
          >
            <span>JSON</span>
          </button>
          <button
            className="msg-action"
            type="button"
            onClick={() => void replay()}
            disabled={replaying}
            title="用相同输入在新会话里重新执行一次，对比当前模型表现"
          >
            <Icon name="refresh" size={12} />
            <span>{replaying ? '回放中…' : '回放'}</span>
          </button>
          {replayError && <span className="run-replay-error">{replayError}</span>}
        </div>
      </div>
    </details>
  );
}

type TurnViewProps = {
  turn: PersistedTurn;
  canEdit: boolean;
  editing: boolean;
  editText: string;
  onStartEdit: () => void;
  onCancelEdit: () => void;
  onEditText: (value: string) => void;
  onSubmitEdit: () => void;
  onRegenerate: () => void;
  onRollback?: (runId: string) => void | Promise<void>;
  onExecutePlan?: () => void;
};

function TurnView({
  turn,
  canEdit,
  editing,
  editText,
  onStartEdit,
  onCancelEdit,
  onEditText,
  onSubmitEdit,
  onRegenerate,
  onRollback,
  onExecutePlan,
}: TurnViewProps) {
  const [accepted, setAccepted] = useState(false);
  const run = turn.run;
  const failed = run?.status === 'failed';
  const cancelled = run?.status === 'cancelled';
  const finalText =
    turn.assistantTexts.length > 0 ? turn.assistantTexts[turn.assistantTexts.length - 1] : '';
  const intermediate = turn.assistantTexts.slice(0, -1);
  const fileChanges = turn.toolSteps.flatMap((step) =>
    Array.isArray(step.fileChanges) ? (step.fileChanges as FileChangeSummary[]) : [],
  );
  const steps = (run?.steps ?? []) as RunStep[];
  const todoStep = [...steps].reverse().find((step) => step.type === 'todo') as
    | { items?: TodoItem[] }
    | undefined;
  const isPlan = steps.some((step) => step.type === 'plan_mode');
  const contextStep = steps.find((step) => step.type === 'context') as
    | { knowledgeSources?: KnowledgeSource[] }
    | undefined;
  const knowledgeSources = contextStep?.knowledgeSources ?? [];

  return (
    <article className="turn">
      {editing ? (
        <div className="edit-box">
          <textarea
            value={editText}
            autoFocus
            rows={3}
            onChange={(event) => onEditText(event.target.value)}
            aria-label="编辑消息"
          />
          <div className="edit-box-actions">
            <span className="edit-hint">保存后会重新生成这条消息之后的回复</span>
            <button className="btn btn-ghost btn-sm" onClick={onCancelEdit}>
              取消
            </button>
            <button className="btn btn-primary btn-sm" onClick={onSubmitEdit} disabled={!editText.trim()}>
              保存并重发
            </button>
          </div>
        </div>
      ) : (
        <div className="user-row">
          <div className="user-bubble">{turn.input}</div>
          {canEdit && (
            <button className="user-edit-btn" onClick={onStartEdit} title="编辑后重发">
              <Icon name="edit" size={13} />
            </button>
          )}
        </div>
      )}
      <div className="assistant-block">
        {intermediate.map((text, index) => (
          <div className="assistant-text" key={index}>
            <Markdown source={text} />
          </div>
        ))}
        {turn.toolSteps.length > 0 && (
          <ToolCollection
            items={turn.toolSteps.map((step, index) => ({
              key: `${String(step.callId ?? step.name ?? 'tool')}-${index}`,
              name: String(step.name ?? 'tool'),
              args: step.arguments,
              result: step.result,
              ok: step.status !== 'failed',
              durationMs: typeof step.durationMs === 'number' ? step.durationMs : undefined,
            }))}
          />
        )}
        {finalText ? (
          <div className="assistant-text">
            <Markdown source={finalText} />
          </div>
        ) : failed ? (
          <div className="error-inline">{run?.error ?? '运行失败'}</div>
        ) : null}
        {cancelled && <div className="turn-note">已停止生成</div>}

        {knowledgeSources.length > 0 && (
          <div className="citations">
            <div className="citations-title">引用来源（回答中的 [n] 对应下面的编号）</div>
            {knowledgeSources.map((source) => (
              <details className="citation-item" key={`${source.index}-${source.chunkId}`}>
                <summary>
                  <span className="citation-index">[{source.index}]</span>
                  <span>{source.title}</span>
                </summary>
                <p>{source.snippet}</p>
              </details>
            ))}
          </div>
        )}

        {todoStep?.items && todoStep.items.length > 0 && (
          <div className="todo-list">
            {todoStep.items.map((item, index) => (
              <div className={`todo-item ${item.status}`} key={index}>
                <span className="todo-check">
                  {item.status === 'done' ? '✓' : item.status === 'in_progress' ? '●' : '○'}
                </span>
                <span>{item.content}</span>
              </div>
            ))}
          </div>
        )}

        {fileChanges.length > 0 && (
          <div className="changes-bar">
            <div className="changes-summary">
              <Icon name="edit" size={13} />
              <strong>变更 {fileChanges.length} 个文件</strong>
              <span className="changes-files">{fileChanges.map((file) => file.path).join('、')}</span>
            </div>
            <div className="changes-actions">
              <button className="btn btn-ghost btn-sm" onClick={() => setAccepted(true)} disabled={accepted}>
                {accepted ? '已接受' : '接受'}
              </button>
              <button
                className="btn btn-ghost btn-sm danger"
                onClick={() => {
                  if (run && window.confirm('回滚这次运行改动的所有文件？')) void onRollback?.(run.id);
                }}
              >
                回滚
              </button>
            </div>
          </div>
        )}

        {isPlan && onExecutePlan && (
          <div className="plan-note">
            <span>这是计划，尚未执行。</span>
            <button className="btn btn-primary btn-sm" onClick={onExecutePlan}>
              按计划执行
            </button>
          </div>
        )}

        <MemoryChips items={turn.memoryItems} />
        <div className="turn-actions">
          {finalText && <CopyButton text={finalText} />}
          {canEdit && failed && (
            <button className="msg-action" onClick={onRegenerate} title="重试这次运行">
              <Icon name="refresh" size={13} />
              <span>重试</span>
            </button>
          )}
          {canEdit && !failed && (
            <button className="msg-action" onClick={onRegenerate} title="重新生成回复">
              <Icon name="refresh" size={13} />
              <span>重新生成</span>
            </button>
          )}
        </div>
        <RunDetails turn={turn} />
      </div>
    </article>
  );
}

function QuestionCard({ question, onSubmit }: { question: LiveQuestion; onSubmit: (answer: string) => void }) {
  const [value, setValue] = useState('');
  if (question.answer) {
    return (
      <div className="question-card answered">
        <div className="question-head">
          <Icon name="info" size={14} />
          <strong>已回答</strong>
        </div>
        <div className="question-text">{question.question}</div>
        <div className="question-answer">{question.answer}</div>
      </div>
    );
  }
  return (
    <div className="question-card">
      <div className="question-head">
        <Icon name="info" size={14} />
        <strong>Agent 想问你</strong>
      </div>
      <div className="question-text">{question.question}</div>
      {question.options && question.options.length > 0 && (
        <div className="question-options">
          {question.options.map((option) => (
            <button key={option} className="btn btn-ghost btn-sm" onClick={() => onSubmit(option)}>
              {option}
            </button>
          ))}
        </div>
      )}
      <div className="question-input">
        <input
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder="输入你的回答…"
          onKeyDown={(event) => {
            if (event.key === 'Enter' && value.trim()) {
              onSubmit(value.trim());
              setValue('');
            }
          }}
        />
        <button
          className="btn btn-primary btn-sm"
          disabled={!value.trim()}
          onClick={() => {
            onSubmit(value.trim());
            setValue('');
          }}
        >
          回答
        </button>
      </div>
    </div>
  );
}

function LiveTurnView({
  live,
  hasWorkspace,
  onDecide,
  onAnswer,
}: {
  live: LiveTurn;
  hasWorkspace: boolean;
  onDecide: (approvalId: string, decision: string) => void;
  onAnswer: (questionId: string, answer: string) => void;
}) {
  const streaming = live.status === 'streaming';
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (!streaming) return;
    const timer = window.setInterval(() => setElapsed((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [streaming]);
  return (
    <article className="turn">
      <div className="user-row">
        <div className="user-bubble">{live.input}</div>
      </div>
      <div className="assistant-block">
        {live.tools.length > 0 && (
          <ToolCollection
            items={live.tools.map((tool) => ({
              key: tool.callId,
              name: tool.name,
              args: tool.arguments,
              result: tool.result,
              ok: tool.ok,
              durationMs: tool.durationMs,
              output: tool.output,
            }))}
          />
        )}

        {live.subagents
          .filter((item) => !live.tools.some((tool) => tool.callId === item.callId && tool.ok !== undefined))
          .map((item) => (
            <SubagentCard key={item.callId} tasks={item.tasks} />
          ))}

        {live.approvals.map((approval) => {
          const oneOffOnly =
            approval.tool === 'computer' || (approval.tool === 'run_command' && approval.risk === 'high');
          return (
            <div className={`approval-card risk-${approval.risk}`} key={approval.approvalId}>
              <div className="approval-head">
                <Icon name="info" size={14} />
                <strong>需要你的确认</strong>
                <span className={`risk-tag ${approval.risk}`}>
                  {approval.risk === 'high' ? '高风险' : approval.risk === 'medium' ? '中等风险' : '低风险'}
                </span>
              </div>
              <div className="approval-summary">{approval.summary}</div>
              {approval.reason && <div className="approval-reason">{approval.reason}</div>}
              <pre className="approval-args">{formatValue(approval.arguments)}</pre>
              {approval.decision ? (
                <div className="approval-done">已选择：{DECISION_LABELS[approval.decision] ?? approval.decision}</div>
              ) : (
                <div className="approval-actions">
                  <button className="btn btn-primary btn-sm" onClick={() => onDecide(approval.approvalId, 'allow')}>
                    允许一次
                  </button>
                  {!oneOffOnly && (
                    <>
                      <button
                        className="btn btn-ghost btn-sm"
                        onClick={() => onDecide(approval.approvalId, 'allow_session')}
                      >
                        本会话总是允许
                      </button>
                      {hasWorkspace && (
                        <button
                          className="btn btn-ghost btn-sm"
                          onClick={() => onDecide(approval.approvalId, 'allow_workspace')}
                        >
                          本工作区总是允许
                        </button>
                      )}
                      <button
                        className="btn btn-ghost btn-sm"
                        onClick={() => onDecide(approval.approvalId, 'allow_global')}
                      >
                        始终允许
                      </button>
                    </>
                  )}
                  <button
                    className="btn btn-ghost btn-sm danger"
                    onClick={() => onDecide(approval.approvalId, 'deny')}
                  >
                    拒绝
                  </button>
                </div>
              )}
            </div>
          );
        })}

        {live.questions.map((question) => (
          <QuestionCard
            key={question.questionId}
            question={question}
            onSubmit={(answer) => onAnswer(question.questionId, answer)}
          />
        ))}

        {live.todos.length > 0 && (
          <div className="todo-list">
            {live.todos.map((item, index) => (
              <div className={`todo-item ${item.status}`} key={index}>
                <span className="todo-check">
                  {item.status === 'done' ? '✓' : item.status === 'in_progress' ? '●' : '○'}
                </span>
                <span>{item.content}</span>
              </div>
            ))}
          </div>
        )}

        {live.text ? (
          <div className="assistant-text">
            <Markdown source={live.text} />
            {streaming && <span className="stream-cursor" />}
          </div>
        ) : streaming && live.approvals.every((item) => item.decision) && live.questions.length === 0 ? (
          <div className="thinking-line">
            <span className="thinking-dot" />
            <span className="thinking-dot" />
            <span className="thinking-dot" />
          </div>
        ) : null}
        {live.knowledgeSources && live.knowledgeSources.length > 0 && (
          <div className="citations">
            <div className="citations-title">引用来源</div>
            {live.knowledgeSources.map((source) => (
              <details className="citation-item" key={`${source.index}-${source.chunkId}`}>
                <summary>
                  <span className="citation-index">[{source.index}]</span>
                  <span>{source.title}</span>
                </summary>
                <p>{source.snippet}</p>
              </details>
            ))}
          </div>
        )}
        {live.error && <div className="error-inline">{live.error}</div>}
        {live.status === 'cancelled' && <div className="turn-note">已停止生成</div>}
        {streaming && (
          <div className="turn-note">
            运行中 · 已用 {elapsed}s
            {live.tools.length > 0 ? ` · 已调用 ${live.tools.length} 个工具` : ''}
            {live.approvals.some((item) => !item.decision) ? ' · 等待你的确认' : ''}
          </div>
        )}
        <MemoryChips items={live.memoryItems ?? []} />
        {live.plan && (
          <div className="live-context">
            <ContextMeter plan={live.plan} />
          </div>
        )}
      </div>
    </article>
  );
}

export function ChatPage() {
  const { id: activeId } = useParams();
  const navigate = useNavigate();
  const { models, agents, conversations, ready, refreshConversations } = useAppData();

  const [detail, setDetail] = useState<ConversationDetail | null>(null);
  const [input, setInput] = useState('');
  const [live, setLive] = useState<LiveTurn | null>(null);
  const [running, setRunning] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState('');
  const [draftModelId, setDraftModelId] = useState('');
  const [draftContextWindow, setDraftContextWindow] = useState<number | null>(null);
  const [draftReasoningEffort, setDraftReasoningEffort] = useState<ReasoningEffort>('auto');
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleValue, setTitleValue] = useState('');
  const [editingTurnKey, setEditingTurnKey] = useState('');
  const [editText, setEditText] = useState('');
  const [notice, setNotice] = useState('');
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [workspaceModalOpen, setWorkspaceModalOpen] = useState(false);
  const [filePanelOpen, setFilePanelOpen] = useState(false);
  const [draftWorkspaceId, setDraftWorkspaceId] = useState(() => getPref('lastWorkspaceId'));
  const [draftPermissionMode, setDraftPermissionMode] = useState<'readonly' | 'ask' | 'auto'>('ask');
  const [planMode, setPlanMode] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const [contextPosition, setContextPosition] = useState<FixedPopoverPosition | null>(null);
  const [compacting, setCompacting] = useState(false);
  const [workspaceFiles, setWorkspaceFiles] = useState<string[]>([]);
  const [mention, setMention] = useState<{ start: number; query: string } | null>(null);
  const [mentionPosition, setMentionPosition] = useState<FixedPopoverPosition | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [knowledgeBases, setKnowledgeBases] = useState<KnowledgeBase[]>([]);
  const [windowInput, setWindowInput] = useState('');
  const [commands, setCommands] = useState<CommandInfo[]>([]);
  const [slashClosedFor, setSlashClosedFor] = useState<string | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const [templateCategory, setTemplateCategory] = useState<'all' | TemplateCategory>('all');
  const { t, lang } = useI18n();

  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const composerRef = useRef<HTMLFormElement>(null);
  const contextTriggerRef = useRef<HTMLButtonElement>(null);
  const contextPopoverRef = useRef<HTMLDivElement>(null);
  const mentionPopoverRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const activeIdRef = useRef<string | undefined>(activeId);
  const stickRef = useRef(true);

  const defaultAgent = useMemo(() => {
    const savedId = getPref('defaultAgentId');
    return (
      agents.find((item) => item.id === savedId) ??
      agents.find((item) => item.enabled !== false) ??
      agents[0] ??
      null
    );
  }, [agents]);

  /** 首次引导里选定的默认模型（新对话默认用它） */
  const preferredModelId = useMemo(() => {
    const savedId = getPref('defaultModelId');
    return models.some((item) => item.id === savedId) ? savedId : '';
  }, [models]);

  const conversation = detail?.conversation ?? null;
  const agent = useMemo(
    () => (conversation ? agents.find((item) => item.id === conversation.agentId) ?? null : defaultAgent),
    [agents, conversation, defaultAgent],
  );
  const agentName = agent?.name ?? conversation?.agentName ?? '助手';

  const selectedModelId = conversation
    ? conversation.modelId ?? agent?.modelId ?? models[0]?.id ?? ''
    : draftModelId || preferredModelId || defaultAgent?.modelId || models[0]?.id || '';
  const selectedModel = models.find((item) => item.id === selectedModelId) ?? null;

  const currentWorkspaceId = conversation?.workspaceId ?? draftWorkspaceId ?? '';
  const currentWorkspace = workspaces.find((item) => item.id === currentWorkspaceId) ?? null;
  const permissionMode = conversation?.permissionMode ?? draftPermissionMode;
  const reasoningEffort = conversation?.reasoningEffort ?? draftReasoningEffort;
  const reasoningSupported = Boolean(selectedModel?.capabilities?.includes('reasoning'));
  const displayedReasoningEffort = reasoningSupported ? reasoningEffort : 'auto';
  const contextWindowOverride = conversation ? conversation.contextWindowOverride : draftContextWindow;
  const contextWindowTokens = contextWindowOverride ?? selectedModel?.contextWindow ?? 0;

  const turns = useMemo(() => buildTurns(detail), [detail]);

  const latestPlan = useMemo(() => {
    if (live?.plan) return live.plan;
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      if (turns[i].contextPlan) return turns[i].contextPlan;
    }
    return undefined;
  }, [live, turns]);

  const draftKey = `harness:draft:${activeId ?? 'new'}`;

  useEffect(() => {
    api
      .workspaces()
      .then(setWorkspaces)
      .catch(() => setWorkspaces([]));
    api
      .knowledgeBases()
      .then(setKnowledgeBases)
      .catch(() => setKnowledgeBases([]));
  }, []);

  // 自定义斜杠命令：用户级 + 当前工作区项目级
  useEffect(() => {
    let cancelled = false;
    api
      .commands(currentWorkspaceId || undefined)
      .then((items) => {
        if (!cancelled) setCommands(items);
      })
      .catch(() => {
        if (!cancelled) setCommands([]);
      });
    return () => {
      cancelled = true;
    };
  }, [currentWorkspaceId]);

  useEffect(() => {
    if (conversation) {
      setWindowInput(String(conversation.contextWindowOverride ?? selectedModel?.contextWindow ?? ''));
    } else {
      setWindowInput(String(draftContextWindow ?? selectedModel?.contextWindow ?? ''));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversation?.id, conversation?.contextWindowOverride, selectedModelId, draftContextWindow]);

  useEffect(() => {
    if (!currentWorkspaceId) {
      setWorkspaceFiles([]);
      return;
    }
    let cancelled = false;
    api
      .workspaceTree(currentWorkspaceId)
      .then((tree) => {
        if (!cancelled) {
          setWorkspaceFiles(tree.entries.filter((entry) => entry.type === 'file').map((entry) => entry.path).slice(0, 600));
        }
      })
      .catch(() => {
        if (!cancelled) setWorkspaceFiles([]);
      });
    return () => {
      cancelled = true;
    };
  }, [currentWorkspaceId]);

  useEffect(() => {
    activeIdRef.current = activeId;
    setError('');
    setNotice('');
    setEditingTitle(false);
    setEditingTurnKey('');
    setEditText('');
    try {
      setInput(localStorage.getItem(draftKey) ?? '');
    } catch {
      setInput('');
    }
    if (!activeId) {
      setDetail(null);
      stickRef.current = true;
      return;
    }
    let cancelled = false;
    stickRef.current = true;
    api
      .conversation(activeId)
      .then((data) => {
        if (!cancelled) setDetail(data);
      })
      .catch((reason: any) => {
        if (!cancelled) {
          setDetail(null);
          setError(reason?.message ?? '加载会话失败');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeId, draftKey]);

  useEffect(() => {
    const element = inputRef.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${Math.min(element.scrollHeight, 200)}px`;
  }, [input]);

  useEffect(() => {
    const element = scrollRef.current;
    if (element && stickRef.current) element.scrollTop = element.scrollHeight;
  }, [detail, live, activeId]);

  const onScroll = () => {
    const element = scrollRef.current;
    if (!element) return;
    stickRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 140;
  };

  const handleInput = (value: string) => {
    setInput(value);
    setContextOpen(false);
    setSlashClosedFor(null);
    setSlashIndex(0);
    setMentionIndex(0);
    const atIndex = value.lastIndexOf('@');
    if (atIndex !== -1 && (atIndex === 0 || /\s/.test(value[atIndex - 1]))) {
      const tail = value.slice(atIndex + 1);
      if (!/\s/.test(tail) && tail.length <= 80) setMention({ start: atIndex, query: tail });
      else setMention(null);
    } else {
      setMention(null);
    }
    try {
      if (value) localStorage.setItem(draftKey, value);
      else localStorage.removeItem(draftKey);
    } catch {
      // 忽略本地存储不可用
    }
  };

  const mentionCandidates = useMemo(() => {
    if (!mention) return [] as Array<{ key: string; label: string; insert: string; hint: string }>;
    const keyword = mention.query.toLowerCase();
    const files = workspaceFiles
      .filter((file) => file.toLowerCase().includes(keyword))
      .slice(0, 8)
      .map((file) => ({ key: `f:${file}`, label: file, insert: `@${file} `, hint: '文件' }));
    const kbs = knowledgeBases
      .filter((item) => item.name.toLowerCase().includes(keyword))
      .slice(0, 5)
      .map((item) => ({ key: `kb:${item.id}`, label: item.name, insert: `@kb:${item.id} `, hint: '知识库' }));
    const convs = conversations
      .filter((item) => item.id !== activeId && item.title.toLowerCase().includes(keyword))
      .slice(0, 4)
      .map((item) => ({ key: `c:${item.id}`, label: item.title, insert: `@conv:${item.id} `, hint: '会话' }));
    const memoryHints =
      !keyword || 'memory:'.startsWith(keyword) || keyword.startsWith('memory:')
        ? [{ key: 'memory-hint', label: '按关键词引用记忆：@memory:关键词', insert: '@memory:', hint: '记忆' }]
        : [];
    return [...files, ...kbs, ...memoryHints, ...convs];
  }, [mention, workspaceFiles, knowledgeBases, conversations, activeId]);

  useEffect(() => {
    setMentionIndex(0);
  }, [mention?.start, mention?.query]);

  // @ 弹窗锚定到输入框里的 @ 字符，并悬浮在整块输入区上方，避免遮住输入区或偏离触发位置。
  const updateMentionPosition = useCallback(() => {
    if (!mention || !inputRef.current || !composerRef.current) return;
    const input = inputRef.current;
    const composerRect = composerRef.current.getBoundingClientRect();
    const inputRect = input.getBoundingClientRect();
    const caret = textareaCaretCoordinates(input, mention.start);
    const width = Math.min(460, Math.max(280, window.innerWidth - 24));
    const anchorX = inputRect.left + caret.x;
    const left = Math.min(Math.max(anchorX - 12, 12), window.innerWidth - width - 12);
    const bottom = Math.max(12, window.innerHeight - composerRect.top + 10);
    const maxHeight = Math.max(140, Math.min(320, composerRect.top - 22));
    setMentionPosition({ left, bottom, width, maxHeight });
  }, [mention]);

  useLayoutEffect(() => {
    if (!mention) {
      setMentionPosition(null);
      return;
    }
    updateMentionPosition();
  }, [mention, input, updateMentionPosition]);

  useEffect(() => {
    if (!mention) return;
    const onReflow = (event: Event) => {
      const target = event.target;
      if (
        event.type === 'scroll' &&
        target instanceof Element &&
        target.closest('.mention-anchored, .context-popover-fixed, .model-popover, .select-menu')
      ) {
        return;
      }
      updateMentionPosition();
    };
    const onMouseDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (mentionPopoverRef.current?.contains(target) || inputRef.current?.contains(target)) return;
      setMention(null);
    };
    document.addEventListener('mousedown', onMouseDown);
    window.addEventListener('resize', onReflow);
    window.addEventListener('scroll', onReflow, true);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('resize', onReflow);
      window.removeEventListener('scroll', onReflow, true);
    };
  }, [mention, updateMentionPosition]);

  // 上下文设置浮层跟随输入区；窗口较小时在浮层内部滚动。
  const updateContextPosition = useCallback(() => {
    if (!contextTriggerRef.current || !composerRef.current) return;
    const triggerRect = contextTriggerRef.current.getBoundingClientRect();
    const composerRect = composerRef.current.getBoundingClientRect();
    const width = Math.min(380, window.innerWidth - 24);
    const centered = triggerRect.left + triggerRect.width / 2 - width / 2;
    const left = Math.min(Math.max(centered, 12), window.innerWidth - width - 12);
    const bottom = Math.max(12, window.innerHeight - composerRect.top + 10);
    const maxHeight = Math.max(240, Math.min(640, composerRect.top - 22));
    setContextPosition({ left, bottom, width, maxHeight });
  }, []);

  useLayoutEffect(() => {
    if (!contextOpen) {
      setContextPosition(null);
      return;
    }
    updateContextPosition();
  }, [contextOpen, contextWindowTokens, updateContextPosition]);

  useEffect(() => {
    if (!contextOpen) return;
    const onReflow = (event: Event) => {
      const target = event.target;
      if (
        event.type === 'scroll' &&
        target instanceof Element &&
        target.closest('.mention-anchored, .context-popover-fixed, .model-popover, .select-menu')
      ) {
        return;
      }
      updateContextPosition();
    };
    const onMouseDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (contextPopoverRef.current?.contains(target) || contextTriggerRef.current?.contains(target)) return;
      setContextOpen(false);
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setContextOpen(false);
    };
    window.addEventListener('resize', onReflow);
    window.addEventListener('scroll', onReflow, true);
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('resize', onReflow);
      window.removeEventListener('scroll', onReflow, true);
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [contextOpen, updateContextPosition]);

  const insertMention = (insert: string) => {
    if (!mention) return;
    const before = input.slice(0, mention.start);
    const after = input.slice(mention.start + 1 + mention.query.length);
    handleInput(before + insert + after);
    setMention(null);
    window.setTimeout(() => inputRef.current?.focus(), 0);
  };

  // ---- 斜杠命令：输入 / 时弹出候选（内置 6 个 + 用户 / 项目自定义命令） ----
  const slashQuery = slashQueryOf(input);
  const slashCandidates = useMemo(() => {
    if (slashQuery === null || slashClosedFor === slashQuery) {
      return [] as Array<{
        key: string;
        name: string;
        description: string;
        argumentHint: string;
        scope: 'builtin' | 'user' | 'project';
        template: string;
      }>;
    }
    const builtin = BUILTIN_COMMANDS.filter((item) => item.name.startsWith(slashQuery)).map((item) => ({
      key: `builtin:${item.name}`,
      name: item.name,
      description: t(`slash.${item.name}.desc`),
      argumentHint: t(`slash.${item.name}.hint`),
      scope: 'builtin' as const,
      template: '',
    }));
    const custom = commands
      .filter((item) => item.name.toLowerCase().startsWith(slashQuery))
      .map((item) => ({
        key: `custom:${item.scope}:${item.name}`,
        name: item.name,
        description: item.description || '自定义命令',
        argumentHint: item.argumentHint,
        scope: item.scope,
        template: item.template,
      }));
    return [...builtin, ...custom].slice(0, 12);
  }, [slashQuery, slashClosedFor, commands, t]);

  useEffect(() => {
    setSlashIndex(0);
  }, [slashQuery]);

  // 首次引导 / Onboarding 2.0 完成后预填的示例任务（只消费一次）
  useEffect(() => {
    const pending = getPref('onboardingPrompt');
    if (!pending) return;
    removePref('onboardingPrompt');
    handleInput(pending);
    window.setTimeout(() => inputRef.current?.focus(), 60);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const reloadDetail = useCallback(async () => {
    if (!activeId) return;
    try {
      setDetail(await api.conversation(activeId));
    } catch {
      // 忽略刷新失败
    }
  }, [activeId]);

  const refreshWorkspaces = useCallback(async () => {
    try {
      setWorkspaces(await api.workspaces());
    } catch {
      // 忽略
    }
  }, []);

  const selectWorkspace = async (workspace: Workspace | null) => {
    const workspaceId = workspace?.id ?? null;
    if (conversation) {
      const previous = conversation.workspaceId;
      setDetail((prev) =>
        prev ? { ...prev, conversation: { ...prev.conversation, workspaceId } } : prev,
      );
      try {
        await api.updateConversation(conversation.id, { workspaceId });
        void refreshConversations();
      } catch (reason: any) {
        setDetail((prev) =>
          prev ? { ...prev, conversation: { ...prev.conversation, workspaceId: previous } } : prev,
        );
        setError(reason?.message ?? '设置工作区失败');
      }
    } else {
      setDraftWorkspaceId(workspaceId ?? '');
      if (workspaceId) setPref('lastWorkspaceId', workspaceId);
      else removePref('lastWorkspaceId');
    }
  };

  const changePermissionMode = async (mode: 'readonly' | 'ask' | 'auto') => {
    if (!conversation) {
      setDraftPermissionMode(mode);
      return;
    }
    const previous = conversation.permissionMode;
    setDetail((prev) =>
      prev ? { ...prev, conversation: { ...prev.conversation, permissionMode: mode } } : prev,
    );
    try {
      await api.updateConversation(conversation.id, { permissionMode: mode });
    } catch (reason: any) {
      setDetail((prev) =>
        prev ? { ...prev, conversation: { ...prev.conversation, permissionMode: previous } } : prev,
      );
      setError(reason?.message ?? '切换权限模式失败');
    }
  };

  const decideApproval = async (approvalId: string, decision: string) => {
    const runId = live?.runId;
    if (!runId) return;
    setLive((current) =>
      current
        ? {
            ...current,
            approvals: current.approvals.map((item) =>
              item.approvalId === approvalId ? { ...item, decision } : item,
            ),
          }
        : current,
    );
    try {
      await api.decideApproval(runId, approvalId, decision);
    } catch (reason: any) {
      setError(reason?.message ?? '提交审批失败');
    }
  };

  const answerQuestion = async (questionId: string, answer: string) => {
    const runId = live?.runId;
    if (!runId) return;
    try {
      await api.answerQuestion(runId, questionId, answer);
      setLive((current) =>
        current
          ? {
              ...current,
              questions: current.questions.map((item) =>
                item.questionId === questionId ? { ...item, answer } : item,
              ),
            }
          : current,
      );
    } catch (reason: any) {
      setError(reason?.message ?? '提交回答失败');
    }
  };

  const rollbackRun = async (runId: string) => {
    try {
      const result = await api.rollbackRun(runId);
      await reloadDetail();
      setNotice(`已回滚 ${result.restored.length} 个文件：${result.restored.join('、')}`);
    } catch (reason: any) {
      setError(reason?.message ?? '回滚失败');
    }
  };

  const toggleMemoryMode = async () => {
    if (!conversation) return;
    const next: 'auto' | 'off' = conversation.memoryMode === 'off' ? 'auto' : 'off';
    setDetail((prev) =>
      prev ? { ...prev, conversation: { ...prev.conversation, memoryMode: next } } : prev,
    );
    try {
      await api.updateConversation(conversation.id, { memoryMode: next });
      setNotice(next === 'off' ? '已关闭本对话的自动记忆（不再提炼新记忆）' : '已开启本对话的自动记忆');
    } catch (reason: any) {
      setError(reason?.message ?? '切换自动记忆失败');
    }
  };

  const toggleAllowMemory = async () => {
    if (!conversation) return;
    const next = !conversation.allowMemoryToCloud;
    setDetail((prev) =>
      prev ? { ...prev, conversation: { ...prev.conversation, allowMemoryToCloud: next } } : prev,
    );
    try {
      await api.updateConversation(conversation.id, { allowMemoryToCloud: next });
    } catch (reason: any) {
      setError(reason?.message ?? '更新隐私设置失败');
    }
  };

  const toggleAllowKnowledge = async () => {
    if (!conversation) return;
    const next = !conversation.allowKnowledgeToCloud;
    setDetail((prev) =>
      prev ? { ...prev, conversation: { ...prev.conversation, allowKnowledgeToCloud: next } } : prev,
    );
    try {
      await api.updateConversation(conversation.id, { allowKnowledgeToCloud: next });
    } catch (reason: any) {
      setError(reason?.message ?? '更新隐私设置失败');
    }
  };

  const saveContextWindow = async (explicit?: number | null) => {
    let next: number | null;
    if (explicit !== undefined) {
      next = explicit;
    } else {
      const raw = windowInput.trim();
      next = raw ? Number(raw) : null;
    }
    if (
      next !== null &&
      (!Number.isInteger(next) || next < 1024 || next > MAX_CONTEXT_WINDOW)
    ) {
      setError('上下文窗口需为 1,024 至 2,000,000 之间的整数 tokens');
      return;
    }
    if (!conversation) {
      setDraftContextWindow(next);
      setWindowInput(String(next ?? selectedModel?.contextWindow ?? ''));
      setNotice(
        next === null
          ? '新对话将跟随模型的默认上下文窗口'
          : `新对话将使用 ${formatTokenWithUnit(next)} 上下文窗口`,
      );
      return;
    }
    const previous = conversation.contextWindowOverride;
    setDetail((prev) =>
      prev ? { ...prev, conversation: { ...prev.conversation, contextWindowOverride: next } } : prev,
    );
    setWindowInput(String(next ?? selectedModel?.contextWindow ?? ''));
    try {
      await api.updateConversation(conversation.id, { contextWindowOverride: next });
      setNotice(
        next === null
          ? '已恢复模型默认上下文窗口'
          : `当前对话上下文窗口已设为 ${formatTokenUnit(next)}（${next.toLocaleString()} tokens）`,
      );
    } catch (reason: any) {
      setDetail((prev) =>
        prev ? { ...prev, conversation: { ...prev.conversation, contextWindowOverride: previous } } : prev,
      );
      setWindowInput(String(previous ?? selectedModel?.contextWindow ?? ''));
      setError(reason?.message ?? '保存上下文窗口失败');
    }
  };

  const setKnowledgeMount = async (ids: string[] | null) => {
    if (!conversation) return;
    setDetail((prev) =>
      prev ? { ...prev, conversation: { ...prev.conversation, knowledgeBaseIds: ids } } : prev,
    );
    try {
      await api.updateConversation(conversation.id, { knowledgeBaseIds: ids });
    } catch (reason: any) {
      setError(reason?.message ?? '设置知识库挂载失败');
    }
  };

  const toggleConversationKb = (id: string) => {
    if (!conversation) return;
    const current = conversation.knowledgeBaseIds ?? [];
    const next = current.includes(id) ? current.filter((item) => item !== id) : [...current, id];
    void setKnowledgeMount(next);
  };

  const compactContext = async () => {
    if (!conversation || compacting) return;
    setCompacting(true);
    try {
      const result = await api.compactConversation(conversation.id);
      await reloadDetail();
      setNotice(result.summarized ? `已把 ${result.messageCount} 条历史消息压缩为摘要` : '没有需要压缩的历史消息');
    } catch (reason: any) {
      setError(reason?.message ?? '压缩失败');
    } finally {
      setCompacting(false);
    }
  };

  const pickStarter = (prompt: string) => {
    handleInput(prompt);
    inputRef.current?.focus();
  };

  const changeReasoningEffort = async (next: ReasoningEffort) => {
    if (!conversation) {
      setDraftReasoningEffort(next);
      setNotice(`新对话推理强度将使用「${REASONING_LABELS[next]}」`);
      return;
    }
    const previous = conversation.reasoningEffort;
    setDetail((prev) =>
      prev ? { ...prev, conversation: { ...prev.conversation, reasoningEffort: next } } : prev,
    );
    try {
      await api.updateConversation(conversation.id, { reasoningEffort: next });
      setNotice(`当前对话推理强度已设为「${REASONING_LABELS[next]}」`);
    } catch (reason: any) {
      setDetail((prev) =>
        prev ? { ...prev, conversation: { ...prev.conversation, reasoningEffort: previous } } : prev,
      );
      setError(reason?.message ?? '切换推理强度失败');
    }
  };

  const changeModel = async (modelId: string) => {
    if (!modelId) return;
    const target = models.find((item) => item.id === modelId);
    if (!conversation) {
      setDraftModelId(modelId);
      if (target) setNotice(`新对话将使用${modelLocationLabel(target)}模型：${target.name}`);
      return;
    }
    const previous = conversation.modelId;
    setDetail((prev) =>
      prev ? { ...prev, conversation: { ...prev.conversation, modelId } } : prev,
    );
    try {
      await api.updateConversation(conversation.id, { modelId });
      void refreshConversations();
      if (target) setNotice(`已切换到${modelLocationLabel(target)}模型：${target.name}`);
    } catch (reason: any) {
      setDetail((prev) =>
        prev ? { ...prev, conversation: { ...prev.conversation, modelId: previous ?? null } } : prev,
      );
      setError(reason?.message ?? '切换模型失败');
    }
  };

  const startEditTitle = () => {
    if (!conversation) return;
    setTitleValue(conversation.title);
    setEditingTitle(true);
  };

  const submitTitle = async () => {
    const title = titleValue.trim();
    setEditingTitle(false);
    if (!conversation || !title || title === conversation.title) return;
    try {
      await api.updateConversation(conversation.id, { title });
      setDetail((prev) =>
        prev ? { ...prev, conversation: { ...prev.conversation, title } } : prev,
      );
      void refreshConversations();
    } catch (reason: any) {
      setError(reason?.message ?? '重命名失败');
    }
  };

  const runStream = async (
    conversationId: string,
    text: string,
    invoke: (onEvent: (event: StreamEvent) => void, signal: AbortSignal) => Promise<void>,
  ): Promise<void> => {
    setError('');
    setRunning(true);
    setStopping(false);
    stickRef.current = true;
    setLive({
      input: text,
      text: '',
      tools: [],
      subagents: [],
      approvals: [],
      questions: [],
      todos: [],
      status: 'streaming',
    });
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      await invoke((streamEvent) => {
        setLive((current) => (current ? applyStreamEvent(current, streamEvent) : current));
      }, controller.signal);
    } catch (reason: any) {
      if (reason?.name === 'AbortError') {
        setLive((current) => (current ? { ...current, status: 'cancelled' } : current));
      } else {
        const message = reason?.message ?? '发送失败';
        setError(message);
        setLive((current) => (current ? { ...current, status: 'failed', error: message } : current));
      }
    } finally {
      abortRef.current = null;
      // 等服务器完成落库（取消场景尤其需要一点时间）
      await new Promise((resolve) => setTimeout(resolve, 150));
      try {
        const fresh = await api.conversation(conversationId);
        if (activeIdRef.current === conversationId) setDetail(fresh);
      } catch {
        // 忽略刷新失败
      }
      void refreshConversations();
      setLive(null);
      setRunning(false);
      setStopping(false);
      window.setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 0);
    }
  };

  const submitText = async (text: string, options: { planMode?: boolean } = {}) => {
    if (running || !text.trim()) return;
    const content = text.trim();

    let conversationId = activeId;
    if (!conversationId) {
      if (!defaultAgent) {
        setError('还没有可用的助手，请先到「设置 → 助手」创建一个。');
        return;
      }
      const initialModelId = draftModelId || preferredModelId;
      try {
        let created = await api.createConversation(defaultAgent.id, {
          ...(initialModelId ? { modelId: initialModelId } : {}),
          ...(currentWorkspace ? { workspaceId: currentWorkspace.id } : {}),
          ...(draftContextWindow !== null ? { contextWindowOverride: draftContextWindow } : {}),
          ...(draftReasoningEffort !== 'auto' ? { reasoningEffort: draftReasoningEffort } : {}),
        });
        if (draftPermissionMode !== 'ask') {
          try {
            created = await api.updateConversation(created.id, { permissionMode: draftPermissionMode });
          } catch {
            // 权限模式设置失败不阻塞对话
          }
        }
        conversationId = created.id;
        activeIdRef.current = conversationId;
        setDetail({ conversation: created, messages: [], runs: [] });
        setDraftContextWindow(null);
        setDraftReasoningEffort('auto');
        await refreshConversations();
        navigate(`/chat/${conversationId}`);
      } catch (reason: any) {
        setError(reason?.message ?? '创建对话失败');
        return;
      }
    }

    const conversationIdForRun = conversationId;
    const usePlanMode = Boolean(options.planMode);
    setPlanMode(false);
    handleInput('');
    await runStream(conversationIdForRun, content, (onEvent, signal) =>
      streamMessage(conversationIdForRun, content, onEvent, signal, { planMode: usePlanMode }),
    );
  };

  const runSlashCommand = async (name: string, args: string): Promise<boolean> => {
    if (name === 'new') {
      handleInput('');
      navigate('/chat');
      return true;
    }
    if (name === 'compact') {
      handleInput('');
      if (!activeId) {
        setNotice('当前没有对话，无需压缩上下文');
        return true;
      }
      setCompacting(true);
      try {
        const result = await api.compactConversation(activeId);
        if (result.summarized) setNotice(`已压缩 ${result.messageCount} 条历史消息为摘要`);
        else setNotice('没有新的历史消息需要压缩');
        await reloadDetail();
      } catch (reason: any) {
        setError(reason?.message ?? '压缩上下文失败');
      } finally {
        setCompacting(false);
      }
      return true;
    }
    if (name === 'plan') {
      if (args) {
        await submitText(args, { planMode: true });
      } else {
        const next = !planMode;
        setPlanMode(next);
        setNotice(next ? '已开启计划模式：只输出计划，不调用工具' : '已关闭计划模式');
        handleInput('');
      }
      return true;
    }
    if (name === 'model') {
      handleInput('');
      if (!args) {
        setNotice(`可用模型：${models.map((item) => item.name).join('、') || '未配置模型'}（用法：/model <模型名>）`);
        return true;
      }
      const keyword = args.toLowerCase();
      const match =
        models.find((item) => item.id.toLowerCase() === keyword) ??
        models.find((item) => item.name.toLowerCase() === keyword) ??
        models.find((item) => item.name.toLowerCase().includes(keyword));
      if (!match) {
        setError(`没有找到模型「${args}」。可用模型：${models.map((item) => item.name).join('、')}`);
        return true;
      }
      await changeModel(match.id);
      setNotice(`已切换模型：${match.name}`);
      return true;
    }
    if (name === 'agent') {
      handleInput('');
      if (!args) {
        setNotice(`可用助手：${agents.map((item) => item.name).join('、')}（用法：/agent <助手名>）`);
        return true;
      }
      const keyword = args.toLowerCase();
      const match =
        agents.find((item) => item.id.toLowerCase() === keyword) ??
        agents.find((item) => item.name.toLowerCase() === keyword) ??
        agents.find((item) => item.name.toLowerCase().includes(keyword));
      if (!match) {
        setError(`没有找到助手「${args}」。可用助手：${agents.map((item) => item.name).join('、')}`);
        return true;
      }
      if (!conversation) {
        setPref('defaultAgentId', match.id);
        setNotice(`新对话将使用助手：${match.name}`);
        return true;
      }
      try {
        await api.updateConversation(conversation.id, { agentId: match.id });
        await reloadDetail();
        void refreshConversations();
        setNotice(`已切换助手：${match.name}`);
      } catch (reason: any) {
        setError(reason?.message ?? '切换助手失败');
      }
      return true;
    }
    if (name === 'clear') {
      handleInput('');
      if (!activeId) return true;
      try {
        await api.clearConversation(activeId);
        setDetail((prev) =>
          prev
            ? {
                ...prev,
                messages: [],
                runs: [],
                conversation: { ...prev.conversation, summary: null, summaryUntilSeq: 0 },
              }
            : prev,
        );
        void refreshConversations();
        setNotice('已清空当前对话的历史消息');
      } catch (reason: any) {
        setError(reason?.message ?? '清空对话失败');
      }
      return true;
    }
    const custom = commands.find((item) => item.name.toLowerCase() === name);
    if (custom) {
      const expanded = expandCommandTemplate(custom.template, args).trim();
      handleInput('');
      if (!expanded) {
        setError(`命令 /${custom.name} 展开后为空`);
        return true;
      }
      await submitText(expanded, { planMode });
      return true;
    }
    setError(t('slash.unknown', { name }));
    return true;
  };

  const selectSlashCandidate = (candidate: (typeof slashCandidates)[number]) => {
    if (candidate.scope === 'builtin' && ['new', 'compact', 'clear'].includes(candidate.name)) {
      void runSlashCommand(candidate.name, '');
      return;
    }
    if (candidate.scope === 'builtin' && candidate.name === 'plan' && planMode) {
      setPlanMode(false);
      setNotice('已关闭计划模式');
      handleInput('');
      return;
    }
    handleInput(`/${candidate.name} `);
    window.setTimeout(() => inputRef.current?.focus(), 0);
  };

  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    if (running || !input.trim()) return;
    const parsed = parseSlashInput(input);
    if (parsed) {
      await runSlashCommand(parsed.name, parsed.args);
      return;
    }
    await submitText(input, { planMode });
  };

  /** 重新生成 / 编辑后重发 / 失败重试：重跑某条用户消息之后的回复 */
  const rerun = async (messageId: string, nextInput?: string) => {
    if (running || !activeId) return;
    const target = turns.find((turn) => turn.key === messageId);
    if (!target) return;
    const text = (nextInput ?? target.input).trim();
    if (!text) return;
    const usePlanMode = planMode;
    setPlanMode(false);
    setEditingTurnKey('');
    const conversationId = activeId;
    await runStream(conversationId, text, (onEvent, signal) =>
      rerunMessage(
        conversationId,
        messageId,
        nextInput !== undefined ? nextInput : undefined,
        onEvent,
        signal,
        { planMode: usePlanMode },
      ),
    );
  };

  const executePlan = () => {
    void submitText('请按上面的计划开始执行。');
  };

  const exportConversation = async (format: 'markdown' | 'json') => {
    if (!conversation) return;
    try {
      const text = await api.exportConversation(conversation.id, format);
      const blob = new Blob([text], {
        type: format === 'json' ? 'application/json;charset=utf-8' : 'text/markdown;charset=utf-8',
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `${conversation.title || 'conversation'}.${format === 'json' ? 'json' : 'md'}`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (reason: any) {
      setError(reason?.message ?? '导出失败');
    }
  };

  const stop = () => {
    const runId = live?.runId;
    if (runId) {
      setStopping(true);
      void api.cancelRun(runId).catch(() => undefined);
    } else {
      abortRef.current?.abort();
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (mention && mentionCandidates.length > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setMentionIndex((index) => (index + 1) % mentionCandidates.length);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setMentionIndex((index) => (index - 1 + mentionCandidates.length) % mentionCandidates.length);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setMention(null);
        return;
      }
      if ((event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) || event.key === 'Tab') {
        event.preventDefault();
        const candidate = mentionCandidates[Math.min(mentionIndex, mentionCandidates.length - 1)];
        if (candidate) insertMention(candidate.insert);
        return;
      }
    }
    if (slashCandidates.length > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setSlashIndex((index) => (index + 1) % slashCandidates.length);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setSlashIndex((index) => (index - 1 + slashCandidates.length) % slashCandidates.length);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setSlashClosedFor(slashQuery);
        return;
      }
      if ((event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) || event.key === 'Tab') {
        event.preventDefault();
        const candidate = slashCandidates[Math.min(slashIndex, slashCandidates.length - 1)];
        if (candidate) selectSlashCandidate(candidate);
        return;
      }
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send();
    }
  };

  const showWelcome = ready && models.length > 0 && turns.length === 0 && !live && (!activeId || Boolean(detail));

  return (
    <div className="chat-page">
      <header className="chat-header">
        <div className="chat-title-wrap">
          {conversation && editingTitle ? (
            <input
              className="chat-title-input"
              value={titleValue}
              autoFocus
              onChange={(event) => setTitleValue(event.target.value)}
              onBlur={() => void submitTitle()}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur();
                if (event.key === 'Escape') {
                  setTitleValue(conversation.title);
                  setEditingTitle(false);
                }
              }}
            />
          ) : conversation ? (
            <button className="chat-title" onClick={startEditTitle} title="点击重命名">
              {conversation.title}
            </button>
          ) : (
            <span className="chat-title is-muted">{t('chat.newTitle')}</span>
          )}
          <span className="chat-agent">{agentName}</span>
        </div>
        <div className="chat-header-actions">
          <button
            className={`ws-chip ${currentWorkspace ? 'has-ws' : ''}`}
            onClick={() => setWorkspaceModalOpen(true)}
            title={currentWorkspace?.path ?? '选择工作区'}
          >
            <Icon name="folder" size={14} />
            <span>{currentWorkspace ? currentWorkspace.name : '选择工作区'}</span>
          </button>
          {currentWorkspace && (
            <button className="link-btn" onClick={() => setFilePanelOpen(true)} title="文件面板">
              文件
            </button>
          )}
          {conversation && (
            <>
              <button
                className="link-btn"
                onClick={() => void exportConversation('markdown')}
                title="导出为 Markdown"
              >
                导出 MD
              </button>
              <button
                className="link-btn"
                onClick={() => void exportConversation('json')}
                title="导出为 JSON"
              >
                导出 JSON
              </button>
            </>
          )}
        </div>
      </header>

      {error && (
        <div className="error-banner">
          <span>{error}</span>
          <button onClick={() => setError('')} title="关闭">
            <Icon name="close" size={14} />
          </button>
        </div>
      )}
      {notice && (
        <div className="test-result ok chat-notice">
          <span>{notice}</span>
          <button onClick={() => setNotice('')} title="关闭">
            <Icon name="close" size={13} />
          </button>
        </div>
      )}

      <div className="chat-scroll" ref={scrollRef} onScroll={onScroll}>
        <div className="chat-column">
          {!ready ? (
            <div className="chat-loading">正在加载…</div>
          ) : models.length === 0 ? (
            <div className="chat-welcome">
              <div className="welcome-mark">
                <Icon name="spark" size={22} />
              </div>
              <h1 className="welcome-title">{t('chat.noModelTitle')}</h1>
              <p className="welcome-sub">{t('chat.noModelSub')}</p>
              <Link className="btn btn-primary" to="/settings?tab=models">
                {t('chat.goSettings')}
              </Link>
            </div>
          ) : activeId && !detail ? (
            <div className="chat-loading">正在加载会话…</div>
          ) : showWelcome ? (
            <div className="chat-welcome">
              <div className="welcome-mark">
                <Icon name="spark" size={22} />
              </div>
              <h1 className="welcome-title">{t('chat.welcomeTitle')}</h1>
              <p className="welcome-sub">{t('chat.welcomeSub')}</p>
              <div className="template-filter" role="tablist" aria-label={t('chat.templates')}>
                {TEMPLATE_CATEGORIES.map((category) => (
                  <button
                    key={category.id}
                    type="button"
                    role="tab"
                    aria-selected={templateCategory === category.id}
                    className={`template-chip ${templateCategory === category.id ? 'active' : ''}`}
                    onClick={() => setTemplateCategory(category.id)}
                  >
                    {pickText(category.label, lang)}
                  </button>
                ))}
              </div>
              <div className="template-grid">
                {TASK_TEMPLATES.filter((item) => templateCategory === 'all' || item.category === templateCategory).map(
                  (item) => (
                    <button
                      key={item.id}
                      className="template-card"
                      onClick={() => pickStarter(pickText(item.prompt, lang))}
                      title={pickText(item.description, lang)}
                    >
                      <span className="template-card-main">
                        <span className="template-card-title">{pickText(item.title, lang)}</span>
                        <span className="template-card-desc">{pickText(item.description, lang)}</span>
                      </span>
                      <Icon name="chevron" size={14} />
                    </button>
                  ),
                )}
              </div>
            </div>
          ) : (
            <>
              {turns.map((turn, index) => {
                const isLast = index === turns.length - 1;
                const canEdit = isLast && !running;
                return (
                  <TurnView
                    key={turn.key}
                    turn={turn}
                    canEdit={canEdit}
                    editing={editingTurnKey === turn.key}
                    editText={editText}
                    onStartEdit={() => {
                      setEditingTurnKey(turn.key);
                      setEditText(turn.input);
                    }}
                    onCancelEdit={() => setEditingTurnKey('')}
                    onEditText={setEditText}
                    onSubmitEdit={() => void rerun(turn.key, editText)}
                    onRegenerate={() => void rerun(turn.key)}
                    onRollback={rollbackRun}
                    onExecutePlan={isLast && !running ? executePlan : undefined}
                  />
                );
              })}
              {live && (
                <LiveTurnView
                  live={live}
                  hasWorkspace={Boolean(currentWorkspace)}
                  onDecide={(approvalId, decision) => void decideApproval(approvalId, decision)}
                  onAnswer={(questionId, answer) => void answerQuestion(questionId, answer)}
                />
              )}
            </>
          )}
        </div>
      </div>

      <div className="composer-wrap">
        {slashCandidates.length > 0 && (
          <div className="mention-popover slash-popover" role="listbox" aria-label="斜杠命令">
            {slashCandidates.map((candidate, index) => (
              <button
                key={candidate.key}
                type="button"
                role="option"
                aria-selected={index === slashIndex}
                className={`mention-item ${index === slashIndex ? 'active' : ''}`}
                onMouseEnter={() => setSlashIndex(index)}
                onMouseDown={(event) => {
                  event.preventDefault();
                  selectSlashCandidate(candidate);
                }}
              >
                <span className="mention-label">
                  /{candidate.name}
                  {candidate.argumentHint ? ` ${candidate.argumentHint}` : ''}
                </span>
                <span className="mention-hint">
                  {candidate.scope === 'builtin'
                    ? candidate.description
                    : `${candidate.scope === 'project' ? '项目' : '用户'}命令 · ${candidate.description}`}
                </span>
              </button>
            ))}
          </div>
        )}
        {mention && mentionCandidates.length > 0 && (
          <div
            ref={mentionPopoverRef}
            className="mention-popover mention-anchored"
            role="listbox"
            aria-label="引用内容"
            style={
              mentionPosition
                ? {
                    left: mentionPosition.left,
                    bottom: mentionPosition.bottom,
                    width: mentionPosition.width,
                    maxHeight: mentionPosition.maxHeight,
                  }
                : { visibility: 'hidden' }
            }
          >
            <div className="mention-popover-head">
              <strong>引用到对话</strong>
              <span>↑↓ 选择 · Enter 插入 · Esc 关闭</span>
            </div>
            <div className="mention-list">
              {mentionCandidates.map((candidate, index) => (
                <button
                  key={candidate.key}
                  type="button"
                  role="option"
                  aria-selected={index === mentionIndex}
                  className={`mention-item ${index === mentionIndex ? 'active' : ''}`}
                  onMouseEnter={() => setMentionIndex(index)}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    insertMention(candidate.insert);
                  }}
                >
                  <span className="mention-label">{candidate.label}</span>
                  <span className={`mention-hint mention-kind-${candidate.hint === '文件' ? 'file' : candidate.hint === '知识库' ? 'kb' : candidate.hint === '会话' ? 'conv' : 'memory'}`}>
                    {candidate.hint}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
        {contextOpen && (
          <div
            ref={contextPopoverRef}
            className="context-popover context-popover-fixed"
            role="dialog"
            aria-label="上下文窗口设置"
            style={
              contextPosition
                ? {
                    left: contextPosition.left,
                    bottom: contextPosition.bottom,
                    width: contextPosition.width,
                    maxHeight: contextPosition.maxHeight,
                  }
                : { visibility: 'hidden' }
            }
          >
            <div className="context-popover-head">
              <div>
                <strong>上下文窗口</strong>
                <span>设置会保存到当前对话</span>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setContextOpen(false)}
                title="关闭"
                aria-label="关闭上下文设置"
              >
                <Icon name="close" size={12} />
              </button>
            </div>

            <div className="context-window-summary">
              <div>
                <span>当前窗口</span>
                <strong>{contextWindowTokens > 0 ? formatTokenWithUnit(contextWindowTokens) : '未配置模型'}</strong>
              </div>
              <span className={`context-window-status ${contextWindowOverride !== null ? 'overridden' : ''}`}>
                {contextWindowOverride !== null
                  ? '已自定义'
                  : `跟随模型${selectedModel ? ` · ${formatTokenUnit(selectedModel.contextWindow)}` : ''}`}
              </span>
            </div>

            <div className="context-preset-grid" role="group" aria-label="快速选择上下文窗口">
              {CONTEXT_PRESETS.map((preset) => {
                const active =
                  (preset.value === null && contextWindowOverride === null) ||
                  (preset.value !== null && contextWindowOverride === preset.value);
                return (
                  <button
                    key={preset.label}
                    type="button"
                    className={`context-preset ${active ? 'active' : ''} ${
                      preset.value === 1_000_000 ? 'featured' : ''
                    }`}
                    onClick={() => void saveContextWindow(preset.value)}
                    aria-pressed={active}
                  >
                    <strong>{preset.label}</strong>
                    {preset.hint && <span>{preset.hint}</span>}
                  </button>
                );
              })}
            </div>

            {contextWindowOverride !== null &&
              selectedModel &&
              contextWindowOverride > selectedModel.contextWindow && (
                <div className="context-window-warning">
                  高于模型标称窗口 {formatTokenUnit(selectedModel.contextWindow)}。Harness
                  会按当前值管理上下文预算，实际可用长度仍取决于模型服务。
                </div>
              )}

            <div className="context-window-row">
              <span>自定义窗口（tokens）</span>
              <div className="context-window-input">
                <input
                  type="number"
                  min={1024}
                  max={MAX_CONTEXT_WINDOW}
                  step={1024}
                  value={windowInput}
                  onChange={(event) => setWindowInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      void saveContextWindow();
                    }
                  }}
                  placeholder={String(selectedModel?.contextWindow ?? '')}
                  aria-label="上下文窗口覆盖"
                />
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => void saveContextWindow()}>
                  应用
                </button>
                {contextWindowOverride !== null && (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => void saveContextWindow(null)}>
                    还原
                  </button>
                )}
              </div>
            </div>

            {latestPlan ? (
              latestPlan.windowTokens === contextWindowTokens ? (
                <>
                  <div className="context-popover-total">
                    上次运行：{formatTokens(latestPlan.totalTokens)} / {formatTokens(latestPlan.inputBudget)} tokens
                    · {formatContextPercentage(latestPlan.percentage, latestPlan.totalTokens > 0)}
                  </div>
                  <div className="context-breakdown">
                    <div>
                      <span>系统提示</span>
                      <strong>{formatTokens(latestPlan.systemTokens)}</strong>
                    </div>
                    <div>
                      <span>记忆</span>
                      <strong>{formatTokens(latestPlan.memoryTokens)}</strong>
                    </div>
                    <div>
                      <span>知识库</span>
                      <strong>{formatTokens(latestPlan.knowledgeTokens)}</strong>
                    </div>
                    <div>
                      <span>工具定义</span>
                      <strong>{formatTokens(latestPlan.toolTokens)}</strong>
                    </div>
                    <div>
                      <span>历史消息</span>
                      <strong>{formatTokens(latestPlan.historyTokens)}</strong>
                    </div>
                  </div>
                </>
              ) : (
                <div className="context-stale-note">
                  上次运行使用 {formatTokenUnit(latestPlan.windowTokens)} 窗口；发送下一条消息后将按{' '}
                  {formatTokenUnit(contextWindowTokens)} 重新计算上下文。
                </div>
              )
            ) : (
              <div className="empty-state compact">发送一条消息后显示上下文构成</div>
            )}

            {conversation?.summary && (
              <div className="context-summary">
                <span>当前历史摘要</span>
                <p>{conversation.summary}</p>
              </div>
            )}

            {conversation && (
              <>
                <div className="context-option-row">
                  <span>
                    本对话自动记忆
                    <small>关闭后对话结束不再提炼新记忆</small>
                  </span>
                  <button
                    type="button"
                    className={`btn btn-sm ${conversation.memoryMode === 'off' ? 'btn-ghost' : 'btn-primary'}`}
                    onClick={() => void toggleMemoryMode()}
                  >
                    {conversation.memoryMode === 'off' ? '已关闭' : '已开启'}
                  </button>
                </div>
                <div className="context-option-row">
                  <span>
                    云端模型可读记忆
                    <small>关闭后使用云端模型时不召回本地记忆</small>
                  </span>
                  <button
                    type="button"
                    className={`btn btn-sm ${conversation.allowMemoryToCloud ? 'btn-primary' : 'btn-ghost'}`}
                    onClick={() => void toggleAllowMemory()}
                  >
                    {conversation.allowMemoryToCloud ? '允许' : '禁止'}
                  </button>
                </div>
                <div className="context-option-row">
                  <span>
                    云端模型可读知识库
                    <small>关闭后使用云端模型时不召回本地知识库</small>
                  </span>
                  <button
                    type="button"
                    className={`btn btn-sm ${conversation.allowKnowledgeToCloud ? 'btn-primary' : 'btn-ghost'}`}
                    onClick={() => void toggleAllowKnowledge()}
                  >
                    {conversation.allowKnowledgeToCloud ? '允许' : '禁止'}
                  </button>
                </div>
                <details className="context-kb">
                  <summary>
                    知识库挂载：
                    {conversation.knowledgeBaseIds === null
                      ? '跟随助手'
                      : conversation.knowledgeBaseIds.length === 0
                        ? '不挂载'
                        : `${conversation.knowledgeBaseIds.length} 个`}
                  </summary>
                  <div className="context-kb-list">
                    <button type="button" className="link-btn" onClick={() => void setKnowledgeMount(null)}>
                      恢复为跟随助手
                    </button>
                    {knowledgeBases.length === 0 && <span className="field-hint">还没有知识库</span>}
                    {knowledgeBases.map((kb) => {
                      const checked = (conversation.knowledgeBaseIds ?? []).includes(kb.id);
                      return (
                        <label key={kb.id} className="checkbox-row">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleConversationKb(kb.id)}
                          />
                          {kb.name}
                        </label>
                      );
                    })}
                  </div>
                </details>
                <div className="context-popover-actions">
                  <button
                    className="btn btn-ghost btn-sm"
                    onClick={() => void compactContext()}
                    disabled={compacting}
                  >
                    {compacting ? '压缩中…' : '压缩上下文'}
                  </button>
                </div>
              </>
            )}
          </div>
        )}
        <form className="composer" ref={composerRef} onSubmit={send}>
          <textarea
            id="composer-input"
            ref={inputRef}
            value={input}
            rows={1}
            onChange={(event) => handleInput(event.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={running ? t('chat.placeholderRunning') : t('chat.placeholder')}
            aria-label={t('chat.inputLabel')}
          />
          <div className="composer-bar">
            <div className="composer-tools">
              <ModelPicker
                models={models}
                value={selectedModelId}
                onChange={(value) => void changeModel(value)}
                disabled={running}
                onOpenChange={(open) => {
                  if (!open) return;
                  setContextOpen(false);
                  setMention(null);
                }}
              />
              <Select
                value={displayedReasoningEffort}
                options={
                  reasoningSupported
                    ? REASONING_OPTIONS
                    : [{ value: 'auto', label: '推理 · 不支持', hint: '模型未开启推理能力' }]
                }
                onChange={(value) => void changeReasoningEffort(value as ReasoningEffort)}
                ariaLabel="推理强度"
                title={
                  reasoningSupported
                    ? `推理强度：${REASONING_LABELS[reasoningEffort]} · 通过 reasoning_effort 传给模型`
                    : '当前模型未标记推理能力，可在 设置 → 模型 中开启'
                }
                disabled={running || !reasoningSupported}
                leading={<Icon name="brain" size={13} />}
              />
              <Select
                value={permissionMode}
                options={[
                  { value: 'readonly', label: '只读' },
                  { value: 'ask', label: '每步询问' },
                  { value: 'auto', label: '自动' },
                ]}
                onChange={(value) => void changePermissionMode(value as 'readonly' | 'ask' | 'auto')}
                ariaLabel="权限模式"
                title="权限模式：只读 / 每步询问 / 自动"
                disabled={running}
              />
              <button
                type="button"
                className={`plan-toggle ${planMode ? 'active' : ''}`}
                onClick={() => setPlanMode((value) => !value)}
                title={t('chat.planHint')}
                disabled={running}
              >
                <Icon name="spark" size={12} />
                {t('chat.plan')}
              </button>
              <ContextRing
                plan={latestPlan}
                windowTokens={contextWindowTokens}
                overrideActive={contextWindowOverride !== null}
                open={contextOpen}
                onClick={() => {
                  setMention(null);
                  setContextOpen((value) => !value);
                }}
                buttonRef={contextTriggerRef}
              />
            </div>
            <div className="composer-actions">
              {running ? (
                <button
                  className="stop-btn"
                  type="button"
                  onClick={stop}
                  disabled={stopping}
                  title={t('chat.stop')}
                >
                  <Icon name="stop" size={14} />
                </button>
              ) : (
                <button className="send-btn" type="submit" disabled={!input.trim()} title={t('chat.send')}>
                  <Icon name="send" size={16} />
                </button>
              )}
            </div>
          </div>
        </form>
        <div className="composer-hint">{t('chat.hint')}</div>
      </div>

      {filePanelOpen && currentWorkspace && (
        <FilesPanel
          workspace={currentWorkspace}
          onClose={() => setFilePanelOpen(false)}
          onInsertReference={(path) => {
            const next = input ? `${input.replace(/\s*$/, ' ')}@${path} ` : `@${path} `;
            handleInput(next);
            inputRef.current?.focus();
          }}
          onWorktree={(created) => {
            void (async () => {
              await refreshWorkspaces();
              await selectWorkspace(created);
              setNotice(`已创建工作树并切换工作区：${created.name}`);
            })();
          }}
        />
      )}

      <WorkspaceModal
        open={workspaceModalOpen}
        currentWorkspaceId={currentWorkspace?.id ?? null}
        workspaces={workspaces}
        onClose={() => setWorkspaceModalOpen(false)}
        onSelect={selectWorkspace}
        onWorkspacesChanged={() => void refreshWorkspaces()}
      />
    </div>
  );
}
