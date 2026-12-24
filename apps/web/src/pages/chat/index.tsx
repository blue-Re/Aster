import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
  type Ref,
} from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, assetUrl, rerunMessage, streamMessage, type DownloadProgress } from '../../api';
import { BrandMark } from '../../components/brand-mark';
import { Icon } from '../../components/icons';
import { Markdown } from '../../components/markdown';
import { ModelPicker } from '../../components/model-picker';
import { ProgressBar } from '../../components/progress';
import { Select } from '../../components/select';
import { FilesPanel, WorkspaceModal } from '../../components/workspace-panels';
import {
  MAX_ATTACHMENT_BYTES,
  MAX_COMPOSER_ATTACHMENTS,
  MAX_TOTAL_ATTACHMENT_BYTES,
  attachmentBadge,
  inferAttachmentMime,
  isImageAttachment,
  isVisionImageAttachment,
  readFileAsDataUrl,
} from '../../lib/attachments';
import { excludeLivePersistedTurn } from '../../lib/chat-turns';
import { citedKnowledgeSources, groupKnowledgeSources } from '../../lib/citations';
import {
  BUILTIN_COMMANDS,
  expandCommandTemplate,
  parseSlashInput,
  slashQueryOf,
} from '../../lib/commands';
import {
  composeInputWithReferences,
  createComposerReference,
  parseComposerReferences,
  type ComposerReference,
  type ComposerReferenceKind,
} from '../../lib/composer';
import { joinList, localeFor, useI18n, type Lang, type TranslationKey } from '../../lib/i18n';
import { modelLocationLabel, reasoningLevelsForModel } from '../../lib/models';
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
  ReasoningLevel,
  Run,
  RunStep,
  StoredAttachment,
  StoredMessageAttachment,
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

type ComposerAttachment = StoredAttachment & {
  clientId: string;
  status: 'reading' | 'uploading' | 'ready';
  progress?: number | null;
  preview?: string;
};

type DisplayAttachment = {
  name: string;
  mime: string;
  size: number;
  url?: string;
  preview?: string;
};

type LiveTurn = {
  input: string;
  attachments?: DisplayAttachment[];
  runId?: string;
  reasoning: string;
  reasoningActive: boolean;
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
  compactionWorking?: boolean;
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
  attachments: StoredMessageAttachment[];
  contextPlan?: ContextPlan;
  compaction?: { summarized: boolean; upToSeq: number; messageCount: number };
  usage?: { promptTokens?: number; completionTokens?: number };
};

const REFERENCE_KIND_ICON = {
  kb: 'library',
  file: 'file',
  conv: 'chat',
  memory: 'spark',
} as const;

const REFERENCE_KIND_LABEL: Record<ComposerReferenceKind, TranslationKey> = {
  kb: 'chat.mention.kind.knowledge',
  file: 'chat.mention.kind.file',
  conv: 'chat.mention.kind.conversation',
  memory: 'chat.mention.kind.memory',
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

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatContextPercentage(value: number, hasUsage = false): string {
  if (!Number.isFinite(value) || value <= 0) return hasUsage ? '<1%' : '0%';
  if (value < 1) return '<1%';
  return `${Math.round(value)}%`;
}

const MAX_CONTEXT_WINDOW = 2_000_000;

type ContextPreset = {
  value: number | null;
  label?: string;
  labelKey?: TranslationKey;
  hintKey?: TranslationKey;
};

const CONTEXT_PRESETS: ContextPreset[] = [
  { value: null, labelKey: 'chat.context.modelDefault' },
  { value: 32_768, label: '32K' },
  { value: 131_072, label: '128K' },
  { value: 262_144, label: '256K' },
  { value: 1_000_000, label: '1M', hintKey: 'chat.context.longContext' },
];

const REASONING_OPTIONS: Array<{ value: ReasoningEffort; labelKey: TranslationKey; hintKey: TranslationKey }> = [
  { value: 'auto', labelKey: 'chat.reasoning.auto.label', hintKey: 'chat.reasoning.auto.hint' },
  { value: 'none', labelKey: 'chat.reasoning.none.label', hintKey: 'chat.reasoning.none.hint' },
  { value: 'on', labelKey: 'chat.reasoning.on.label', hintKey: 'chat.reasoning.on.hint' },
  { value: 'low', labelKey: 'chat.reasoning.low.label', hintKey: 'chat.reasoning.low.hint' },
  { value: 'medium', labelKey: 'chat.reasoning.medium.label', hintKey: 'chat.reasoning.medium.hint' },
  { value: 'high', labelKey: 'chat.reasoning.high.label', hintKey: 'chat.reasoning.high.hint' },
];

const REASONING_LABEL_KEYS: Record<ReasoningEffort, TranslationKey> = {
  auto: 'chat.reasoning.short.auto',
  none: 'chat.reasoning.short.none',
  on: 'chat.reasoning.short.on',
  low: 'chat.reasoning.short.low',
  medium: 'chat.reasoning.short.medium',
  high: 'chat.reasoning.short.high',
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

const KIND_LABEL_KEYS: Record<string, TranslationKey> = {
  preference: 'memory.kind.preference',
  identity: 'memory.kind.identity',
  work_context: 'memory.kind.workContext',
  instruction: 'memory.kind.instruction',
  fact: 'memory.kind.fact',
  note: 'memory.kind.note',
};

const ACTION_LABEL_KEYS: Record<string, TranslationKey> = {
  created: 'chat.memoryAction.created',
  updated: 'chat.memoryAction.updated',
  archived: 'chat.memoryAction.archived',
  skipped: 'chat.memoryAction.skipped',
};

const DECISION_LABEL_KEYS: Record<string, TranslationKey> = {
  allow: 'chat.decision.allow',
  allow_session: 'chat.decision.allow_session',
  allow_workspace: 'chat.decision.allow_workspace',
  allow_global: 'chat.decision.allow_global',
  deny: 'chat.decision.deny',
  cancelled: 'chat.decision.cancelled',
};

type Translate = (key: TranslationKey, vars?: Record<string, string | number>) => string;

function translatedLabel(map: Record<string, TranslationKey>, value: string, t: Translate): string {
  const key = map[value];
  return key ? t(key) : value;
}

function reasoningLabel(value: ReasoningEffort, t: Translate): string {
  return t(REASONING_LABEL_KEYS[value]);
}

function downloadText(filename: string, text: string, mime: string): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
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
        compactionWorking: false,
        knowledgeSources: streamEvent.knowledgeSources,
      };
    case 'context_compacting':
      return { ...current, compactionWorking: true };
    case 'reasoning_delta':
      return {
        ...current,
        reasoning: current.reasoning + streamEvent.text,
        reasoningActive: true,
      };
    case 'message_delta':
      return { ...current, reasoningActive: false, text: current.text + streamEvent.text };
    case 'tool_call':
      return {
        ...current,
        reasoningActive: false,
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
        reasoningActive: false,
        tools: current.tools.map((tool) =>
          tool.callId === streamEvent.callId
            ? { ...tool, result: streamEvent.result, ok: streamEvent.ok, durationMs: streamEvent.durationMs }
            : tool,
        ),
      };
    case 'approval_request':
      return {
        ...current,
        reasoningActive: false,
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
        reasoningActive: false,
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
      return { ...current, compactionWorking: false, error: streamEvent.message };
    case 'done':
      return {
        ...current,
        reasoningActive: false,
        compactionWorking: false,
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
    const attachmentStep = run.steps.find((step) => step.type === 'attachments');
    if (attachmentStep && Array.isArray(attachmentStep.items)) {
      turn.attachments = attachmentStep.items as unknown as StoredMessageAttachment[];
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
        attachments: [],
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
  const { t, lang } = useI18n();
  const locale = localeFor(lang);
  const [hovered, setHovered] = useState(false);
  const radius = 8;
  const circumference = 2 * Math.PI * radius;
  const planMatchesWindow = Boolean(plan && Math.abs(plan.windowTokens - windowTokens) < 1);
  const percentage = plan && planMatchesWindow ? Math.max(0, Math.min(100, plan.percentage)) : 0;
  const label =
    windowTokens > 0
      ? t('chat.context.label', { tokens: formatTokenUnit(windowTokens) })
      : t('chat.context.labelFallback');
  const ariaLabel =
    windowTokens > 0
      ? plan && planMatchesWindow
        ? t('chat.context.ariaActive', {
            window: formatTokenWithUnit(windowTokens, t, locale),
            used: formatTokenWithUnit(plan.totalTokens, t, locale),
            percent: formatContextPercentage(plan.percentage, plan.totalTokens > 0),
          })
        : t('chat.context.ariaConfigure', { window: formatTokenWithUnit(windowTokens, t, locale) })
      : t('chat.context.ariaSettings');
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
              <strong>{t('chat.context.windowTitle', { window: formatTokenWithUnit(windowTokens, t, locale) })}</strong>
              {plan && planMatchesWindow ? (
                <span>
                  {t('chat.context.usedLine', {
                    used: formatTokenWithUnit(plan.totalTokens, t, locale),
                    percent: formatContextPercentage(plan.percentage, plan.totalTokens > 0),
                    reserve: formatTokenWithUnit(plan.outputReserve, t, locale),
                  })}
                </span>
              ) : (
                <span>{overrideActive ? t('chat.context.overridePending') : t('chat.context.usageAfterSend')}</span>
              )}
              {overrideActive && <span>{t('chat.context.customActive')}</span>}
            </>
          ) : (
            <strong>{t('chat.context.chooseWindow')}</strong>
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
  const { t, lang } = useI18n();
  if (!plan) return null;
  const locale = localeFor(lang);
  const percentage = Math.min(100, plan.percentage);
  return (
    <div
      className="context-meter"
      title={t('chat.context.meterTitle', {
        window: formatTokenWithUnit(plan.windowTokens, t, locale),
        reserve: formatTokenWithUnit(plan.outputReserve, t, locale),
      })}
    >
      <div className="context-meter-head">
        <span>{t('chat.context.usage')}{plan.measured ? '' : t('chat.context.estimated')}</span>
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

function extractSubagentTasks(result: unknown, fallbackTitle: string): SubagentTaskSummary[] | null {
  if (!result || typeof result !== 'object') return null;
  const tasks = (result as Record<string, unknown>).tasks;
  if (!Array.isArray(tasks)) return null;
  const parsed = tasks
    .filter((item) => item && typeof item === 'object')
    .map((item) => {
      const record = item as Record<string, unknown>;
      return {
        title: String(record.title ?? fallbackTitle),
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
  const { t } = useI18n();
  const doneCount = tasks.filter((task) => task.ok).length;
  return (
    <div className="subagent-card">
      <div className="subagent-head">
        <Icon name="spark" size={13} />
        <strong>{t('chat.subagent.title')}</strong>
        <span className="subagent-count">
          {t('chat.subagent.summary', { done: doneCount, total: tasks.length })}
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
                {typeof task.steps === 'number' ? t('chat.subagent.steps', { count: task.steps }) : ''}
              </span>
              <Icon name="chevron" size={12} className="tool-chevron" />
            </summary>
            <pre className="subagent-output">{task.ok ? task.output || t('common.noOutput') : task.error ?? task.output ?? t('common.failed')}</pre>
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
  const { t } = useI18n();
  const [screenshotMissing, setScreenshotMissing] = useState(false);
  const pending = ok === undefined;
  const record = result && typeof result === 'object' ? (result as Record<string, unknown>) : null;
  const diffText = typeof record?.diff === 'string' ? record.diff : undefined;
  const screenshotPath = typeof record?.previewPath === 'string' ? record.previewPath : undefined;
  const subagentTasks = name === 'run_subagent' ? extractSubagentTasks(result, t('chat.subagent.defaultTitle')) : null;
  return (
    <details
      className={`tool-card ${ok === false ? 'is-failed' : ''}`}
      open={ok === false || Boolean(pending && output)}
    >
      <summary>
        <span className={`tool-dot ${pending ? 'pending' : ok === false ? 'failed' : 'ok'}`} />
        <span className="tool-name">{name}</span>
        <span className="tool-status">{pending ? t('common.running') : ok ? t('chat.tool.completed') : t('common.failed')}</span>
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
          <div
            className={`tool-screenshot ${screenshotMissing ? 'is-missing' : ''}`}
            data-missing-text={t('chat.tool.screenshotMissing')}
          >
            <img
              src={assetUrl(screenshotPath)}
              alt={t('chat.tool.screenshotAlt')}
              loading="lazy"
              onError={() => setScreenshotMissing(true)}
            />
            <div className="tool-screenshot-caption">
              {t('chat.tool.screenshotCaption')}
              {typeof record?.width === 'number' && typeof record?.height === 'number'
                ? ` · ${record.width}×${record.height}`
                : ''}
            </div>
          </div>
        )}
        {!pending && !subagentTasks &&
          (screenshotPath ? (
            <details className="sub-details">
              <summary>{t('chat.tool.screenshotMetadata')}</summary>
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
  const { t } = useI18n();
  const failedCount = items.filter((item) => item.ok === false).length;
  const pendingCount = items.filter((item) => item.ok === undefined).length;
  const [open, setOpen] = useState(false);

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
        <span className="tool-group-title">{t('chat.tool.calls', { count: items.length })}</span>
        <span className="tool-group-kinds" title={kinds.map(([name, count]) => `${name} ×${count}`).join(' · ')}>
          {kindSummary}
          {moreKinds}
        </span>
        <span className="tool-grow" />
        {failedCount > 0 && (
          <span className="tool-group-status failed">{t('chat.tool.failedCount', { count: failedCount })}</span>
        )}
        {currentPending && (
          <span className="tool-group-status pending">{t('chat.tool.runningName', { name: currentPending.name })}</span>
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
  const { t } = useI18n();
  if (items.length === 0) return null;
  return (
    <div className="memory-chips">
      {items.map((item, index) => (
        <span className="memory-chip" key={`${item.key}-${index}`} title={item.reason}>
          <Icon name="spark" size={12} />
          {t('chat.memoryChip', {
            action: translatedLabel(ACTION_LABEL_KEYS, item.action, t),
            kind: translatedLabel(KIND_LABEL_KEYS, item.kind, t),
            content: item.content,
          })}
        </span>
      ))}
    </div>
  );
}

function CopyButton({ text }: { text: string }) {
  const { t } = useI18n();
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
    <button className="msg-action" type="button" onClick={() => void copy()} title={t('chat.copyAnswer')}>
      <Icon name={done ? 'check' : 'copy'} size={13} />
      <span>{done ? t('common.copied') : t('common.copy')}</span>
    </button>
  );
}

function describeRunStep(step: RunStep, t: Translate, lang: Lang): string {
  switch (step.type) {
    case 'context': {
      const plan = step.plan as ContextPlan | undefined;
      const compactionNote = step.compaction
        ? (step.compaction as { summarized?: boolean }).summarized === false
          ? t('chat.trace.compactFailed')
          : t('chat.trace.compacted')
        : '';
      return t('chat.trace.context', {
        used: formatTokens(plan?.totalTokens ?? 0),
        budget: formatTokens(plan?.inputBudget ?? 0),
        note: compactionNote,
      });
    }
    case 'plan_mode':
      return t('chat.planHint');
    case 'model':
      return t('chat.trace.modelTools', { count: String(step.toolCount ?? 0) });
    case 'reasoning':
      return t('chat.trace.reasoning');
    case 'tool': {
      const status =
        step.status === 'completed'
          ? t('chat.tool.completed')
          : step.status === 'denied'
            ? t('chat.tool.denied')
            : t('chat.tool.failed');
      return t('chat.trace.tool', {
        name: String(step.name ?? ''),
        status,
        duration: Number(step.durationMs ?? 0),
      });
    }
    case 'approval':
      return t('chat.trace.approval', {
        name: String(step.name ?? ''),
        decision: translatedLabel(DECISION_LABEL_KEYS, String(step.decision ?? ''), t),
      });
    case 'question':
      return t('chat.trace.question', { question: String(step.question ?? '') });
    case 'question_answer':
      return t('chat.trace.answer', { answer: String(step.answer ?? '') });
    case 'todo': {
      const items = (step.items as TodoItem[] | undefined) ?? [];
      const list = items.map((item) => `[${item.status}] ${item.content}`);
      return t('chat.trace.todo', { items: joinList(list, lang, lang === 'en' ? '; ' : '；') });
    }
    case 'memory':
      return t('chat.trace.memory', { count: ((step.items as MemoryEventItem[] | undefined) ?? []).length });
    case 'attachments':
      return t('chat.trace.attachments', {
        count: Array.isArray(step.items) ? step.items.length : 0,
      });
    case 'subagent': {
      const tasks = (step.tasks as SubagentTaskSummary[] | undefined) ?? [];
      const list = tasks.map((task) =>
        t('chat.trace.subagentTask', {
          title: task.title,
          status: task.ok ? t('chat.tool.completed') : t('common.failed'),
        }),
      );
      return t('chat.trace.subagent', { tasks: joinList(list, lang) });
    }
    case 'context_trim':
      return t('chat.trace.contextTrim', { count: String(step.droppedGroups ?? 0) });
    default:
      return String(step.type ?? 'step');
  }
}

function RunDetails({ turn }: { turn: PersistedTurn }) {
  const { t, lang } = useI18n();
  const run = turn.run;
  const navigate = useNavigate();
  const [copied, setCopied] = useState(false);
  const [replaying, setReplaying] = useState(false);
  const [replayError, setReplayError] = useState('');
  const [exportState, setExportState] = useState<{
    format: 'markdown' | 'json';
    progress: number | null;
    done: boolean;
  } | null>(null);
  const [exportError, setExportError] = useState('');
  if (!run) return null;

  const exportTrace = async (format: 'markdown' | 'json') => {
    if (exportState && !exportState.done) return;
    setExportError('');
    setExportState({ format, progress: 0, done: false });
    try {
      const text = await api.exportRun(run.id, format, (progress: DownloadProgress) => {
        setExportState((current) =>
          current ? { ...current, progress: progress.percent } : current,
        );
      });
      downloadText(
        `run-${run.id}.${format === 'json' ? 'json' : 'md'}`,
        text,
        format === 'json' ? 'application/json;charset=utf-8' : 'text/markdown;charset=utf-8',
      );
      setExportState({ format, progress: 100, done: true });
      window.setTimeout(() => setExportState(null), 900);
    } catch (reason: any) {
      setExportState(null);
      setExportError(reason?.message ?? t('api.exportFailed', { status: '' }));
    }
  };

  const replay = async () => {
    if (replaying) return;
    setReplayError('');
    setReplaying(true);
    try {
      const result = await api.replayRun(run.id, {});
      navigate(`/chat/${result.replay.conversationId}`);
    } catch (reason: any) {
      setReplayError(reason?.message ?? t('chat.trace.replayFailed'));
    } finally {
      setReplaying(false);
    }
  };
  const duration =
    run.startedAt && run.completedAt
      ? Math.max(0, new Date(run.completedAt).getTime() - new Date(run.startedAt).getTime())
      : null;
  const steps = (run.steps ?? []) as RunStep[];
  const traceSteps = steps.filter((step) => step.type !== 'reasoning');
  return (
    <details className="run-details" open={run.status === 'failed'}>
      <summary>
        <span className="run-details-title">{t('chat.trace.title')}</span>
        <span className="run-details-meta">
          {turn.toolSteps.length
            ? t('chat.trace.toolCount', { count: turn.toolSteps.length })
            : t('chat.trace.noTools')}
          {turn.memoryItems.length ? t('chat.trace.memoryCount', { count: turn.memoryItems.length }) : ''}
          {turn.usage?.completionTokens
            ? t('chat.trace.completionTokens', { count: turn.usage.completionTokens })
            : ''}
          {duration !== null ? ` · ${duration} ms` : ''}
        </span>
        <Icon name="chevron" size={13} className="run-chevron" />
      </summary>
      <div className="run-body">
        <ContextMeter plan={turn.contextPlan} />
        {traceSteps.length > 0 && (
          <div className="timeline">
            {traceSteps.map((step, index) => (
              <div className="timeline-row" key={index}>
                <span className="timeline-dot" />
                <span className="timeline-text">{describeRunStep(step, t, lang)}</span>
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
            <span>{copied ? t('common.copied') : t('chat.trace.copyRunId')}</span>
          </button>
          <button
            className="msg-action"
            type="button"
            onClick={() => void exportTrace('markdown')}
            disabled={Boolean(exportState && !exportState.done)}
          >
            <span>
              {exportState && !exportState.done && exportState.format === 'markdown'
                ? t('chat.trace.exporting')
                : t('chat.trace.exportMd')}
            </span>
          </button>
          <button
            className="msg-action"
            type="button"
            onClick={() => void exportTrace('json')}
            disabled={Boolean(exportState && !exportState.done)}
          >
            <span>{exportState && !exportState.done && exportState.format === 'json' ? t('chat.trace.exporting') : 'JSON'}</span>
          </button>
          <button
            className="msg-action"
            type="button"
            onClick={() => void replay()}
            disabled={replaying}
            title={t('chat.trace.replayHint')}
          >
            <Icon name="refresh" size={12} />
            <span>{replaying ? t('chat.trace.replaying') : t('chat.trace.replay')}</span>
          </button>
          {replayError && <span className="run-replay-error">{replayError}</span>}
        </div>
        {exportState && (
          <div className="run-export-progress">
            <ProgressBar
              compact
              value={exportState.progress}
              indeterminate={!exportState.done && exportState.progress === null}
              tone={exportState.done ? 'success' : 'accent'}
              label={exportState.done ? t('common.success') : t('chat.trace.exporting')}
              detail={exportState.progress !== null ? `${exportState.progress}%` : undefined}
            />
          </div>
        )}
        {exportError && <span className="run-replay-error">{exportError}</span>}
      </div>
    </details>
  );
}

function UserMessageContent({
  source,
  attachments,
  referenceLabels,
}: {
  source: string;
  attachments?: DisplayAttachment[];
  referenceLabels: Map<string, string>;
}) {
  const { t } = useI18n();
  const parsed = useMemo(() => parseComposerReferences(source), [source]);
  const hasAttachments = Boolean(attachments && attachments.length > 0);
  const hasReferences = parsed.references.length > 0;
  if (!hasAttachments && !hasReferences) {
    return <span className="user-message-text">{source}</span>;
  }
  return (
    <div className="user-message-content">
      {hasAttachments && (
        <div className="message-attachments">
          {attachments?.map((attachment, index) => {
            const src = attachment.preview ?? (attachment.url ? assetUrl(attachment.url) : '');
            const href = attachment.url
              ? `${assetUrl(attachment.url)}${attachment.url.includes('?') ? '&' : '?'}download=1`
              : attachment.preview ?? '';
            const image = isImageAttachment(attachment.mime);
            const meta = `${attachmentBadge(attachment.mime, attachment.name)} · ${formatFileSize(attachment.size)}`;
            const content = (
              <>
                {image && src ? (
                  <img src={src} alt={attachment.name} loading="lazy" />
                ) : (
                  <span className="message-attachment-icon">
                    <Icon name="file" size={20} />
                  </span>
                )}
                <figcaption>
                  <span>{attachment.name}</span>
                  <small>{meta}</small>
                </figcaption>
              </>
            );
            return (
              href ? (
                <a
                  className="message-attachment"
                  href={href}
                  download={attachment.name}
                  key={`${attachment.name}-${index}`}
                  title={attachment.name}
                >
                  {content}
                </a>
              ) : (
                <div className="message-attachment" key={`${attachment.name}-${index}`} title={attachment.name}>
                  {content}
                </div>
              )
            );
          })}
        </div>
      )}
      {hasReferences && (
        <div className="message-references">
          {parsed.references.map((reference) => (
            <span
              className={`message-ref ref-kind-${reference.kind}`}
              key={reference.key}
              title={reference.token}
            >
              <Icon name={REFERENCE_KIND_ICON[reference.kind]} size={11} />
              <span className="message-ref-kind">{t(REFERENCE_KIND_LABEL[reference.kind])}</span>
              <span className="message-ref-label">
                {referenceLabels.get(reference.token) ?? reference.label}
              </span>
            </span>
          ))}
        </div>
      )}
      {parsed.body && <span className="user-message-text">{parsed.body}</span>}
    </div>
  );
}

function CitationSources({ sources }: { sources: KnowledgeSource[] }) {
  const { t } = useI18n();
  const groups = useMemo(() => groupKnowledgeSources(sources), [sources]);
  const compactDefault = sources.length > 2 || groups.length > 1;
  const [open, setOpen] = useState(!compactDefault);

  useEffect(() => {
    setOpen(!compactDefault);
  }, [compactDefault, sources.length]);

  if (sources.length === 0) return null;
  const preview = groups
    .slice(0, 2)
    .map((group) => group.title)
    .join(' · ') + (groups.length > 2 ? ` +${groups.length - 2}` : '');

  return (
    <details
      className={`citation-panel${open ? ' is-open' : ''}`}
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="citation-panel-summary" title={preview}>
        <span className="citation-panel-icon">
          <Icon name="library" size={14} />
        </span>
        <span className="citation-panel-copy">
          <span className="citation-panel-title">{t('chat.turn.citations')}</span>
          <span className="citation-panel-preview">{preview}</span>
        </span>
        <span className="citation-panel-count">
          {t('chat.turn.citationSummary', { docs: groups.length, chunks: sources.length })}
        </span>
        <span className="citation-panel-toggle" aria-label={t('chat.turn.citationToggle')}>
          <Icon name="chevron" size={13} />
        </span>
      </summary>
      <div className="citation-panel-body">
        {groups.map((group) => (
          <section className="citation-group" key={group.key}>
            <div className="citation-group-head">
              <Icon name="file" size={13} />
              <strong className="citation-group-title">{group.title}</strong>
              <span className="citation-group-count">
                {t('chat.turn.citationChunkCount', { count: group.sources.length })}
              </span>
              <span className="citation-index-list">
                {group.indices.map((index) => (
                  <span className="citation-index" key={index}>[{index}]</span>
                ))}
              </span>
            </div>
            <div className="citation-chunks">
              {group.sources.map((source) => (
                <div className="citation-chunk" key={source.chunkId}>
                  <span className="citation-index">[{source.index}]</span>
                  <p>{source.snippet}</p>
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>
    </details>
  );
}

type TurnViewProps = {
  turn: PersistedTurn;
  referenceLabels: Map<string, string>;
  canEdit: boolean;
  editing: boolean;
  editText: string;
  onStartEdit: () => void;
  onCancelEdit: () => void;
  onEditText: (value: string) => void;
  onSubmitEdit: () => void;
  onRegenerate: () => void;
  onRollback?: (runId: string) => boolean | void | Promise<boolean | void>;
  onExecutePlan?: () => void;
};

function TurnView({
  turn,
  referenceLabels,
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
  const { t, lang } = useI18n();
  const [changesHidden, setChangesHidden] = useState(false);
  const [changesBusy, setChangesBusy] = useState<'accept' | 'rollback' | null>(null);
  const [changesError, setChangesError] = useState('');
  const run = turn.run;
  useEffect(() => {
    setChangesHidden(false);
    setChangesBusy(null);
    setChangesError('');
  }, [run?.id]);
  const failed = run?.status === 'failed';
  const cancelled = run?.status === 'cancelled';
  const finalText =
    turn.assistantTexts.length > 0 ? turn.assistantTexts[turn.assistantTexts.length - 1] : '';
  const intermediate = turn.assistantTexts.slice(0, -1);
  const steps = (run?.steps ?? []) as RunStep[];
  const displayToolSteps = turn.toolSteps.filter((step) => step.name !== 'ask_user_question');
  const fileChanges = turn.toolSteps
    .flatMap((step) =>
      Array.isArray(step.fileChanges) ? (step.fileChanges as FileChangeSummary[]) : [],
    )
    .filter((change) => change.resolution !== 'accepted' && change.resolution !== 'rolled_back');
  const todoStep = [...steps].reverse().find((step) => step.type === 'todo') as
    | { items?: TodoItem[] }
    | undefined;
  const isPlan = steps.some((step) => step.type === 'plan_mode');
  const contextStep = steps.find((step) => step.type === 'context') as
    | { knowledgeSources?: KnowledgeSource[] }
    | undefined;
  const knowledgeSources = contextStep?.knowledgeSources ?? [];
  const citedSources = citedKnowledgeSources(knowledgeSources, turn.assistantTexts);
  const answersByQuestion = new Map<string, string>();
  for (const step of steps) {
    if (step.type === 'question_answer') {
      const id = String(step.questionId ?? step.callId ?? '');
      if (id) answersByQuestion.set(id, String(step.answer ?? ''));
    }
  }
  const questionHistory: QuestionHistoryItem[] = steps
    .filter((step) => step.type === 'question')
    .map((step) => {
      const id = String(step.questionId ?? step.callId ?? '');
      return {
        question: String(step.question ?? '').trim(),
        answer: answersByQuestion.get(id)?.trim() ?? '',
      };
    })
    .filter((item) => item.question && item.answer);
  const reasoningText = steps
    .filter((step) => step.type === 'reasoning')
    .map((step) => String(step.text ?? '').trim())
    .filter(Boolean)
    .join('\n\n');
  const compactionView: CompactionView | null = turn.compaction
    ? {
        status: turn.compaction.summarized ? 'done' : 'failed',
        messageCount: turn.compaction.messageCount,
        auto: true,
      }
    : null;

  const acceptChanges = async () => {
    if (!run || changesBusy) return;
    setChangesBusy('accept');
    setChangesError('');
    try {
      await api.acceptRun(run.id);
      setChangesHidden(true);
    } catch (reason: any) {
      setChangesError(reason?.message ?? t('chat.error.changesAction'));
    } finally {
      setChangesBusy(null);
    }
  };

  const rollbackChanges = async () => {
    if (!run || !onRollback || changesBusy) return;
    if (!window.confirm(t('chat.turn.rollbackConfirm'))) return;
    setChangesBusy('rollback');
    setChangesError('');
    try {
      const ok = await onRollback(run.id);
      if (ok !== false) setChangesHidden(true);
    } finally {
      setChangesBusy(null);
    }
  };

  return (
    <article className="turn">
      {editing ? (
        <div className="edit-box">
          <textarea
            value={editText}
            autoFocus
            rows={3}
            onChange={(event) => onEditText(event.target.value)}
            aria-label={t('chat.turn.editLabel')}
          />
          <div className="edit-box-actions">
            <span className="edit-hint">{t('chat.turn.editHint')}</span>
            <button className="btn btn-ghost btn-sm" onClick={onCancelEdit}>
              {t('common.cancel')}
            </button>
            <button className="btn btn-primary btn-sm" onClick={onSubmitEdit} disabled={!editText.trim()}>
              {t('chat.turn.saveAndResend')}
            </button>
          </div>
        </div>
      ) : (
        <div className="user-row">
          <div className="user-bubble">
            <UserMessageContent
              source={turn.input}
              attachments={turn.attachments}
              referenceLabels={referenceLabels}
            />
          </div>
          {canEdit && (
            <button className="user-edit-btn" onClick={onStartEdit} title={t('chat.turn.editAndResend')}>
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
        {compactionView && <CompactionNotice view={compactionView} />}
        <QuestionHistory items={questionHistory} />
        {displayToolSteps.length > 0 && (
          <ToolCollection
            items={displayToolSteps.map((step, index) => ({
              key: `${String(step.callId ?? step.name ?? 'tool')}-${index}`,
              name: String(step.name ?? 'tool'),
              args: step.arguments,
              result: step.result,
              ok: step.status !== 'failed',
              durationMs: typeof step.durationMs === 'number' ? step.durationMs : undefined,
            }))}
          />
        )}
        {reasoningText && <ReasoningBlock text={reasoningText} />}
        {finalText ? (
          <div className="assistant-text">
            <Markdown source={finalText} />
          </div>
        ) : failed ? (
          <div className="error-inline">{run?.error ?? t('chat.turn.runFailed')}</div>
        ) : null}
        {cancelled && <div className="turn-note">{t('chat.turn.stopped')}</div>}

        <CitationSources sources={citedSources} />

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

        {!changesHidden && fileChanges.length > 0 && (
          <div className="changes-bar">
            <div className="changes-summary">
              <Icon name="edit" size={13} />
              <strong>{t('chat.turn.changedFiles', { count: fileChanges.length })}</strong>
              <span className="changes-files">{joinList(fileChanges.map((file) => file.path), lang)}</span>
            </div>
            <div className="changes-actions">
              {changesError && <span className="changes-error">{changesError}</span>}
              <button
                className="btn btn-ghost btn-sm"
                onClick={() => void acceptChanges()}
                disabled={changesBusy !== null}
              >
                {changesBusy === 'accept' ? t('chat.turn.accepting') : t('chat.turn.accept')}
              </button>
              <button
                className="btn btn-ghost btn-sm danger"
                onClick={() => void rollbackChanges()}
                disabled={changesBusy !== null}
              >
                {changesBusy === 'rollback' ? t('chat.turn.rollingBack') : t('chat.turn.rollback')}
              </button>
            </div>
          </div>
        )}

        {isPlan && onExecutePlan && (
          <div className="plan-note">
            <span>{t('chat.turn.planNote')}</span>
            <button className="btn btn-primary btn-sm" onClick={onExecutePlan}>
              {t('chat.turn.executePlan')}
            </button>
          </div>
        )}

        <MemoryChips items={turn.memoryItems} />
        <div className="turn-actions">
          {finalText && <CopyButton text={finalText} />}
          {canEdit && failed && (
            <button className="msg-action" onClick={onRegenerate} title={t('chat.turn.retryTitle')}>
              <Icon name="refresh" size={13} />
              <span>{t('common.retry')}</span>
            </button>
          )}
          {canEdit && !failed && (
            <button className="msg-action" onClick={onRegenerate} title={t('chat.turn.regenerateTitle')}>
              <Icon name="refresh" size={13} />
              <span>{t('chat.turn.regenerate')}</span>
            </button>
          )}
        </div>
        <RunDetails turn={turn} />
      </div>
    </article>
  );
}

function QuestionCard({ question, onSubmit }: { question: LiveQuestion; onSubmit: (answer: string) => void }) {
  const { t } = useI18n();
  const [value, setValue] = useState('');
  if (question.answer) {
    return (
      <div className="question-card answered">
        <div className="question-head">
          <Icon name="info" size={14} />
          <strong>{t('chat.turn.answered')}</strong>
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
        <strong>{t('chat.question.agentAsks')}</strong>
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
          placeholder={t('chat.question.placeholder')}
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
          {t('chat.question.answer')}
        </button>
      </div>
    </div>
  );
}

type QuestionHistoryItem = { question: string; answer: string };

type CompactionView = {
  status: 'working' | 'done' | 'failed' | 'empty';
  messageCount?: number;
  summary?: string | null;
  auto?: boolean;
};

function CompactionNotice({ view }: { view: CompactionView }) {
  const { t } = useI18n();
  if (view.status === 'working') {
    return (
      <div className="compaction-notice is-working" role="status" aria-live="polite">
        <span className="reasoning-indicator" aria-hidden="true" />
        <div className="compaction-copy">
          <strong>{t('chat.compaction.working')}</strong>
          <span>{t('chat.compaction.workingHint')}</span>
        </div>
      </div>
    );
  }
  if (view.status === 'empty') {
    return (
      <div className="compaction-notice is-empty" role="status">
        <span className="compaction-icon" aria-hidden="true">
          <Icon name="archive" size={14} />
        </span>
        <div className="compaction-copy">
          <strong>{t('chat.compaction.empty')}</strong>
        </div>
      </div>
    );
  }
  const failed = view.status === 'failed';
  return (
    <div
      className={`compaction-notice ${failed ? 'is-failed' : 'is-done'}`}
      role="status"
      aria-live="polite"
    >
      <span className="compaction-icon" aria-hidden="true">
        <Icon name={failed ? 'info' : 'archive'} size={14} />
      </span>
      <div className="compaction-main">
        <div className="compaction-copy">
          <strong>
            {failed
              ? t('chat.compaction.failedTitle')
              : t(view.auto ? 'chat.compaction.autoDoneTitle' : 'chat.compaction.doneTitle')}
          </strong>
          <span>
            {failed
              ? t(view.auto ? 'chat.compaction.failedAuto' : 'chat.compaction.failed')
              : t(view.auto ? 'chat.compaction.autoDone' : 'chat.compaction.done', {
                  count: view.messageCount ?? 0,
                })}
          </span>
        </div>
        {view.summary && (
          <details className="compaction-summary">
            <summary>{t('chat.compaction.viewSummary')}</summary>
            <p>{view.summary}</p>
          </details>
        )}
      </div>
    </div>
  );
}

function QuestionHistory({ items }: { items: QuestionHistoryItem[] }) {
  const { t } = useI18n();
  if (items.length === 0) return null;
  const latest = items[items.length - 1];
  return (
    <details className="qa-history">
      <summary>
        <span className="qa-history-icon" aria-hidden="true">
          <Icon name="chat" size={13} />
        </span>
        <span className="qa-history-title">
          {t('chat.question.history', { count: items.length })}
        </span>
        <span className="qa-history-preview">{latest.answer}</span>
        <Icon name="chevron" size={13} className="qa-history-chevron" />
      </summary>
      <div className="qa-history-body">
        {items.map((item, index) => (
          <div className="qa-history-item" key={`${item.question}-${index}`}>
            <div className="qa-history-line">
              <span className="qa-history-label">{t('chat.question.agent')}</span>
              <span className="qa-history-value">{item.question}</span>
            </div>
            <div className="qa-history-line qa-history-answer">
              <span className="qa-history-label">{t('chat.question.you')}</span>
              <span className="qa-history-value">{item.answer}</span>
            </div>
          </div>
        ))}
      </div>
    </details>
  );
}

function ReasoningBlock({ text, active = false }: { text: string; active?: boolean }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <details
      className={`reasoning-block${active ? ' is-active' : ''}`}
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <span className="reasoning-indicator" aria-hidden="true" />
        <span className="reasoning-title">
          {t(active ? 'chat.reasoning.active' : 'chat.reasoning.done')}
        </span>
        <Icon name="chevron" size={13} className="reasoning-chevron" />
      </summary>
      <pre className="reasoning-text">{text}</pre>
    </details>
  );
}

function LiveTurnView({
  live,
  referenceLabels,
  hasWorkspace,
  onDecide,
  onAnswer,
}: {
  live: LiveTurn;
  referenceLabels: Map<string, string>;
  hasWorkspace: boolean;
  onDecide: (approvalId: string, decision: string) => void;
  onAnswer: (questionId: string, answer: string) => void;
}) {
  const { t } = useI18n();
  const streaming = live.status === 'streaming';
  const pendingQuestions = live.questions.filter((question) => !question.answer);
  const answeredQuestions = live.questions
    .filter((question) => Boolean(question.answer))
    .map((question) => ({ question: question.question, answer: question.answer ?? '' }));
  const displayTools = live.tools.filter((tool) => tool.name !== 'ask_user_question');
  const citedSources = citedKnowledgeSources(live.knowledgeSources ?? [], [live.text]);
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (!streaming) return;
    const timer = window.setInterval(() => setElapsed((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [streaming]);
  return (
    <article className="turn">
      <div className="user-row">
        <div className="user-bubble">
          <UserMessageContent
            source={live.input}
            attachments={live.attachments}
            referenceLabels={referenceLabels}
          />
        </div>
      </div>
      <div className="assistant-block">
        {live.approvals.map((approval) => {
          const oneOffOnly =
            approval.tool === 'computer' || (approval.tool === 'run_command' && approval.risk === 'high');
          return (
            <div className={`approval-card risk-${approval.risk}`} key={approval.approvalId}>
              <div className="approval-head">
                <Icon name="info" size={14} />
                <strong>{t('chat.approval.needsConfirm')}</strong>
                <span className={`risk-tag ${approval.risk}`}>
                  {approval.risk === 'high' ? t('chat.approval.risk.high') : approval.risk === 'medium' ? t('chat.approval.risk.medium') : t('chat.approval.risk.low')}
                </span>
              </div>
              <div className="approval-summary">{approval.summary}</div>
              {approval.reason && <div className="approval-reason">{approval.reason}</div>}
              <pre className="approval-args">{formatValue(approval.arguments)}</pre>
              {approval.decision ? (
                <div className="approval-done">{t('chat.approval.chosen', { decision: translatedLabel(DECISION_LABEL_KEYS, approval.decision, t) })}</div>
              ) : (
                <div className="approval-actions">
                  <button className="btn btn-primary btn-sm" onClick={() => onDecide(approval.approvalId, 'allow')}>
                    {t('chat.decision.allow')}
                  </button>
                  {!oneOffOnly && (
                    <>
                      <button
                        className="btn btn-ghost btn-sm"
                        onClick={() => onDecide(approval.approvalId, 'allow_session')}
                      >
                        {t('chat.decision.allow_session')}
                      </button>
                      {hasWorkspace && (
                        <button
                          className="btn btn-ghost btn-sm"
                          onClick={() => onDecide(approval.approvalId, 'allow_workspace')}
                        >
                          {t('chat.decision.allow_workspace')}
                        </button>
                      )}
                      <button
                        className="btn btn-ghost btn-sm"
                        onClick={() => onDecide(approval.approvalId, 'allow_global')}
                      >
                        {t('chat.decision.allow_global')}
                      </button>
                    </>
                  )}
                  <button
                    className="btn btn-ghost btn-sm danger"
                    onClick={() => onDecide(approval.approvalId, 'deny')}
                  >
                    {t('chat.decision.deny')}
                  </button>
                </div>
              )}
            </div>
          );
        })}

        {pendingQuestions.map((question) => (
          <QuestionCard
            key={question.questionId}
            question={question}
            onSubmit={(answer) => onAnswer(question.questionId, answer)}
          />
        ))}

        <QuestionHistory items={answeredQuestions} />

        {displayTools.length > 0 && (
          <ToolCollection
            items={displayTools.map((tool) => ({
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

        {live.compactionWorking && <CompactionNotice view={{ status: 'working' }} />}
        {live.compaction && (
          <CompactionNotice
            view={{
              status: live.compaction.summarized ? 'done' : 'failed',
              messageCount: live.compaction.messageCount,
            }}
          />
        )}

        {live.reasoning && (
          <ReasoningBlock text={live.reasoning} active={streaming && live.reasoningActive} />
        )}

        {live.text ? (
          <div className="assistant-text">
            <Markdown source={live.text} />
            {streaming && <span className="stream-cursor" />}
          </div>
        ) : streaming && !live.reasoning && live.approvals.every((item) => item.decision) && pendingQuestions.length === 0 ? (
          <div className="thinking-line">
            <span className="thinking-dot" />
            <span className="thinking-dot" />
            <span className="thinking-dot" />
          </div>
        ) : null}
        <CitationSources sources={citedSources} />
        {live.error && <div className="error-inline">{live.error}</div>}
        {live.status === 'cancelled' && <div className="turn-note">{t('chat.turn.stopped')}</div>}
        {streaming && (
          <div className="turn-note">
            {t('chat.live.running', { seconds: elapsed })}
            {live.tools.length > 0 ? t('chat.live.tools', { count: live.tools.length }) : ''}
            {live.approvals.some((item) => !item.decision) ? t('chat.live.waiting') : ''}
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
  const [composerReferences, setComposerReferences] = useState<ComposerReference[]>([]);
  const [composerAttachments, setComposerAttachments] = useState<ComposerAttachment[]>([]);
  const [draggingFiles, setDraggingFiles] = useState(false);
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
  const [compactionFeedback, setCompactionFeedback] = useState<CompactionView | null>(null);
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
  const [exportState, setExportState] = useState<{
    format: 'markdown' | 'json';
    progress: number | null;
    done: boolean;
  } | null>(null);
  const { t, lang } = useI18n();
  const locale = localeFor(lang);
  const [atBottom, setAtBottom] = useState(true);

  const scrollRef = useRef<HTMLDivElement>(null);
  const chatColumnRef = useRef<HTMLDivElement>(null);
  const programmaticScrollTopRef = useRef<number | null>(null);
  const skipDetailFetchRef = useRef<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const attachmentInputRef = useRef<HTMLInputElement>(null);
  const composerRef = useRef<HTMLFormElement>(null);
  const contextTriggerRef = useRef<HTMLButtonElement>(null);
  const contextPopoverRef = useRef<HTMLDivElement>(null);
  const mentionPopoverRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const activeIdRef = useRef<string | undefined>(activeId);
  const composerSessionRef = useRef(0);
  const removedAttachmentClientsRef = useRef(new Set<string>());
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
  const agentName = agent?.name ?? conversation?.agentName ?? t('nav.assistantFallback');

  const selectedModelId = conversation
    ? conversation.modelId ?? agent?.modelId ?? models[0]?.id ?? ''
    : draftModelId || preferredModelId || defaultAgent?.modelId || models[0]?.id || '';
  const selectedModel = models.find((item) => item.id === selectedModelId) ?? null;

  const currentWorkspaceId = conversation?.workspaceId ?? draftWorkspaceId ?? '';
  const currentWorkspace = workspaces.find((item) => item.id === currentWorkspaceId) ?? null;
  const permissionMode = conversation?.permissionMode ?? draftPermissionMode;
  const reasoningLevels = reasoningLevelsForModel(selectedModel);
  const requestedReasoningEffort = conversation?.reasoningEffort ?? draftReasoningEffort;
  const reasoningSupported = reasoningLevels.length > 0;
  const reasoningEffort: ReasoningEffort =
    reasoningSupported &&
    (requestedReasoningEffort === 'auto' ||
      reasoningLevels.includes(requestedReasoningEffort as ReasoningLevel))
      ? requestedReasoningEffort
      : 'auto';
  const displayedReasoningEffort = reasoningEffort;
  const reasoningOptions = REASONING_OPTIONS.filter(
    (option) =>
      option.value === 'auto' ||
      reasoningLevels.includes(option.value as ReasoningLevel),
  );
  const contextWindowOverride = conversation ? conversation.contextWindowOverride : draftContextWindow;
  const contextWindowTokens = contextWindowOverride ?? selectedModel?.contextWindow ?? 0;
  const visionSupported = Boolean(selectedModel?.capabilities?.includes('vision'));
  const hasPendingAttachments = composerAttachments.some((item) => item.status !== 'ready');
  const hasVisionImages = composerAttachments.some(
    (item) => item.status === 'ready' && isVisionImageAttachment(item.mime),
  );

  const referenceLabels = useMemo(() => {
    const labels = new Map<string, string>();
    for (const base of knowledgeBases) labels.set(`@kb:${base.id}`, base.name);
    for (const item of conversations) {
      labels.set(`@conv:${item.id}`, item.title || item.id);
    }
    return labels;
  }, [knowledgeBases, conversations]);

  const turns = useMemo(() => buildTurns(detail), [detail]);
  const visibleTurns = useMemo(() => excludeLivePersistedTurn(turns, live), [turns, live]);

  const latestPlan = useMemo(() => {
    if (live?.plan) return live.plan;
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      if (turns[i].contextPlan) return turns[i].contextPlan;
    }
    return undefined;
  }, [live, turns]);

  const draftKey = `harness:draft:${activeId ?? 'new'}`;

  const persistDraft = useCallback(
    (body: string, references: ComposerReference[]) => {
      try {
        const composite = composeInputWithReferences(body, references);
        if (composite) localStorage.setItem(draftKey, composite);
        else localStorage.removeItem(draftKey);
      } catch {
        // 忽略本地存储不可用
      }
    },
    [draftKey],
  );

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
    if (skipDetailFetchRef.current && skipDetailFetchRef.current !== activeId) {
      skipDetailFetchRef.current = null;
    }
    setError('');
    setNotice('');
    setCompactionFeedback(null);
    setAtBottom(true);
    setEditingTitle(false);
    setEditingTurnKey('');
    setEditText('');
    let draft = '';
    try {
      draft = localStorage.getItem(draftKey) ?? '';
    } catch {
      draft = '';
    }
    const parsedDraft = parseComposerReferences(draft);
    setInput(parsedDraft.body);
    setComposerReferences(parsedDraft.references);
    composerSessionRef.current += 1;
    removedAttachmentClientsRef.current.clear();
    setComposerAttachments([]);
    setDraggingFiles(false);
    if (!activeId) {
      setDetail(null);
      stickRef.current = true;
      setAtBottom(true);
      return;
    }
    if (skipDetailFetchRef.current === activeId) {
      skipDetailFetchRef.current = null;
      stickRef.current = true;
      setAtBottom(true);
      return;
    }
    let cancelled = false;
    stickRef.current = true;
    setAtBottom(true);
    api
      .conversation(activeId)
      .then((data) => {
        if (!cancelled) setDetail(data);
      })
      .catch((reason: any) => {
        if (!cancelled) {
          setDetail(null);
          setError(reason?.message ?? t('chat.error.loadConversation'));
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

  const scrollToBottom = useCallback(() => {
    const element = scrollRef.current;
    if (!element) return;
    const target = Math.max(0, element.scrollHeight - element.clientHeight);
    programmaticScrollTopRef.current = target;
    element.scrollTop = target;
  }, []);

  useLayoutEffect(() => {
    if (!stickRef.current) return;
    scrollToBottom();
    const frame = window.requestAnimationFrame(() => {
      if (stickRef.current) scrollToBottom();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [detail, live, activeId, compactionFeedback, scrollToBottom]);

  useLayoutEffect(() => {
    const content = chatColumnRef.current;
    if (!content || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (stickRef.current) scrollToBottom();
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [activeId, scrollToBottom]);

  const onScroll = () => {
    const element = scrollRef.current;
    if (!element) return;
    const target = programmaticScrollTopRef.current;
    if (target !== null && Math.abs(element.scrollTop - target) <= 2) {
      programmaticScrollTopRef.current = null;
      stickRef.current = true;
      setAtBottom(true);
      return;
    }
    programmaticScrollTopRef.current = null;
    const nextStick = element.scrollHeight - element.scrollTop - element.clientHeight <= 48;
    stickRef.current = nextStick;
    setAtBottom(nextStick);
  };

  const handleInput = (value: string, references: ComposerReference[] = composerReferences) => {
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
    persistDraft(value, references);
  };

  const mentionCandidates = useMemo(() => {
    if (!mention) {
      return [] as Array<{
        key: string;
        label: string;
        insert: string;
        hint: string;
        kind: 'upload' | 'file' | 'kb' | 'conv' | 'memory';
      }>;
    }
    const keyword = mention.query.toLowerCase();
    const uploadLabel = t('chat.mention.upload.label');
    const uploadMatches =
      !keyword ||
      uploadLabel.toLowerCase().includes(keyword) ||
      ['upload', 'attach', 'file', 'local'].some((term) => term.startsWith(keyword));
    const uploads = uploadMatches
      ? [{
          key: 'upload-local',
          label: uploadLabel,
          insert: '',
          hint: t('chat.mention.upload.hint'),
          kind: 'upload' as const,
        }]
      : [];
    const files = workspaceFiles
      .filter((file) => file.toLowerCase().includes(keyword))
      .slice(0, 8)
      .map((file) => ({
        key: `f:${file}`,
        label: file,
        insert: `@${file} `,
        hint: t('chat.mention.kind.file'),
        kind: 'file' as const,
      }));
    const kbs = knowledgeBases
      .filter((item) => item.name.toLowerCase().includes(keyword))
      .slice(0, 5)
      .map((item) => ({
        key: `kb:${item.id}`,
        label: item.name,
        insert: `@kb:${item.id} `,
        hint: t('chat.mention.kind.knowledge'),
        kind: 'kb' as const,
      }));
    const convs = conversations
      .filter((item) => item.id !== activeId && item.title.toLowerCase().includes(keyword))
      .slice(0, 4)
      .map((item) => ({
        key: `c:${item.id}`,
        label: item.title,
        insert: `@conv:${item.id} `,
        hint: t('chat.mention.kind.conversation'),
        kind: 'conv' as const,
      }));
    const memoryHints =
      !keyword || 'memory:'.startsWith(keyword) || keyword.startsWith('memory:')
        ? [{
            key: 'memory-hint',
            label: t('chat.mention.memoryHint'),
            insert: '@memory:',
            hint: t('chat.mention.kind.memory'),
            kind: 'memory' as const,
          }]
        : [];
    return [...uploads, ...files, ...kbs, ...memoryHints, ...convs];
  }, [mention, workspaceFiles, knowledgeBases, conversations, activeId, t]);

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

  const openAttachmentPicker = () => {
    if (running) return;
    if (composerAttachments.length >= MAX_COMPOSER_ATTACHMENTS) {
      setError(t('chat.attachment.maxCount', { count: MAX_COMPOSER_ATTACHMENTS }));
      return;
    }
    attachmentInputRef.current?.click();
  };

  const insertMention = (candidate: (typeof mentionCandidates)[number]) => {
    if (!mention) return;
    const before = input.slice(0, mention.start);
    const after = input.slice(mention.start + 1 + mention.query.length);
    if (candidate.kind === 'memory') {
      handleInput(before + candidate.insert + after);
      setMention(null);
      window.setTimeout(() => inputRef.current?.focus(), 0);
      return;
    }
    const body = `${before}${after}`.replace(/[ \t]{2,}/g, ' ').replace(/^[ \t]+/, '');
    if (candidate.kind === 'upload') {
      handleInput(body, composerReferences);
      setMention(null);
      window.setTimeout(() => {
        openAttachmentPicker();
        inputRef.current?.focus();
      }, 0);
      return;
    }
    const reference = createComposerReference(candidate.insert.trim(), candidate.label);
    const nextReferences = composerReferences.some((item) => item.token === reference.token)
      ? composerReferences
      : [...composerReferences, reference];
    setComposerReferences(nextReferences);
    handleInput(body, nextReferences);
    setMention(null);
    window.setTimeout(() => inputRef.current?.focus(), 0);
  };

  const removeComposerReference = (key: string) => {
    const next = composerReferences.filter((reference) => reference.key !== key);
    setComposerReferences(next);
    persistDraft(input, next);
    window.setTimeout(() => inputRef.current?.focus(), 0);
  };

  const removeComposerAttachment = (clientId: string) => {
    const target = composerAttachments.find((item) => item.clientId === clientId);
    if (!target) return;
    removedAttachmentClientsRef.current.add(clientId);
    setComposerAttachments((current) => current.filter((item) => item.clientId !== clientId));
    if (target.status === 'ready' && target.id) {
      void api.deleteAttachment(target.id).catch(() => undefined);
    }
    window.setTimeout(() => inputRef.current?.focus(), 0);
  };

  type IncomingAttachment = File | { name: string; mime: string; size: number; dataUrl: string };

  const addComposerAttachments = async (inputs: IncomingAttachment[]) => {
    if (inputs.length === 0) return;
    const currentCount = composerAttachments.length;
    const available = MAX_COMPOSER_ATTACHMENTS - currentCount;
    if (available <= 0) {
      setError(t('chat.attachment.maxCount', { count: MAX_COMPOSER_ATTACHMENTS }));
      return;
    }

    let remainingTotal = MAX_TOTAL_ATTACHMENT_BYTES -
      composerAttachments.reduce((sum, item) => sum + item.size, 0);
    let validationError = '';
    const accepted: Array<{
      source: IncomingAttachment;
      name: string;
      mime: string;
      size: number;
    }> = [];
    for (const source of inputs) {
      const isFile = source instanceof File;
      const size = isFile ? source.size : source.size;
      const rawName = isFile ? source.name : source.name;
      const name = rawName.trim() || t('chat.attachment.pastedName');
      const mime = inferAttachmentMime(name, isFile ? source.type : source.mime);
      if (size <= 0) {
        validationError = t('chat.attachment.empty', { name });
        continue;
      }
      if (size > MAX_ATTACHMENT_BYTES) {
        validationError = t('chat.attachment.tooLarge', { name });
        continue;
      }
      if (size > remainingTotal) {
        validationError = t('chat.attachment.totalTooLarge', {
          count: Math.round(MAX_TOTAL_ATTACHMENT_BYTES / 1_000_000),
        });
        continue;
      }
      if (accepted.length >= available) {
        validationError = t('chat.attachment.maxCount', { count: MAX_COMPOSER_ATTACHMENTS });
        break;
      }
      remainingTotal -= size;
      accepted.push({ source, name, mime, size });
    }
    if (accepted.length === 0) {
      if (validationError) setError(validationError);
      return;
    }

    setError(validationError);
    const session = composerSessionRef.current;
    const stamp = Date.now();
    const pending: ComposerAttachment[] = accepted.map(({ source, name, mime, size }, index) => {
      const preview = !(source instanceof File) && isImageAttachment(mime) ? source.dataUrl : undefined;
      return {
        clientId: `att_${stamp}_${index}_${Math.random().toString(36).slice(2, 8)}`,
        id: '',
        name,
        mime,
        size,
        url: '',
        status: 'reading',
        progress: null,
        preview,
      };
    });
    setComposerAttachments((current) => [...current, ...pending].slice(0, MAX_COMPOSER_ATTACHMENTS));

    for (let index = 0; index < accepted.length; index += 1) {
      const item = accepted[index];
      const clientId = pending[index].clientId;
      const removed = () => removedAttachmentClientsRef.current.has(clientId) || composerSessionRef.current !== session;
      try {
        const rawDataUrl = !(item.source instanceof File) && item.source.dataUrl
          ? item.source.dataUrl
          : await readFileAsDataUrl(item.source as File);
        if (removed()) continue;
        const comma = rawDataUrl.indexOf(',');
        if (comma < 0) throw new Error(t('chat.attachment.readFailed', { name: item.name }));
        const headerMime = /^data:([^;,]+)/i.exec(rawDataUrl)?.[1];
        const mime = inferAttachmentMime(item.name, item.mime === 'application/octet-stream' ? headerMime : item.mime);
        const dataUrl = `data:${mime};base64,${rawDataUrl.slice(comma + 1)}`;
        const preview = isImageAttachment(mime) ? dataUrl : undefined;
        setComposerAttachments((current) =>
          current.map((entry) =>
            entry.clientId === clientId
              ? { ...entry, mime, status: 'uploading', progress: 0, preview }
              : entry,
          ),
        );
        const uploaded = await api.uploadAttachment(
          { name: item.name, mime, dataUrl },
          (progress) => {
            if (removed()) return;
            setComposerAttachments((current) =>
              current.map((entry) =>
                entry.clientId === clientId ? { ...entry, progress: progress.percent } : entry,
              ),
            );
          },
        );
        if (removed()) {
          void api.deleteAttachment(uploaded.id).catch(() => undefined);
          continue;
        }
        setComposerAttachments((current) =>
          current.map((entry) =>
            entry.clientId === clientId
              ? { ...uploaded, clientId, status: 'ready', progress: 100, preview }
              : entry,
          ),
        );
      } catch (reason: any) {
        setComposerAttachments((current) => current.filter((entry) => entry.clientId !== clientId));
        if (!removed()) {
          const error = reason?.message ?? t('chat.attachment.readFailed', { name: item.name });
          setError(t('chat.attachment.uploadFailed', { name: item.name, error }));
        }
      } finally {
        removedAttachmentClientsRef.current.delete(clientId);
      }
    }
  };

  const insertPastedText = (text: string, start: number, end: number) => {
    if (!text) return;
    const current = inputRef.current?.value ?? input;
    const safeStart = Math.max(0, Math.min(start, current.length));
    const safeEnd = Math.max(safeStart, Math.min(end, current.length));
    const next = `${current.slice(0, safeStart)}${text}${current.slice(safeEnd)}`;
    handleInput(next);
    window.setTimeout(() => {
      const textarea = inputRef.current;
      if (!textarea) return;
      const caret = safeStart + text.length;
      textarea.focus();
      textarea.setSelectionRange(caret, caret);
    }, 0);
  };

  const addFromDesktopClipboard = async (
    fallbackFiles: File[],
    fallbackText: string,
    selectionStart: number,
    selectionEnd: number,
  ) => {
    const readDesktop = window.desktopRuntime?.readClipboardAttachments;
    if (!readDesktop) {
      if (fallbackFiles.length > 0) await addComposerAttachments(fallbackFiles);
      else insertPastedText(fallbackText, selectionStart, selectionEnd);
      return;
    }
    try {
      const result = await readDesktop();
      if (result.files.length > 0) {
        await addComposerAttachments(result.files);
      } else if (fallbackFiles.length > 0) {
        await addComposerAttachments(fallbackFiles);
      } else {
        insertPastedText(fallbackText, selectionStart, selectionEnd);
      }
      if (result.skipped.length > 0) {
        setError(t('chat.attachment.clipboardSkipped', { count: result.skipped.length }));
      }
    } catch {
      if (fallbackFiles.length > 0) {
        await addComposerAttachments(fallbackFiles);
      } else if (fallbackText) {
        insertPastedText(fallbackText, selectionStart, selectionEnd);
      } else {
        setError(t('chat.attachment.clipboardFailed'));
      }
    }
  };

  const collectClipboardFiles = (data: DataTransfer): File[] => {
    const files: File[] = [];
    const seen = new Set<string>();
    const push = (file: File | null) => {
      if (!file) return;
      const key = `${file.name}:${file.size}:${file.lastModified}:${file.type}`;
      if (seen.has(key)) return;
      seen.add(key);
      files.push(file);
    };
    for (const file of Array.from(data.files ?? [])) push(file);
    for (const item of Array.from(data.items ?? [])) {
      if (item.kind === 'file') push(item.getAsFile());
    }
    return files;
  };

  const handleComposerPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = collectClipboardFiles(event.clipboardData);
    const text = event.clipboardData.getData('text/plain');
    const selectionStart = event.currentTarget.selectionStart ?? input.length;
    const selectionEnd = event.currentTarget.selectionEnd ?? selectionStart;

    // Electron 桌面端：系统“复制文件”在 paste 事件里有时只表现为文本。统一询问主进程剪贴板，
    // 有文件时添加附件；否则把纯文本插回当前光标位置，保持普通文本粘贴行为。
    if (window.desktopRuntime?.readClipboardAttachments) {
      event.preventDefault();
      void addFromDesktopClipboard(files, text, selectionStart, selectionEnd);
      return;
    }

    if (files.length > 0) {
      event.preventDefault();
      void addComposerAttachments(files);
    }
  };

  const handleComposerDrop = (event: DragEvent<HTMLFormElement>) => {
    const files = Array.from(event.dataTransfer.files ?? []);
    setDraggingFiles(false);
    if (files.length === 0) return;
    event.preventDefault();
    void addComposerAttachments(files);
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
      description: t(item.descriptionKey),
      argumentHint: t(item.argumentHintKey),
      scope: 'builtin' as const,
      template: '',
    }));
    const custom = commands
      .filter((item) => item.name.toLowerCase().startsWith(slashQuery))
      .map((item) => ({
        key: `custom:${item.scope}:${item.name}`,
        name: item.name,
        description: item.description || t('chat.slash.customFallback'),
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
        setError(reason?.message ?? t('chat.error.setWorkspace'));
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
      setError(reason?.message ?? t('chat.error.permissionMode'));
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
      setError(reason?.message ?? t('chat.error.approval'));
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
      setError(reason?.message ?? t('chat.error.answer'));
    }
  };

  const rollbackRun = async (runId: string): Promise<boolean> => {
    try {
      const result = await api.rollbackRun(runId);
      await reloadDetail();
      setNotice(t('chat.notice.rolledBack', { count: result.restored.length, files: joinList(result.restored, lang) }));
      return true;
    } catch (reason: any) {
      setError(reason?.message ?? t('chat.error.rollback'));
      return false;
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
      setNotice(next === 'off' ? t('chat.notice.memoryOff') : t('chat.notice.memoryOn'));
    } catch (reason: any) {
      setError(reason?.message ?? t('chat.error.memoryToggle'));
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
      setError(reason?.message ?? t('chat.error.privacy'));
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
      setError(reason?.message ?? t('chat.error.privacy'));
    }
  };

  const saveContextWindow = async (explicit?: number | null): Promise<boolean> => {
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
      setError(t('chat.error.contextInvalid'));
      return false;
    }
    if (!conversation) {
      setDraftContextWindow(next);
      setWindowInput(String(next ?? selectedModel?.contextWindow ?? ''));
      setNotice(
        next === null
          ? t('chat.notice.nextContextDefault')
          : t('chat.notice.nextContextSet', {
              tokens: formatTokenWithUnit(next, t, localeFor(lang)),
            }),
      );
      setContextOpen(false);
      return true;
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
          ? t('chat.notice.contextReset')
          : t('chat.notice.contextSet', {
              short: formatTokenUnit(next),
              raw: next.toLocaleString(localeFor(lang)),
            }),
      );
      setContextOpen(false);
      return true;
    } catch (reason: any) {
      setDetail((prev) =>
        prev ? { ...prev, conversation: { ...prev.conversation, contextWindowOverride: previous } } : prev,
      );
      setWindowInput(String(previous ?? selectedModel?.contextWindow ?? ''));
      setError(reason?.message ?? t('chat.error.contextSave'));
      return false;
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
      setError(reason?.message ?? t('chat.error.knowledgeMount'));
    }
  };

  const toggleConversationKb = (id: string) => {
    if (!conversation) return;
    const current = conversation.knowledgeBaseIds ?? [];
    const next = current.includes(id) ? current.filter((item) => item !== id) : [...current, id];
    void setKnowledgeMount(next);
  };

  const runCompaction = async (conversationId: string): Promise<boolean> => {
    if (!conversationId || compacting) return false;
    setCompacting(true);
    setCompactionFeedback({ status: 'working' });
    stickRef.current = true;
    setAtBottom(true);
    scrollToBottom();
    try {
      const result = await api.compactConversation(conversationId);
      await reloadDetail();
      if (result.summarized) {
        setCompactionFeedback({
          status: 'done',
          messageCount: result.messageCount,
          summary: result.summary,
        });
      } else if (result.messageCount > 0) {
        setCompactionFeedback({ status: 'failed', messageCount: result.messageCount });
      } else {
        setCompactionFeedback({ status: 'empty' });
      }
      return true;
    } catch (reason: any) {
      setCompactionFeedback(null);
      setError(reason?.message ?? t('chat.error.compactFailed'));
      return false;
    } finally {
      setCompacting(false);
    }
  };

  const compactContext = async () => {
    if (!conversation || compacting) return;
    setContextOpen(false);
    await runCompaction(conversation.id);
  };

  const pickStarter = (prompt: string) => {
    handleInput(prompt);
    inputRef.current?.focus();
  };

  const changeReasoningEffort = async (next: ReasoningEffort) => {
    if (!conversation) {
      setDraftReasoningEffort(next);
      setNotice(t('chat.notice.reasoningNext', { value: reasoningLabel(next, t) }));
      return;
    }
    const previous = conversation.reasoningEffort;
    setDetail((prev) =>
      prev ? { ...prev, conversation: { ...prev.conversation, reasoningEffort: next } } : prev,
    );
    try {
      await api.updateConversation(conversation.id, { reasoningEffort: next });
      setNotice(t('chat.notice.reasoningSet', { value: reasoningLabel(next, t) }));
    } catch (reason: any) {
      setDetail((prev) =>
        prev ? { ...prev, conversation: { ...prev.conversation, reasoningEffort: previous } } : prev,
      );
      setError(reason?.message ?? t('chat.error.reasoningToggle'));
    }
  };

  const changeModel = async (modelId: string) => {
    if (!modelId) return;
    const target = models.find((item) => item.id === modelId);
    if (!conversation) {
      setDraftModelId(modelId);
      if (target) {
        setNotice(t('chat.notice.modelNext', { location: modelLocationLabel(target, t), name: target.name }));
      }
      return;
    }
    const previous = conversation.modelId;
    setDetail((prev) =>
      prev ? { ...prev, conversation: { ...prev.conversation, modelId } } : prev,
    );
    try {
      await api.updateConversation(conversation.id, { modelId });
      void refreshConversations();
      if (target) {
        setNotice(t('chat.notice.modelSwitched', { location: modelLocationLabel(target, t), name: target.name }));
      }
    } catch (reason: any) {
      setDetail((prev) =>
        prev ? { ...prev, conversation: { ...prev.conversation, modelId: previous ?? null } } : prev,
      );
      setError(reason?.message ?? t('chat.error.modelSwitch'));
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
      setError(reason?.message ?? t('chat.error.rename'));
    }
  };

  const runStream = async (
    conversationId: string,
    text: string,
    invoke: (onEvent: (event: StreamEvent) => void, signal: AbortSignal) => Promise<void>,
    attachments: DisplayAttachment[] = [],
  ): Promise<void> => {
    setError('');
    setRunning(true);
    setStopping(false);
    stickRef.current = true;
    setAtBottom(true);
    setCompactionFeedback(null);
    setLive({
      input: text,
      attachments,
      reasoning: '',
      reasoningActive: false,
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
        const message = reason?.message ?? t('chat.error.send');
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

  const submitText = async (
    text: string,
    options: { planMode?: boolean; attachments?: ComposerAttachment[]; clearComposer?: boolean } = {},
  ) => {
    if (running || !text.trim()) return;
    const content = text.trim();

    let conversationId = activeId;
    if (!conversationId) {
      if (!defaultAgent) {
        setError(t('chat.error.noAssistant'));
        return;
      }
      const initialModelId = draftModelId || preferredModelId;
      try {
        let created = await api.createConversation(defaultAgent.id, {
          ...(initialModelId ? { modelId: initialModelId } : {}),
          ...(currentWorkspace ? { workspaceId: currentWorkspace.id } : {}),
          ...(draftContextWindow !== null ? { contextWindowOverride: draftContextWindow } : {}),
          ...(reasoningEffort !== 'auto' ? { reasoningEffort } : {}),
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
        skipDetailFetchRef.current = conversationId;
        navigate(`/chat/${conversationId}`);
      } catch (reason: any) {
        setError(reason?.message ?? t('chat.error.createConversation'));
        return;
      }
    }

    const conversationIdForRun = conversationId;
    const usePlanMode = Boolean(options.planMode);
    const attachments = options.attachments ?? [];
    const serializedAttachments: StoredAttachment[] = attachments.map(({ id, name, mime, size, url }) => ({
      id,
      name,
      mime,
      size,
      url,
    }));
    setPlanMode(false);
    if (options.clearComposer) {
      setComposerReferences([]);
      composerSessionRef.current += 1;
      removedAttachmentClientsRef.current.clear();
      setComposerAttachments([]);
      handleInput('', []);
    } else {
      handleInput('');
    }
    await runStream(conversationIdForRun, content, (onEvent, signal) =>
      streamMessage(conversationIdForRun, content, onEvent, signal, {
        planMode: usePlanMode,
        attachments: serializedAttachments,
      }),
      attachments,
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
        setNotice(t('chat.notice.compactNoConversation'));
        return true;
      }
      await runCompaction(activeId);
      return true;
    }
    if (name === 'plan') {
      if (args) {
        await submitText(args, { planMode: true });
      } else {
        const next = !planMode;
        setPlanMode(next);
        setNotice(next ? t('chat.notice.planOn') : t('chat.notice.planOff'));
        handleInput('');
      }
      return true;
    }
    if (name === 'model') {
      handleInput('');
      if (!args) {
        setNotice(
          t('chat.notice.availableModels', {
            models: models.length ? joinList(models.map((item) => item.name), lang) : t('chat.notice.noModels'),
          }),
        );
        return true;
      }
      const keyword = args.toLowerCase();
      const match =
        models.find((item) => item.id.toLowerCase() === keyword) ??
        models.find((item) => item.name.toLowerCase() === keyword) ??
        models.find((item) => item.name.toLowerCase().includes(keyword));
      if (!match) {
        setError(
          t('chat.notice.modelNotFound', {
            args,
            models: joinList(models.map((item) => item.name), lang),
          }),
        );
        return true;
      }
      await changeModel(match.id);
      setNotice(t('chat.notice.modelSwitchedSlash', { name: match.name }));
      return true;
    }
    if (name === 'agent') {
      handleInput('');
      if (!args) {
        setNotice(
          t('chat.notice.availableAgents', {
            agents: joinList(agents.map((item) => item.name), lang),
          }),
        );
        return true;
      }
      const keyword = args.toLowerCase();
      const match =
        agents.find((item) => item.id.toLowerCase() === keyword) ??
        agents.find((item) => item.name.toLowerCase() === keyword) ??
        agents.find((item) => item.name.toLowerCase().includes(keyword));
      if (!match) {
        setError(
          t('chat.notice.agentNotFound', {
            args,
            agents: joinList(agents.map((item) => item.name), lang),
          }),
        );
        return true;
      }
      if (!conversation) {
        setPref('defaultAgentId', match.id);
        setNotice(t('chat.notice.agentNext', { name: match.name }));
        return true;
      }
      try {
        await api.updateConversation(conversation.id, { agentId: match.id });
        await reloadDetail();
        void refreshConversations();
        setNotice(t('chat.notice.agentSwitched', { name: match.name }));
      } catch (reason: any) {
        setError(reason?.message ?? t('chat.error.assistantSwitch'));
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
        setNotice(t('chat.notice.cleared'));
      } catch (reason: any) {
        setError(reason?.message ?? t('chat.error.clearConversation'));
      }
      return true;
    }
    const custom = commands.find((item) => item.name.toLowerCase() === name);
    if (custom) {
      const expanded = expandCommandTemplate(custom.template, args).trim();
      handleInput('');
      if (!expanded) {
        setError(t('chat.notice.emptyCommand', { name: custom.name }));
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
      setNotice(t('chat.notice.planOff'));
      handleInput('');
      return;
    }
    handleInput(`/${candidate.name} `);
    window.setTimeout(() => inputRef.current?.focus(), 0);
  };

  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    if (running || hasPendingAttachments) return;
    const hasAttachments = composerReferences.length > 0 || composerAttachments.length > 0;
    const content = composeInputWithReferences(input, composerReferences).trim();
    const text = content || (composerAttachments.length > 0 ? t('chat.imageOnlyPrompt') : '');
    if (!text) return;
    const parsed = !hasAttachments ? parseSlashInput(input) : null;
    if (parsed) {
      await runSlashCommand(parsed.name, parsed.args);
      return;
    }
    await submitText(text, { planMode, attachments: composerAttachments, clearComposer: true });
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
        { planMode: usePlanMode, attachments: target.attachments },
      ),
      target.attachments,
    );
  };

  const executePlan = () => {
    void submitText(t('chat.executePlanPrompt'));
  };

  const exportConversation = async (format: 'markdown' | 'json') => {
    if (!conversation || (exportState && !exportState.done)) return;
    setExportState({ format, progress: 0, done: false });
    try {
      const text = await api.exportConversation(conversation.id, format, (progress: DownloadProgress) => {
        setExportState((current) =>
          current ? { ...current, progress: progress.percent } : current,
        );
      });
      downloadText(
        `${conversation.title || 'conversation'}.${format === 'json' ? 'json' : 'md'}`,
        text,
        format === 'json' ? 'application/json;charset=utf-8' : 'text/markdown;charset=utf-8',
      );
      setExportState({ format, progress: 100, done: true });
      window.setTimeout(() => setExportState(null), 900);
    } catch (reason: any) {
      setExportState(null);
      setError(reason?.message ?? t('chat.error.export'));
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
        if (candidate) insertMention(candidate);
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

  const showWelcome = ready && models.length > 0 && visibleTurns.length === 0 && !live && (!activeId || Boolean(detail));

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
            <button className="chat-title" onClick={startEditTitle} title={t('chat.header.renameHint')}>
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
            title={currentWorkspace?.path ?? t('chat.header.chooseWorkspace')}
          >
            <Icon name="folder" size={14} />
            <span>{currentWorkspace ? currentWorkspace.name : t('chat.header.chooseWorkspace')}</span>
          </button>
          {currentWorkspace && (
            <button className="link-btn" onClick={() => setFilePanelOpen(true)} title={t('chat.header.filePanel')}>
              {t('chat.header.files')}
            </button>
          )}
          {conversation && (
            <>
              <button
                className="link-btn"
                onClick={() => void exportConversation('markdown')}
                title={t('chat.header.exportMdTitle')}
                disabled={Boolean(exportState && !exportState.done)}
              >
                {t('chat.header.exportMd')}
              </button>
              <button
                className="link-btn"
                onClick={() => void exportConversation('json')}
                title={t('chat.header.exportJsonTitle')}
                disabled={Boolean(exportState && !exportState.done)}
              >
                {t('chat.header.exportJson')}
              </button>
            </>
          )}
        </div>
      </header>

      {exportState && (
        <div className="chat-export-progress">
          <ProgressBar
            compact
            value={exportState.progress}
            indeterminate={!exportState.done && exportState.progress === null}
            tone={exportState.done ? 'success' : 'accent'}
            label={
              exportState.done
                ? t('chat.header.exportDone', {
                    format: exportState.format === 'markdown' ? 'MD' : 'JSON',
                  })
                : t('chat.header.exporting', {
                    format: exportState.format === 'markdown' ? 'MD' : 'JSON',
                  })
            }
            detail={exportState.progress !== null ? `${exportState.progress}%` : undefined}
          />
        </div>
      )}

      {error && (
        <div className="error-banner">
          <span>{error}</span>
          <button onClick={() => setError('')} title={t('common.close')}>
            <Icon name="close" size={14} />
          </button>
        </div>
      )}
      {notice && (
        <div className="test-result ok chat-notice">
          <span>{notice}</span>
          <button onClick={() => setNotice('')} title={t('common.close')}>
            <Icon name="close" size={13} />
          </button>
        </div>
      )}

      <div className="chat-scroll" ref={scrollRef} onScroll={onScroll}>
        <div className="chat-column" ref={chatColumnRef}>
          {!ready ? (
            <div className="chat-loading">{t('chat.loading')}</div>
          ) : models.length === 0 ? (
            <div className="chat-welcome">
              <BrandMark size={48} className="welcome-mark" />
              <h1 className="welcome-title">{t('chat.noModelTitle')}</h1>
              <p className="welcome-sub">{t('chat.noModelSub')}</p>
              <Link className="btn btn-primary" to="/settings?tab=models">
                {t('chat.goSettings')}
              </Link>
            </div>
          ) : activeId && !detail ? (
            <div className="chat-loading">{t('chat.loadingConversation')}</div>
          ) : showWelcome ? (
            <div className="chat-welcome">
              <BrandMark size={48} className="welcome-mark" />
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
                    {t(category.labelKey)}
                  </button>
                ))}
              </div>
              <div className="template-grid">
                {TASK_TEMPLATES.filter((item) => templateCategory === 'all' || item.category === templateCategory).map(
                  (item) => (
                    <button
                      key={item.id}
                      className="template-card"
                      onClick={() => pickStarter(t(item.promptKey))}
                      title={t(item.descriptionKey)}
                    >
                      <span className="template-card-main">
                        <span className="template-card-title">{t(item.titleKey)}</span>
                        <span className="template-card-desc">{t(item.descriptionKey)}</span>
                      </span>
                      <Icon name="chevron" size={14} />
                    </button>
                  ),
                )}
              </div>
            </div>
          ) : (
            <>
              {visibleTurns.map((turn, index) => {
                const isLast = index === visibleTurns.length - 1;
                const canEdit = isLast && !running;
                return (
                  <TurnView
                    key={turn.key}
                    turn={turn}
                    referenceLabels={referenceLabels}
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
                  referenceLabels={referenceLabels}
                  hasWorkspace={Boolean(currentWorkspace)}
                  onDecide={(approvalId, decision) => void decideApproval(approvalId, decision)}
                  onAnswer={(questionId, answer) => void answerQuestion(questionId, answer)}
                />
              )}
              {compactionFeedback && <CompactionNotice view={compactionFeedback} />}
            </>
          )}
        </div>
      </div>

      <div className="composer-wrap">
        {!atBottom && activeId && detail && !showWelcome && (
          <button
            type="button"
            className="chat-jump-bottom"
            onClick={() => {
              stickRef.current = true;
              scrollToBottom();
              setAtBottom(true);
            }}
          >
            <Icon name="arrowDown" size={14} />
            <span>{t('chat.jumpToBottom')}</span>
          </button>
        )}
        {slashCandidates.length > 0 && (
          <div className="mention-popover slash-popover" role="listbox" aria-label={t('chat.slash.aria')}>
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
                    : candidate.scope === 'project'
                      ? t('chat.slash.projectCommand', { description: candidate.description })
                      : t('chat.slash.userCommand', { description: candidate.description })}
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
            aria-label={t('chat.mention.aria')}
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
              <strong>{t('chat.mention.panelTitle')}</strong>
              <span>{t('chat.mention.panelHint')}</span>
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
                    insertMention(candidate);
                  }}
                >
                  <span className="mention-label">{candidate.label}</span>
                  <span className={`mention-hint mention-kind-${candidate.kind}`}>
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
            aria-label={t('chat.contextPopover.aria')}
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
                <strong>{t('chat.contextPopover.title')}</strong>
                <span>{t('chat.contextPopover.subtitle')}</span>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setContextOpen(false)}
                title={t('common.close')}
                aria-label={t('chat.contextPopover.closeAria')}
              >
                <Icon name="close" size={12} />
              </button>
            </div>

            <div className="context-window-summary">
              <div>
                <span>{t('chat.contextPopover.currentWindow')}</span>
                <strong>{contextWindowTokens > 0 ? formatTokenWithUnit(contextWindowTokens, t, locale) : t('chat.contextPopover.noModel')}</strong>
              </div>
              <span className={`context-window-status ${contextWindowOverride !== null ? 'overridden' : ''}`}>
                {contextWindowOverride !== null
                  ? t('chat.contextPopover.customized')
                  : t('chat.contextPopover.followModel', {
                      value: selectedModel ? ` · ${formatTokenUnit(selectedModel.contextWindow)}` : '',
                    })}
              </span>
            </div>

            <div className="context-preset-grid" role="group" aria-label={t('chat.contextPopover.quickSelect')}>
              {CONTEXT_PRESETS.map((preset) => {
                const active =
                  (preset.value === null && contextWindowOverride === null) ||
                  (preset.value !== null && contextWindowOverride === preset.value);
                const label = preset.labelKey ? t(preset.labelKey) : preset.label ?? '';
                return (
                  <button
                    key={preset.value ?? 'model-default'}
                    type="button"
                    className={`context-preset ${active ? 'active' : ''} ${
                      preset.value === 1_000_000 ? 'featured' : ''
                    }`}
                    onClick={() => void saveContextWindow(preset.value)}
                    aria-pressed={active}
                  >
                    <strong>{label}</strong>
                    {preset.hintKey && <span>{t(preset.hintKey)}</span>}
                  </button>
                );
              })}
            </div>

            {contextWindowOverride !== null &&
              selectedModel &&
              contextWindowOverride > selectedModel.contextWindow && (
                <div className="context-window-warning">
                  {t('chat.contextPopover.highWarning', {
                    window: formatTokenUnit(selectedModel.contextWindow),
                  })}
                </div>
              )}

            <div className="context-window-row">
              <span>{t('chat.contextPopover.customLabel')}</span>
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
                  aria-label={t('chat.contextPopover.overrideAria')}
                />
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => void saveContextWindow()}>
                  {t('chat.contextPopover.apply')}
                </button>
                {contextWindowOverride !== null && (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => void saveContextWindow(null)}>
                    {t('chat.contextPopover.reset')}
                  </button>
                )}
              </div>
            </div>

            {latestPlan ? (
              latestPlan.windowTokens === contextWindowTokens ? (
                <>
                  <div className="context-popover-total">
                    {t('chat.contextPopover.lastRun', {
                      used: formatTokens(latestPlan.totalTokens),
                      budget: formatTokens(latestPlan.inputBudget),
                    })}
                    {' · '}
                    {formatContextPercentage(latestPlan.percentage, latestPlan.totalTokens > 0)}
                  </div>
                  <div className="context-breakdown">
                    <div>
                      <span>{t('chat.contextPopover.systemPrompt')}</span>
                      <strong>{formatTokens(latestPlan.systemTokens)}</strong>
                    </div>
                    <div>
                      <span>{t('chat.contextPopover.memory')}</span>
                      <strong>{formatTokens(latestPlan.memoryTokens)}</strong>
                    </div>
                    <div>
                      <span>{t('chat.contextPopover.knowledge')}</span>
                      <strong>{formatTokens(latestPlan.knowledgeTokens)}</strong>
                    </div>
                    <div>
                      <span>{t('chat.contextPopover.tools')}</span>
                      <strong>{formatTokens(latestPlan.toolTokens)}</strong>
                    </div>
                    <div>
                      <span>{t('chat.contextPopover.history')}</span>
                      <strong>{formatTokens(latestPlan.historyTokens)}</strong>
                    </div>
                  </div>
                </>
              ) : (
                <div className="context-stale-note">
                  {t('chat.contextPopover.stale', {
                    old: formatTokenUnit(latestPlan.windowTokens),
                    next: formatTokenUnit(contextWindowTokens),
                  })}
                </div>
              )
            ) : (
              <div className="empty-state compact">{t('chat.contextPopover.emptyUsage')}</div>
            )}

            {conversation?.summary && (
              <div className="context-summary">
                <span>{t('chat.contextPopover.currentSummary')}</span>
                <p>{conversation.summary}</p>
              </div>
            )}

            {conversation && (
              <>
                <div className="context-option-row">
                  <span>
                    {t('chat.contextPopover.autoMemory')}
                    <small>{t('chat.contextPopover.autoMemoryHint')}</small>
                  </span>
                  <button
                    type="button"
                    className={`btn btn-sm ${conversation.memoryMode === 'off' ? 'btn-ghost' : 'btn-primary'}`}
                    onClick={() => void toggleMemoryMode()}
                  >
                    {conversation.memoryMode === 'off' ? t('common.disabled') : t('common.enabled')}
                  </button>
                </div>
                <div className="context-option-row">
                  <span>
                    {t('chat.contextPopover.cloudMemory')}
                    <small>{t('chat.contextPopover.cloudMemoryHint')}</small>
                  </span>
                  <button
                    type="button"
                    className={`btn btn-sm ${conversation.allowMemoryToCloud ? 'btn-primary' : 'btn-ghost'}`}
                    onClick={() => void toggleAllowMemory()}
                  >
                    {conversation.allowMemoryToCloud ? t('chat.contextPopover.allow') : t('chat.contextPopover.deny')}
                  </button>
                </div>
                <div className="context-option-row">
                  <span>
                    {t('chat.contextPopover.cloudKnowledge')}
                    <small>{t('chat.contextPopover.cloudKnowledgeHint')}</small>
                  </span>
                  <button
                    type="button"
                    className={`btn btn-sm ${conversation.allowKnowledgeToCloud ? 'btn-primary' : 'btn-ghost'}`}
                    onClick={() => void toggleAllowKnowledge()}
                  >
                    {conversation.allowKnowledgeToCloud ? t('chat.contextPopover.allow') : t('chat.contextPopover.deny')}
                  </button>
                </div>
                <details className="context-kb">
                  <summary>
                    {t('chat.contextPopover.kbMount')}
                    {conversation.knowledgeBaseIds === null
                      ? t('chat.contextPopover.followAssistant')
                      : conversation.knowledgeBaseIds.length === 0
                        ? t('chat.contextPopover.noMount')
                        : t('chat.contextPopover.mountCount', { count: conversation.knowledgeBaseIds.length })}
                  </summary>
                  <div className="context-kb-list">
                    <button type="button" className="link-btn" onClick={() => void setKnowledgeMount(null)}>
                      {t('chat.contextPopover.restoreFollow')}
                    </button>
                    {knowledgeBases.length === 0 && <span className="field-hint">{t('chat.contextPopover.noKnowledge')}</span>}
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
                    {compacting ? t('chat.contextPopover.compacting') : t('chat.contextPopover.compact')}
                  </button>
                </div>
              </>
            )}
          </div>
        )}
        <form
          className={`composer${composerReferences.length > 0 || composerAttachments.length > 0 ? ' has-attachments' : ''}${draggingFiles ? ' dragging' : ''}`}
          ref={composerRef}
          onSubmit={send}
          onDragOver={(event) => {
            if (!event.dataTransfer.types.includes('Files')) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = 'copy';
            setDraggingFiles(true);
          }}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDraggingFiles(false);
          }}
          onDrop={handleComposerDrop}
        >
          <input
            ref={attachmentInputRef}
            className="composer-file-input"
            type="file"
            multiple
            tabIndex={-1}
            aria-hidden="true"
            onChange={(event) => {
              const files = Array.from(event.currentTarget.files ?? []);
              event.currentTarget.value = '';
              if (files.length > 0) void addComposerAttachments(files);
            }}
          />
          {(composerReferences.length > 0 || composerAttachments.length > 0) && (
            <div className="composer-attachments">
              {composerReferences.map((reference) => {
                const label = referenceLabels.get(reference.token) ?? reference.label;
                return (
                  <div
                    className={`composer-ref ref-kind-${reference.kind}`}
                    key={reference.key}
                    title={reference.token}
                  >
                    <span className="composer-ref-icon">
                      <Icon name={REFERENCE_KIND_ICON[reference.kind]} size={13} />
                    </span>
                    <span className="composer-ref-copy">
                      <span className="composer-ref-kind">{t(REFERENCE_KIND_LABEL[reference.kind])}</span>
                      <span className="composer-ref-label">{label}</span>
                    </span>
                    <button
                      type="button"
                      className="composer-chip-remove"
                      onClick={() => removeComposerReference(reference.key)}
                      title={t('chat.mention.removeReference', { label })}
                      aria-label={t('chat.mention.removeReference', { label })}
                    >
                      <Icon name="close" size={10} />
                    </button>
                  </div>
                );
              })}
              {composerAttachments.map((attachment) => {
                const image = isImageAttachment(attachment.mime);
                const ready = attachment.status === 'ready';
                const meta = ready
                  ? `${attachmentBadge(attachment.mime, attachment.name)} · ${formatFileSize(attachment.size)}`
                  : attachment.status === 'uploading' && attachment.progress !== null && attachment.progress !== undefined
                    ? `${t('chat.attachment.pending')} ${Math.round(attachment.progress)}%`
                    : t('chat.attachment.pending');
                return (
                  <div
                    className={`composer-image-card${ready ? '' : ' is-pending'}`}
                    key={attachment.clientId}
                    title={attachment.name}
                  >
                    {image && attachment.preview ? (
                      <img className="composer-image-thumb" src={attachment.preview} alt={attachment.name} />
                    ) : (
                      <span className="composer-file-icon">
                        <Icon name={image ? 'image' : 'file'} size={17} />
                      </span>
                    )}
                    <span className="composer-image-copy">
                      <span className="composer-image-name">{attachment.name}</span>
                      <span className="composer-image-meta">{meta}</span>
                    </span>
                    <button
                      type="button"
                      className="composer-chip-remove"
                      onClick={() => removeComposerAttachment(attachment.clientId)}
                      title={t('chat.attachment.remove', { name: attachment.name })}
                      aria-label={t('chat.attachment.remove', { name: attachment.name })}
                    >
                      <Icon name="close" size={10} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
          {hasVisionImages && !visionSupported && (
            <div className="composer-attachment-warning">{t('chat.attachment.visionWarning')}</div>
          )}
          <textarea
            id="composer-input"
            ref={inputRef}
            value={input}
            rows={1}
            onChange={(event) => handleInput(event.target.value)}
            onKeyDown={handleKeyDown}
            onPaste={handleComposerPaste}
            placeholder={running ? t('chat.placeholderRunning') : t('chat.placeholder')}
            aria-label={t('chat.inputLabel')}
          />
          <div className="composer-bar">
            <div className="composer-tools">
              <button
                type="button"
                className="composer-attach-btn"
                onClick={openAttachmentPicker}
                disabled={running || composerAttachments.length >= MAX_COMPOSER_ATTACHMENTS}
                title={t('chat.composer.attach')}
                aria-label={t('chat.composer.attach')}
              >
                <Icon name="paperclip" size={15} />
              </button>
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
                    ? reasoningOptions.map((option) => ({
                        value: option.value,
                        label: t(option.labelKey),
                        hint: t(option.hintKey),
                      }))
                    : [{
                        value: 'auto',
                        label: t('chat.composer.reasoningUnsupported'),
                        hint: t('chat.composer.reasoningUnsupportedHint'),
                      }]
                }
                onChange={(value) => void changeReasoningEffort(value as ReasoningEffort)}
                ariaLabel={t('chat.composer.reasoningAria')}
                title={
                  reasoningSupported
                    ? t('chat.composer.reasoningTitle', { value: reasoningLabel(reasoningEffort, t) })
                    : t('chat.composer.reasoningOffTitle')
                }
                disabled={running || !reasoningSupported}
                leading={<Icon name="brain" size={13} />}
              />
              <Select
                value={permissionMode}
                options={[
                  { value: 'readonly', label: t('chat.composer.permission.readonly') },
                  { value: 'ask', label: t('chat.composer.permission.ask') },
                  { value: 'auto', label: t('chat.composer.permission.auto') },
                ]}
                onChange={(value) => void changePermissionMode(value as 'readonly' | 'ask' | 'auto')}
                ariaLabel={t('chat.composer.permissionAria')}
                title={t('chat.composer.permissionTitle')}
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
                <button
                  className="send-btn"
                  type="submit"
                  disabled={
                    running ||
                    hasPendingAttachments ||
                    (!input.trim() && composerReferences.length === 0 && composerAttachments.length === 0)
                  }
                  title={t('chat.send')}
                >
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
              setNotice(t('chat.notice.worktreeCreated', { name: created.name }));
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
