export const MAX_COMPOSER_ATTACHMENTS = 8;
export const MAX_ATTACHMENT_BYTES = 20_000_000;
export const MAX_TOTAL_ATTACHMENT_BYTES = 40_000_000;

const MIME_BY_EXTENSION: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain',
  md: 'text/markdown',
  json: 'application/json',
  jsonl: 'application/x-ndjson',
  csv: 'text/csv',
  xml: 'application/xml',
  html: 'text/html',
  css: 'text/css',
  js: 'text/javascript',
  mjs: 'text/javascript',
  cjs: 'text/javascript',
  ts: 'text/typescript',
  tsx: 'text/tsx',
  jsx: 'text/jsx',
  py: 'text/x-python',
  java: 'text/x-java',
  go: 'text/x-go',
  rs: 'text/x-rust',
  cpp: 'text/x-c++',
  c: 'text/x-c',
  h: 'text/x-c',
  cs: 'text/x-csharp',
  rb: 'text/x-ruby',
  php: 'text/x-php',
  sh: 'text/x-shellscript',
  zsh: 'text/x-shellscript',
  sql: 'text/x-sql',
  yaml: 'application/yaml',
  yml: 'application/yaml',
  toml: 'application/toml',
  zip: 'application/zip',
  gz: 'application/gzip',
  tar: 'application/x-tar',
  rar: 'application/vnd.rar',
  '7z': 'application/x-7z-compressed',
};

const VISION_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

export function extensionOf(filename: string): string {
  const index = filename.lastIndexOf('.');
  if (index <= 0 || index === filename.length - 1) return '';
  return filename.slice(index + 1).toLowerCase().slice(0, 12);
}

export function inferAttachmentMime(name: string, mime?: string | null): string {
  const normalized = String(mime ?? '').trim().toLowerCase().split(';')[0]?.trim() ?? '';
  if (normalized && normalized !== 'application/octet-stream' && normalized.includes('/')) return normalized;
  return MIME_BY_EXTENSION[extensionOf(name)] ?? 'application/octet-stream';
}

export function isImageAttachment(mime: string): boolean {
  return mime.toLowerCase().startsWith('image/');
}

export function isVisionImageAttachment(mime: string): boolean {
  return VISION_IMAGE_MIMES.has(mime.toLowerCase());
}

export function attachmentBadge(mime: string, name: string): string {
  const ext = extensionOf(name);
  if (ext) return ext.toUpperCase();
  if (mime.toLowerCase() === 'application/octet-stream') return 'FILE';
  const subtype = mime.split('/')[1]?.split(';')[0]?.trim() ?? '';
  return (subtype || 'FILE').replace(/[^a-z0-9.+-]/gi, '').toUpperCase().slice(0, 10) || 'FILE';
}

export function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('read-failed'));
    reader.readAsDataURL(file);
  });
}

export function clipboardTextLooksLikeFiles(text: string): boolean {
  return /(^|\r?\n)file:\/\//i.test(text);
}

export function clipboardMaybeHasFiles(types: readonly string[], text = ''): boolean {
  const normalized = types.map((item) => item.toLowerCase());
  return normalized.includes('files') || clipboardTextLooksLikeFiles(text);
}
