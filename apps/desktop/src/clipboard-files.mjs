import { readFileSync, statSync } from 'node:fs';
import { basename, extname, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MAX_CLIPBOARD_FILES = 8;
export const MAX_CLIPBOARD_FILE_BYTES = 20_000_000;

const MIME_BY_EXTENSION = {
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
  csv: 'text/csv',
  html: 'text/html',
  htm: 'text/html',
  zip: 'application/zip',
  gz: 'application/gzip',
  tar: 'application/x-tar',
  rar: 'application/vnd.rar',
  '7z': 'application/x-7z-compressed',
};

const EXT_BY_MIME = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'image/svg+xml': 'svg',
  'image/tiff': 'tiff',
  'application/pdf': 'pdf',
  'application/zip': 'zip',
  'application/x-zip-compressed': 'zip',
  'application/gzip': 'gz',
  'application/x-tar': 'tar',
  'application/vnd.rar': 'rar',
  'application/x-7z-compressed': '7z',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/octet-stream': 'bin',
};

const IMAGE_TYPE_PREFERENCE = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp', 'image/tiff'];

export function mimeFromFilename(filename) {
  const ext = extname(filename).slice(1).toLowerCase();
  return MIME_BY_EXTENSION[ext] ?? 'application/octet-stream';
}

function dataUrlFor(buffer, mime) {
  return `data:${mime};base64,${buffer.toString('base64')}`;
}

function findType(types, wanted) {
  const lower = wanted.toLowerCase();
  return types.find((type) => {
    const value = String(type).toLowerCase();
    return (
      value === lower ||
      value.includes(`format="${lower}"`) ||
      value.includes(`format='${lower}'`) ||
      value.endsWith(`;name=${lower}`) ||
      value.endsWith(`/${lower}`)
    );
  });
}

async function readClipboardType(item, type) {
  const value = await item.getType(type);
  if (typeof value === 'string') return Buffer.from(value, 'utf8');
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  if (value && typeof value.arrayBuffer === 'function') return Buffer.from(await value.arrayBuffer());
  return Buffer.alloc(0);
}

export function parseUriList(text) {
  return String(text ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
}

export function parseNsFilenamesPlist(text) {
  const source = String(text ?? '');
  const results = [];
  for (const match of source.matchAll(/<string>([\s\S]*?)<\/string>/g)) {
    const value = match[1]
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&amp;/g, '&')
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
      .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number.parseInt(dec, 10)));
    if (value.trim()) results.push(value.trim());
  }
  return results;
}

export function splitNullSeparated(text) {
  return String(text ?? '')
    .replace(/^\uFEFF/, '')
    .split(/\0+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function parseCfHdrop(buffer) {
  if (!buffer || buffer.length < 20) return [];
  try {
    const offset = buffer.readUInt32LE(0);
    if (offset < 0 || offset >= buffer.length) return [];
    const wide = buffer.readInt32LE(16) !== 0;
    const payload = buffer.subarray(offset);
    return splitNullSeparated(payload.toString(wide ? 'utf16le' : 'utf8'));
  } catch {
    return [];
  }
}

function localPathFromCandidate(raw) {
  const value = String(raw ?? '').trim();
  if (!value) return null;
  if (/^file:\/\//i.test(value)) {
    try {
      return fileURLToPath(value);
    } catch {
      return null;
    }
  }
  return isAbsolute(value) ? value : null;
}

function skippedEntry(path, reason) {
  const name = path ? basename(path) || path : undefined;
  return name ? { name, reason } : { reason };
}

export async function extractClipboardAttachments(items) {
  const clipboardItems = Array.isArray(items) ? items : [];
  const files = [];
  const skipped = [];
  const candidatePaths = [];
  const seenPaths = new Set();

  const addPath = (raw) => {
    const resolved = localPathFromCandidate(raw);
    if (!resolved || seenPaths.has(resolved)) return;
    seenPaths.add(resolved);
    candidatePaths.push(resolved);
  };

  for (const item of clipboardItems) {
    const types = Array.isArray(item?.types) ? item.types.map(String) : [];
    for (const wanted of ['public.file-url', 'text/uri-list']) {
      const type = findType(types, wanted);
      if (!type) continue;
      try {
        const buffer = await readClipboardType(item, type);
        for (const line of parseUriList(buffer.toString('utf8'))) addPath(line);
      } catch {
        // 继续尝试其他剪贴板格式
      }
    }

    const plistType = findType(types, 'NSFilenamesPboardType');
    if (plistType) {
      try {
        const buffer = await readClipboardType(item, plistType);
        for (const value of parseNsFilenamesPlist(buffer.toString('utf8'))) addPath(value);
      } catch {
        // 继续尝试其他剪贴板格式
      }
    }

    const fileNameWType = findType(types, 'FileNameW');
    if (fileNameWType) {
      try {
        const buffer = await readClipboardType(item, fileNameWType);
        for (const value of splitNullSeparated(buffer.toString('utf16le'))) addPath(value);
      } catch {
        // 继续尝试其他剪贴板格式
      }
    }

    const fileNameType = findType(types, 'FileName');
    if (fileNameType) {
      try {
        const buffer = await readClipboardType(item, fileNameType);
        for (const value of splitNullSeparated(buffer.toString('utf8'))) addPath(value);
      } catch {
        // 继续尝试其他剪贴板格式
      }
    }

    const hdropType = findType(types, 'CF_HDROP');
    if (hdropType) {
      try {
        const buffer = await readClipboardType(item, hdropType);
        for (const value of parseCfHdrop(buffer)) addPath(value);
      } catch {
        // 继续尝试其他剪贴板格式
      }
    }
  }

  for (const path of candidatePaths) {
    let stats;
    try {
      stats = statSync(path);
    } catch {
      skipped.push(skippedEntry(path, 'unreadable'));
      continue;
    }
    if (!stats.isFile()) {
      skipped.push(skippedEntry(path, 'directory'));
      continue;
    }
    if (stats.size <= 0) {
      skipped.push(skippedEntry(path, 'empty'));
      continue;
    }
    if (stats.size > MAX_CLIPBOARD_FILE_BYTES) {
      skipped.push(skippedEntry(path, 'too-large'));
      continue;
    }
    if (files.length >= MAX_CLIPBOARD_FILES) {
      skipped.push(skippedEntry(path, 'max-count'));
      continue;
    }
    try {
      const buffer = readFileSync(path);
      const name = basename(path) || 'attachment';
      const mime = mimeFromFilename(name);
      files.push({ name, mime, size: buffer.length, dataUrl: dataUrlFor(buffer, mime) });
    } catch {
      skipped.push(skippedEntry(path, 'unreadable'));
    }
  }

  // Finder/Explorer 文件复制通常能拿到路径；复制截图或应用内文件字节时再回退到 MIME 数据。
  if (files.length === 0) {
    let imageCount = 0;
    for (const item of clipboardItems) {
      const types = Array.isArray(item?.types) ? item.types.map(String) : [];
      const lowerTypes = new Map(types.map((type) => [type.toLowerCase(), type]));
      const imageType =
        IMAGE_TYPE_PREFERENCE.map((mime) => lowerTypes.get(mime)).find(Boolean) ??
        types.find((type) => type.toLowerCase().startsWith('image/'));
      if (!imageType) continue;
      try {
        const buffer = await readClipboardType(item, imageType);
        if (buffer.length === 0) continue;
        if (buffer.length > MAX_CLIPBOARD_FILE_BYTES) {
          skipped.push({ reason: 'too-large' });
          continue;
        }
        if (files.length >= MAX_CLIPBOARD_FILES) {
          skipped.push({ reason: 'max-count' });
          break;
        }
        const mime = imageType.toLowerCase().split(';')[0];
        const ext = EXT_BY_MIME[mime] ?? 'png';
        imageCount += 1;
        const name = imageCount === 1 ? `clipboard-image.${ext}` : `clipboard-image-${imageCount}.${ext}`;
        files.push({ name, mime, size: buffer.length, dataUrl: dataUrlFor(buffer, mime) });
      } catch {
        skipped.push({ reason: 'unreadable' });
      }
    }

    if (files.length === 0) {
      const supportedFileMimes = new Set(Object.keys(EXT_BY_MIME));
      for (const item of clipboardItems) {
        const types = Array.isArray(item?.types) ? item.types.map(String) : [];
        const fileType = types.find((type) => supportedFileMimes.has(type.toLowerCase().split(';')[0]));
        if (!fileType) continue;
        const mime = fileType.toLowerCase().split(';')[0];
        if (mime.startsWith('image/')) continue;
        try {
          const buffer = await readClipboardType(item, fileType);
          if (buffer.length === 0) continue;
          if (buffer.length > MAX_CLIPBOARD_FILE_BYTES) {
            skipped.push({ reason: 'too-large' });
            continue;
          }
          if (files.length >= MAX_CLIPBOARD_FILES) {
            skipped.push({ reason: 'max-count' });
            break;
          }
          const ext = EXT_BY_MIME[mime] ?? 'bin';
          files.push({
            name: `clipboard-file.${ext}`,
            mime,
            size: buffer.length,
            dataUrl: dataUrlFor(buffer, mime),
          });
          break;
        } catch {
          skipped.push({ reason: 'unreadable' });
        }
      }
    }
  }

  return { files, skipped };
}
