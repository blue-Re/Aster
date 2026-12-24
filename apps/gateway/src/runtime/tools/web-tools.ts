import type { BuiltinTool } from './types.js';

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)));
}

export function htmlToText(html: string): { title: string; text: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeEntities(titleMatch[1].replace(/\s+/g, ' ').trim()) : '';
  const text = decodeEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr)[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
  return { title, text };
}

function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host === '::1' || host === '0:0:0:0:0:0:0:1') return true;
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host)) return true;
  const match = host.match(/^172\.(\d+)\./);
  if (match && Number(match[1]) >= 16 && Number(match[1]) <= 31) return true;
  if (/^fc|^fd|^fe80:/i.test(host)) return true;
  return false;
}

/** 校验 URL：只允许 http/https；默认拒绝本机与内网地址（防 SSRF） */
export function validateFetchUrl(raw: string, allowLocal = process.env.ASTER_ALLOW_LOCAL_FETCH === '1' || process.env.HARNESS_ALLOW_LOCAL_FETCH === '1'): URL {
  let url: URL;
  try {
    url = new URL(String(raw).trim());
  } catch {
    throw new Error('URL 不合法');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('只支持 http / https 链接');
  }
  if (!allowLocal && isPrivateHost(url.hostname)) {
    throw new Error('出于安全考虑，不允许访问本机 / 内网地址');
  }
  return url;
}

export async function webFetchUrl(
  raw: string,
  options: { maxChars?: number } = {},
): Promise<{ url: string; status: number; title?: string; content: string; truncated: boolean }> {
  const url = validateFetchUrl(raw);
  const response = await fetch(url, {
    redirect: 'follow',
    headers: {
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Harness/0.4',
      Accept: 'text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.5',
    },
    signal: AbortSignal.timeout(15_000),
  });
  const contentType = response.headers.get('content-type') ?? '';
  const rawBody = (await response.text()).slice(0, 400_000);
  let title: string | undefined;
  let text: string;
  if (contentType.includes('html') || /<html|<body/i.test(rawBody.slice(0, 2000))) {
    const parsed = htmlToText(rawBody);
    title = parsed.title || undefined;
    text = parsed.text;
  } else {
    text = rawBody;
  }
  const maxChars = options.maxChars ?? 12_000;
  const truncated = text.length > maxChars;
  return {
    url: response.url || url.toString(),
    status: response.status,
    ...(title ? { title } : {}),
    content: truncated ? `${text.slice(0, maxChars)}\n…（内容过长，已截断）` : text,
    truncated,
  };
}

export type SearchResult = { title: string; url: string; snippet: string };

/** 解析 DuckDuckGo HTML 搜索结果（无需 API Key 的兜底） */
export function parseDuckDuckGoHtml(html: string, limit = 6): SearchResult[] {
  const results: SearchResult[] = [];
  const blocks = html.split('result__a').slice(1);
  for (const block of blocks) {
    if (results.length >= limit) break;
    const hrefMatch = block.match(/href="([^"]+)"/);
    const titleMatch = block.match(/^[^>]*>([\s\S]*?)<\/a>/);
    if (!hrefMatch) continue;
    let href = decodeEntities(hrefMatch[1]);
    if (href.startsWith('//')) href = `https:${href}`;
    try {
      const parsed = new URL(href, 'https://duckduckgo.com');
      const uddg = parsed.searchParams.get('uddg');
      if (uddg) href = decodeURIComponent(uddg);
    } catch {
      continue;
    }
    const title = titleMatch ? htmlToText(titleMatch[1]).text.replace(/\s+/g, ' ').trim() : '';
    const snippetMatch = block.match(/result__snippet[^>]*>([\s\S]*?)<\/a>/);
    const snippet = snippetMatch ? htmlToText(snippetMatch[1]).text.replace(/\s+/g, ' ').trim() : '';
    if (href.startsWith('http')) results.push({ title: title || href, url: href, snippet: snippet.slice(0, 300) });
  }
  return results;
}

async function searchViaTavily(query: string): Promise<SearchResult[]> {
  const key = process.env.TAVILY_API_KEY!;
  const response = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ api_key: key, query, max_results: 6, search_depth: 'basic' }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Tavily 搜索失败（HTTP ${response.status}）`);
  const data = (await response.json()) as { results?: Array<{ title?: string; url?: string; content?: string }> };
  return (data.results ?? []).slice(0, 6).map((item) => ({
    title: item.title ?? '',
    url: item.url ?? '',
    snippet: (item.content ?? '').slice(0, 300),
  }));
}

async function searchViaBrave(query: string): Promise<SearchResult[]> {
  const key = process.env.BRAVE_SEARCH_API_KEY!;
  const response = await fetch(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=6`, {
    headers: { Accept: 'application/json', 'X-Subscription-Token': key },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Brave 搜索失败（HTTP ${response.status}）`);
  const data = (await response.json()) as {
    web?: { results?: Array<{ title?: string; url?: string; description?: string }> };
  };
  return (data.web?.results ?? []).slice(0, 6).map((item) => ({
    title: item.title ?? '',
    url: item.url ?? '',
    snippet: (item.description ?? '').slice(0, 300),
  }));
}

async function searchViaDuckDuckGo(query: string): Promise<SearchResult[]> {
  const response = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Harness/0.4',
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`DuckDuckGo 搜索失败（HTTP ${response.status}）`);
  return parseDuckDuckGoHtml(await response.text());
}

export const webTools: BuiltinTool[] = [
  {
    name: 'web_fetch',
    description: '抓取一个网页并转成纯文本（http/https）。用于查看文档、网页内容。',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '要抓取的网页 URL（http/https）' },
      },
      required: ['url'],
    },
    timeoutMs: 20_000,
    kind: 'read',
    execute(args) {
      return webFetchUrl(String(args.url ?? ''));
    },
  },
  {
    name: 'web_search',
    description: '联网搜索（返回标题、链接、摘要）。配置 TAVILY_API_KEY / BRAVE_SEARCH_API_KEY 时优先用对应服务，否则用 DuckDuckGo。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '搜索关键词' },
      },
      required: ['query'],
    },
    timeoutMs: 20_000,
    kind: 'read',
    async execute(args) {
      const query = String(args.query ?? '').trim();
      if (!query) throw new Error('query 不能为空');
      try {
        if (process.env.TAVILY_API_KEY) {
          return { query, provider: 'tavily', results: await searchViaTavily(query) };
        }
        if (process.env.BRAVE_SEARCH_API_KEY) {
          return { query, provider: 'brave', results: await searchViaBrave(query) };
        }
        return { query, provider: 'duckduckgo', results: await searchViaDuckDuckGo(query) };
      } catch (error) {
        throw new Error(
          `联网搜索暂不可用：${error instanceof Error ? error.message : String(error)}。可以稍后重试，或在环境变量里配置 TAVILY_API_KEY / BRAVE_SEARCH_API_KEY。`,
        );
      }
    },
  },
];
