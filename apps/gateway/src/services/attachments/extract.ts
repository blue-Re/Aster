import { createRequire } from 'node:module';
import { extname } from 'node:path';
import { htmlToText } from '../../runtime/tools/web-tools.js';

const require = createRequire(import.meta.url);

const MIME_BY_EXTENSION: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  heic: 'image/heic',
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  json: 'application/json',
  jsonl: 'application/x-ndjson',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  xml: 'application/xml',
  html: 'text/html',
  htm: 'text/html',
  css: 'text/css',
  scss: 'text/x-scss',
  less: 'text/x-less',
  js: 'text/javascript',
  mjs: 'text/javascript',
  cjs: 'text/javascript',
  jsx: 'text/jsx',
  ts: 'text/typescript',
  tsx: 'text/tsx',
  py: 'text/x-python',
  java: 'text/x-java',
  go: 'text/x-go',
  rs: 'text/x-rust',
  c: 'text/x-c',
  h: 'text/x-c',
  cc: 'text/x-c++',
  cpp: 'text/x-c++',
  hpp: 'text/x-c++',
  cs: 'text/x-csharp',
  rb: 'text/x-ruby',
  php: 'text/x-php',
  sh: 'text/x-shellscript',
  zsh: 'text/x-shellscript',
  bash: 'text/x-shellscript',
  sql: 'text/x-sql',
  yaml: 'application/yaml',
  yml: 'application/yaml',
  toml: 'application/toml',
  ini: 'text/plain',
  conf: 'text/plain',
  log: 'text/plain',
  env: 'text/plain',
  tex: 'text/x-tex',
  swift: 'text/x-swift',
  kt: 'text/x-kotlin',
  kts: 'text/x-kotlin',
  vue: 'text/plain',
  svelte: 'text/plain',
  zip: 'application/zip',
  gz: 'application/gzip',
  tar: 'application/x-tar',
  rar: 'application/vnd.rar',
  '7z': 'application/x-7z-compressed',
};

const TEXT_EXTENSIONS = new Set([
  'txt', 'text', 'md', 'markdown', 'json', 'jsonl', 'csv', 'tsv', 'xml', 'html', 'htm',
  'css', 'scss', 'less', 'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'py', 'java', 'go',
  'rs', 'c', 'h', 'cc', 'cpp', 'hpp', 'cs', 'rb', 'php', 'sh', 'zsh', 'bash', 'sql',
  'yaml', 'yml', 'toml', 'ini', 'conf', 'cfg', 'log', 'env', 'tex', 'swift', 'kt',
  'kts', 'vue', 'svelte', 'gradle', 'properties', 'dockerfile', 'gitignore', 'lock',
]);

const TEXT_MIMES = new Set([
  'application/json',
  'application/x-ndjson',
  'application/xml',
  'application/javascript',
  'application/typescript',
  'application/x-yaml',
  'application/yaml',
  'application/toml',
  'image/svg+xml',
]);

export function extensionOf(filename: string): string {
  return extname(filename).slice(1).toLowerCase();
}

export function mimeFromFilename(filename: string): string {
  return MIME_BY_EXTENSION[extensionOf(filename)] ?? 'application/octet-stream';
}

export function normalizeAttachmentMime(mime: string | null | undefined, filename: string): string {
  const normalized = String(mime ?? '').trim().toLowerCase().split(';')[0]?.trim() ?? '';
  if (normalized && normalized !== 'application/octet-stream') return normalized.slice(0, 200);
  return mimeFromFilename(filename);
}

export function isVisionImageMime(mime: string): boolean {
  return ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mime.toLowerCase());
}

function decodeTextBuffer(buffer: Buffer): string {
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.subarray(2).toString('utf16le').replace(/^\uFEFF/, '');
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const swapped = Buffer.from(buffer.subarray(2));
    for (let i = 0; i + 1 < swapped.length; i += 2) {
      const first = swapped[i];
      swapped[i] = swapped[i + 1];
      swapped[i + 1] = first;
    }
    return swapped.toString('utf16le');
  }
  return buffer.toString('utf8').replace(/^\uFEFF/, '');
}

function looksLikeText(buffer: Buffer): boolean {
  const sample = buffer.subarray(0, 8192);
  if (sample.length === 0) return true;
  if ((sample[0] === 0xff && sample[1] === 0xfe) || (sample[0] === 0xfe && sample[1] === 0xff)) return true;
  let nulCount = 0;
  for (const byte of sample) {
    if (byte === 0) nulCount += 1;
  }
  if (nulCount > Math.max(2, sample.length * 0.01)) return false;
  const text = sample.toString('utf8');
  const replacements = (text.match(/\uFFFD/g) ?? []).length;
  if (replacements > Math.max(2, text.length * 0.02)) return false;
  let controlCount = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if ((code < 9 || (code > 13 && code < 32)) && code !== 0) controlCount += 1;
  }
  return controlCount <= Math.max(4, text.length * 0.01);
}

/**
 * 从常见文档/文本/代码文件中提取可读文本。
 * 返回 null 表示该文件是暂不支持文本提取的二进制类型。
 */
export async function extractReadableText(
  filename: string,
  mime: string,
  buffer: Buffer,
): Promise<string | null> {
  const ext = extensionOf(filename);
  const normalizedMime = normalizeAttachmentMime(mime, filename);

  if (normalizedMime === 'application/pdf' || ext === 'pdf') {
    const pdfParse = require('pdf-parse');
    const data = await pdfParse(buffer);
    return String(data?.text ?? '');
  }
  if (
    normalizedMime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    ext === 'docx'
  ) {
    const mammoth = require('mammoth');
    const result = await mammoth.extractRawText({ buffer });
    return String(result?.value ?? '');
  }
  if (normalizedMime === 'text/html' || ext === 'html' || ext === 'htm') {
    return htmlToText(decodeTextBuffer(buffer)).text;
  }
  if (
    TEXT_EXTENSIONS.has(ext) ||
    normalizedMime.startsWith('text/') ||
    TEXT_MIMES.has(normalizedMime) ||
    filename.toLowerCase() === 'dockerfile'
  ) {
    return decodeTextBuffer(buffer);
  }
  if (looksLikeText(buffer)) return decodeTextBuffer(buffer);
  return null;
}
