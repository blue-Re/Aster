import type { ContextPlan } from '@agent-harness/contracts';
import type { ProviderMessage, ProviderTool, ToolCallPayload } from '../../providers/types.js';
import { estimateMessageTokens, estimateTokens } from '../../runtime/tokenizer.js';

export const SAFETY_MARGIN_TOKENS = 256;
export const MIN_HISTORY_BUDGET = 600;
export const SUMMARY_NOTE_PREFIX = '[历史对话摘要]';

export type HistoryMessage = {
  seq: number;
  role: 'user' | 'assistant' | 'tool';
  content: string;
  toolCalls?: ToolCallPayload[] | null;
  toolCallId?: string | null;
  name?: string | null;
};

export type AssembleInput = {
  systemPrompt: string;
  memoryBlock: string;
  knowledgeBlock: string;
  summary: string | null;
  summaryUntilSeq: number;
  /** 全部历史消息（按 seq 升序，不含 system 角色） */
  history: HistoryMessage[];
  tools: ProviderTool[];
  windowTokens: number;
  maxOutputTokens: number;
  now?: Date;
};

export type AssembleResult = {
  systemPrompt: string;
  messages: ProviderMessage[];
  plan: ContextPlan;
  /** 是否需要在本次运行开始前对早期消息做压缩摘要 */
  needsCompaction: boolean;
  /** 应被压缩进摘要的最后一条消息 seq（含） */
  compactUpToSeq: number;
  historyBudget: number;
};

export function computeBudgets(windowTokens: number, maxOutputTokens: number): {
  outputReserve: number;
  inputBudget: number;
} {
  const outputReserve = Math.min(maxOutputTokens, Math.max(512, Math.floor(windowTokens * 0.35)));
  const inputBudget = Math.max(1024, windowTokens - outputReserve - SAFETY_MARGIN_TOKENS);
  return { outputReserve, inputBudget };
}

function buildSystemPrompt(input: AssembleInput): string {
  const sections: string[] = [input.systemPrompt.trim()];
  if (input.memoryBlock.trim()) {
    sections.push(
      `<memory_context>\n以下是关于用户的长期记忆，仅在相关时自然使用，不要复述标签或生硬引用：\n${input.memoryBlock.trim()}\n</memory_context>`,
    );
  }
  if (input.knowledgeBlock.trim()) {
    sections.push(
      `<knowledge_context>\n以下是从知识库召回的内容，仅在相关时引用；引用时请在句末标注对应编号（例如 [1]）：\n${input.knowledgeBlock.trim()}\n</knowledge_context>`,
    );
  }
  const now = input.now ?? new Date();
  sections.push(
    `<runtime>\n当前时间：${now.toLocaleString('zh-CN', { hour12: false })}（${Intl.DateTimeFormat().resolvedOptions().timeZone}）\n</runtime>`,
  );
  return sections.join('\n\n');
}

function toProviderMessage(message: HistoryMessage): ProviderMessage {
  if (message.role === 'assistant') {
    return {
      role: 'assistant',
      content: message.content || null,
      ...(message.toolCalls && message.toolCalls.length > 0 ? { tool_calls: message.toolCalls } : {}),
    };
  }
  if (message.role === 'tool') {
    return {
      role: 'tool',
      content: message.content,
      tool_call_id: message.toolCallId ?? undefined,
      ...(message.name ? { name: message.name } : {}),
    };
  }
  return { role: 'user', content: message.content };
}

/**
 * 上下文装配器：
 * 1. 为系统提示词（含记忆/知识块）、工具定义、历史消息分配 token 预算；
 * 2. 从最新消息向前保留历史，超出预算的旧消息标记为待压缩；
 * 3. 把会话的滚动摘要（若有）注入为独立 system 消息。
 */
export function assembleContext(input: AssembleInput): AssembleResult {
  const { outputReserve, inputBudget } = computeBudgets(input.windowTokens, input.maxOutputTokens);
  const systemPrompt = buildSystemPrompt(input);
  const systemTokens = estimateTokens(systemPrompt);
  const memoryTokens = estimateTokens(input.memoryBlock);
  const knowledgeTokens = estimateTokens(input.knowledgeBlock);
  const toolTokens = input.tools.length > 0 ? estimateTokens(JSON.stringify(input.tools)) : 0;

  const historyBudget = Math.max(MIN_HISTORY_BUDGET, inputBudget - systemTokens - toolTokens);

  const afterSummary = input.history.filter((message) => message.seq > input.summaryUntilSeq);

  // 从最新消息向前累积，直到超出预算（最新一条永远保留）
  const kept: HistoryMessage[] = [];
  let keptTokens = 0;
  for (let i = afterSummary.length - 1; i >= 0; i -= 1) {
    const message = afterSummary[i];
    const tokens = estimateMessageTokens({
      content: message.content,
      tool_calls: message.toolCalls ?? undefined,
    });
    if (kept.length > 0 && keptTokens + tokens > historyBudget) break;
    kept.unshift(message);
    keptTokens += tokens;
  }

  const droppedCount = afterSummary.length - kept.length;
  const needsCompaction = droppedCount > 0;
  const compactUpToSeq = needsCompaction ? afterSummary[droppedCount - 1].seq : input.summaryUntilSeq;

  const messages: ProviderMessage[] = [{ role: 'system', content: systemPrompt }];

  let summaryTokens = 0;
  if (input.summary && input.summary.trim()) {
    const summaryContent = `${SUMMARY_NOTE_PREFIX}\n${input.summary.trim()}`;
    summaryTokens = estimateTokens(summaryContent) + 4;
    messages.push({ role: 'system', content: summaryContent });
  } else if (input.summaryUntilSeq > 0 || needsCompaction) {
    // seq 从 1 开始连续编号，summaryUntilSeq 即被省略的消息条数
    const omitted = droppedCount > 0 ? droppedCount : input.summaryUntilSeq;
    const note = `[更早的 ${omitted} 条消息已因上下文限制未包含在本次请求中]`;
    summaryTokens = estimateTokens(note) + 4;
    messages.push({ role: 'system', content: note });
  }

  for (const message of kept) {
    messages.push(toProviderMessage(message));
  }

  const historyTokens = keptTokens + summaryTokens;
  const totalTokens = systemTokens + toolTokens + historyTokens;
  const plan: ContextPlan = {
    windowTokens: input.windowTokens,
    inputBudget,
    outputReserve,
    systemTokens,
    memoryTokens,
    knowledgeTokens,
    toolTokens,
    historyTokens,
    totalTokens,
    percentage: Math.min(100, Math.round((totalTokens / inputBudget) * 100)),
    memoryHits: 0,
    knowledgeHits: 0,
    messageCount: kept.length,
    compacted: Boolean(input.summary && input.summary.trim()) || needsCompaction,
    measured: false,
  };

  return { systemPrompt, messages, plan, needsCompaction, compactUpToSeq, historyBudget };
}

const STUB_TOOL_RESULT = '[较早的工具结果已省略]';

/**
 * 工具循环中途的预算保护：
 * 1. 先把较早的工具结果替换为占位符（保持 tool_call 配对完整）；
 * 2. 仍然超预算时，整组丢弃最早的对话段（assistant + 其工具结果），永不拆散配对。
 * 返回新的消息数组，不修改入参。
 */
export function fitMessagesToBudget(
  messages: ProviderMessage[],
  budgetTokens: number,
): { messages: ProviderMessage[]; stubbed: boolean; droppedGroups: number } {
  let total = messages.reduce((sum, message) => sum + estimateMessageTokens(message), 0);
  if (total <= budgetTokens || messages.length <= 2) {
    return { messages, stubbed: false, droppedGroups: 0 };
  }

  const out: Array<ProviderMessage | undefined> = messages.map((message) => ({ ...message }));
  let stubbed = false;

  // 分组：从索引 1 开始，user / assistant 开启新组，tool 消息归属前一组
  const groupStarts: number[] = [];
  for (let i = 1; i < out.length; i += 1) {
    const role = out[i]!.role;
    if (role === 'user' || role === 'assistant') groupStarts.push(i);
  }

  // 阶段一：打桩最早的 tool 结果
  for (let g = 0; g < groupStarts.length && total > budgetTokens; g += 1) {
    const start = groupStarts[g];
    const end = g + 1 < groupStarts.length ? groupStarts[g + 1] : out.length;
    for (let i = start; i < end && total > budgetTokens; i += 1) {
      const message = out[i]!;
      if (message.role === 'tool' && message.content !== STUB_TOOL_RESULT) {
        total -= estimateMessageTokens(message);
        message.content = STUB_TOOL_RESULT;
        total += estimateMessageTokens(message);
        stubbed = true;
      }
    }
  }

  // 阶段二：整组丢弃最早的对话段（保留最后一组，即当前正在进行的回合）
  let droppedGroups = 0;
  for (let g = 0; g < groupStarts.length - 1 && total > budgetTokens; g += 1) {
    const start = groupStarts[g];
    const end = g + 1 < groupStarts.length ? groupStarts[g + 1] : out.length;
    for (let i = start; i < end; i += 1) {
      const message = out[i];
      if (message) {
        total -= estimateMessageTokens(message);
        out[i] = undefined;
      }
    }
    droppedGroups += 1;
  }

  let result = out.filter((message): message is ProviderMessage => message !== undefined);
  if (droppedGroups > 0) {
    const note: ProviderMessage = {
      role: 'system',
      content: `[为满足上下文限制，本次请求已省略较早的 ${droppedGroups} 段历史消息]`,
    };
    result = [result[0], note, ...result.slice(1)];
  }
  return { messages: result, stubbed, droppedGroups };
}
