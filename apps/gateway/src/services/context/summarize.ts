import type { ChatProvider } from '../../providers/types.js';
import type { HistoryMessage } from './assembler.js';

function truncateForTranscript(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n…[已截断 ${text.length - maxChars} 字符]`;
}

/** 把待压缩的消息序列渲染成纯文本记录，供摘要模型阅读。 */
export function buildTranscript(messages: HistoryMessage[], maxChars = 24_000): string {
  const lines: string[] = [];
  for (const message of messages) {
    if (message.role === 'user') {
      lines.push(`用户：${truncateForTranscript(message.content, 2_000)}`);
    } else if (message.role === 'assistant') {
      const text = message.content?.trim();
      if (text) lines.push(`助手：${truncateForTranscript(text, 1_500)}`);
      for (const call of message.toolCalls ?? []) {
        lines.push(`[工具调用] ${call.function.name}(${truncateForTranscript(call.function.arguments, 200)})`);
      }
    } else if (message.role === 'tool') {
      lines.push(`[工具结果] ${truncateForTranscript(message.content, 300)}`);
    }
  }
  const transcript = lines.join('\n');
  if (transcript.length <= maxChars) return transcript;
  // 超长时保留开头与结尾
  const head = transcript.slice(0, Math.floor(maxChars * 0.4));
  const tail = transcript.slice(-Math.floor(maxChars * 0.5));
  return `${head}\n…[中间部分已省略]…\n${tail}`;
}

const SUMMARY_SYSTEM_PROMPT = [
  '你是一个对话压缩器。请把「已有摘要」（可能为空）与「新增对话记录」合并成一份新的精简摘要。',
  '要求：',
  '- 用对话的主要语言书写，总长不超过 400 字。',
  '- 保留：用户的目标与背景、已确认的事实与结论、做出的约定与偏好、未完成的事项、重要的标识符（文件名、变量名、数字）。',
  '- 删除寒暄、重复内容和推理过程。',
  '- 直接输出摘要正文，不要任何前缀、标题或解释。',
].join('\n');

export async function summarizeHistory(
  provider: ChatProvider,
  modelName: string,
  previousSummary: string | null,
  transcript: string,
  signal?: AbortSignal,
): Promise<string> {
  const userContent = [
    previousSummary?.trim() ? `已有摘要：\n${previousSummary.trim()}` : '已有摘要：（无）',
    '',
    `新增对话记录：\n${transcript}`,
  ].join('\n');

  const completion = await provider.complete(
    {
      model: modelName,
      messages: [
        { role: 'system', content: SUMMARY_SYSTEM_PROMPT },
        { role: 'user', content: userContent },
      ],
      temperature: 0.2,
      maxTokens: 700,
    },
    signal,
  );

  const summary = completion.content.trim();
  if (!summary) throw new Error('摘要模型返回了空内容');
  return summary;
}
