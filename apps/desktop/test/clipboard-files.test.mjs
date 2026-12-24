import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  extractClipboardAttachments,
  parseCfHdrop,
  parseNsFilenamesPlist,
  parseUriList,
  splitNullSeparated,
} from '../src/clipboard-files.mjs';

test('clipboard files: 解析 URI 列表并忽略注释', () => {
  assert.deepEqual(
    parseUriList('# comment\r\nfile:///tmp/a.txt\r\nhttps://example.com/b\r\n'),
    ['file:///tmp/a.txt', 'https://example.com/b'],
  );
});

test('clipboard files: 解析 macOS plist 文件名与 Windows 宽字符路径', () => {
  assert.deepEqual(
    parseNsFilenamesPlist('<array><string>/Users/demo/a&amp;b.txt</string><string>/tmp/c.pdf</string></array>'),
    ['/Users/demo/a&b.txt', '/tmp/c.pdf'],
  );
  assert.deepEqual(splitNullSeparated('C:\\one.txt\u0000C:\\two.pdf\u0000'), [
    'C:\\one.txt',
    'C:\\two.pdf',
  ]);

  const payload = Buffer.from('C:\\one.txt\u0000C:\\two.pdf\u0000\u0000', 'utf16le');
  const header = Buffer.alloc(20);
  header.writeUInt32LE(20, 0);
  header.writeInt32LE(1, 16);
  assert.deepEqual(parseCfHdrop(Buffer.concat([header, payload])), ['C:\\one.txt', 'C:\\two.pdf']);
});

test('clipboard files: 从 Finder/Explorer 文件 URL 读取任意文件内容', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'clipboard-files-'));
  try {
    const textPath = join(dir, 'report.txt');
    const imagePath = join(dir, 'photo.png');
    writeFileSync(textPath, 'hello clipboard', 'utf8');
    writeFileSync(imagePath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));

    const uriList = `${pathToFileURL(textPath).href}\r\n${pathToFileURL(imagePath).href}`;
    const result = await extractClipboardAttachments([
      {
        types: ['text/uri-list'],
        getType: async () => new Blob([uriList], { type: 'text/uri-list' }),
      },
    ]);

    assert.equal(result.files.length, 2);
    assert.equal(result.files[0].name, 'report.txt');
    assert.equal(result.files[0].mime, 'text/plain');
    assert.equal(Buffer.from(result.files[0].dataUrl.split(',')[1], 'base64').toString('utf8'), 'hello clipboard');
    assert.equal(result.files[1].name, 'photo.png');
    assert.equal(result.files[1].mime, 'image/png');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('clipboard files: 文件夹复制会返回 skipped 而不是错误附件', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'clipboard-dir-'));
  try {
    const result = await extractClipboardAttachments([
      {
        types: ['public.file-url'],
        getType: async () => new Blob([pathToFileURL(dir).href]),
      },
    ]);
    assert.equal(result.files.length, 0);
    assert.equal(result.skipped[0]?.reason, 'directory');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('clipboard files: 复制截图等原始图片字节时可回退到 image MIME', async () => {
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const result = await extractClipboardAttachments([
    {
      types: ['text/html', 'image/png'],
      getType: async (type) => new Blob([type === 'image/png' ? bytes : '<img>'], { type }),
    },
  ]);
  assert.equal(result.files.length, 1);
  assert.equal(result.files[0].name, 'clipboard-image.png');
  assert.equal(result.files[0].mime, 'image/png');
  assert.equal(result.files[0].dataUrl, `data:image/png;base64,${bytes.toString('base64')}`);
});
