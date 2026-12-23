/**
 * 段落感知的递归切块：
 * 先按空行分段；段太长按句子边界切；单句仍超长再按固定长度切。
 * 相邻块之间保留尾部重叠（overlap），避免关键信息恰好落在边界被切断。
 */
export function chunkText(content: string, targetChars = 700, overlapChars = 80): string[] {
  const text = content.replace(/\r\n/g, '\n').trim();
  if (!text) return [];

  const pieces: string[] = [];
  for (const paragraph of text.split(/\n{2,}/)) {
    const trimmed = paragraph.trim();
    if (!trimmed) continue;
    if (trimmed.length <= targetChars) {
      pieces.push(trimmed);
      continue;
    }
    for (const sentence of splitSentences(trimmed)) {
      if (sentence.length <= targetChars) {
        pieces.push(sentence);
        continue;
      }
      const step = Math.max(64, targetChars - overlapChars);
      for (let offset = 0; offset < sentence.length; offset += step) {
        pieces.push(sentence.slice(offset, offset + targetChars));
        if (offset + targetChars >= sentence.length) break;
      }
    }
  }

  const chunks: string[] = [];
  let current = '';
  for (const piece of pieces) {
    if (current && current.length + 1 + piece.length > targetChars) {
      chunks.push(current);
      const tail = current.slice(-overlapChars);
      current = tail.length + 1 + piece.length <= targetChars ? `${tail}\n${piece}` : piece;
    } else {
      current = current ? `${current}\n${piece}` : piece;
    }
  }
  if (current) chunks.push(current);

  return chunks.map((chunk) => chunk.trim()).filter(Boolean);
}

function splitSentences(paragraph: string): string[] {
  const sentences: string[] = [];
  let start = 0;
  for (let i = 0; i < paragraph.length; i += 1) {
    const ch = paragraph[i];
    if ('。！？；!?;'.includes(ch) || ch === '\n') {
      const sentence = paragraph.slice(start, i + 1).trim();
      if (sentence) sentences.push(sentence);
      start = i + 1;
    }
  }
  const tail = paragraph.slice(start).trim();
  if (tail) sentences.push(tail);
  return sentences;
}
