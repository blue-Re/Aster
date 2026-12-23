/**
 * 极简 YAML frontmatter 解析：仅支持 `key: value` 与 `key: |` / `key: >` 块，
 * 足够覆盖 SKILL.md / 自定义命令文件的元信息（不引入完整 YAML 依赖）。
 */
export type FrontmatterResult = {
  meta: Record<string, string>;
  body: string;
};

export function parseFrontmatter(raw: string): FrontmatterResult {
  const text = raw.replace(/^\uFEFF/, '');
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!match) return { meta: {}, body: text.trim() };
  const meta: Record<string, string> = {};
  const lines = match[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const pair = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!pair) continue;
    const key = pair[1].toLowerCase();
    let value = pair[2].trim();
    if (value === '|' || value === '>' || value === '|-' || value === '>-') {
      const folded = value.startsWith('>');
      const parts: string[] = [];
      let j = i + 1;
      while (j < lines.length && (/^\s+/.test(lines[j]) || lines[j].trim() === '')) {
        parts.push(lines[j].trim());
        j += 1;
      }
      i = j - 1;
      value = folded ? parts.join(' ').replace(/\s+/g, ' ').trim() : parts.join('\n').trim();
    } else if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    meta[key] = value;
  }
  return { meta, body: text.slice(match[0].length).trim() };
}
