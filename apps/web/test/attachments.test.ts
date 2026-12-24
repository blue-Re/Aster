import test from 'node:test';
import assert from 'node:assert/strict';
import {
  attachmentBadge,
  clipboardMaybeHasFiles,
  clipboardTextLooksLikeFiles,
  inferAttachmentMime,
  isImageAttachment,
  isVisionImageAttachment,
} from '../src/lib/attachments';

test('attachments: 无浏览器 MIME 时按扩展名推断通用文件类型', () => {
  assert.equal(inferAttachmentMime('report.pdf', ''), 'application/pdf');
  assert.equal(inferAttachmentMime('photo.JPG', ''), 'image/jpeg');
  assert.equal(inferAttachmentMime('archive.7z', 'application/octet-stream'), 'application/x-7z-compressed');
  assert.equal(inferAttachmentMime('blob.bin', 'text/plain;charset=utf-8'), 'text/plain');
  assert.equal(inferAttachmentMime('unknown.xyz', ''), 'application/octet-stream');
});

test('attachments: 图片预览与视觉模型能力分开判断', () => {
  assert.equal(isImageAttachment('image/png'), true);
  assert.equal(isImageAttachment('image/svg+xml'), true);
  assert.equal(isImageAttachment('application/pdf'), false);
  assert.equal(isVisionImageAttachment('image/png'), true);
  assert.equal(isVisionImageAttachment('image/svg+xml'), false);
  assert.equal(isVisionImageAttachment('application/pdf'), false);
});

test('attachments: 附件类型标签优先显示扩展名', () => {
  assert.equal(attachmentBadge('application/pdf', '季度报告.pdf'), 'PDF');
  assert.equal(attachmentBadge('text/plain', 'README.md'), 'MD');
  assert.equal(attachmentBadge('image/png', 'screenshot'), 'PNG');
  assert.equal(attachmentBadge('application/octet-stream', 'blob'), 'FILE');
});

test('attachments: 剪贴板文件 URL 与普通链接可区分', () => {
  assert.equal(clipboardTextLooksLikeFiles('file:///Users/demo/report.pdf'), true);
  assert.equal(clipboardTextLooksLikeFiles('https://example.com/report.pdf'), false);
  assert.equal(clipboardMaybeHasFiles(['Files']), true);
  assert.equal(clipboardMaybeHasFiles(['text/uri-list'], 'file:///tmp/a.txt\r\nfile:///tmp/b.txt'), true);
  assert.equal(clipboardMaybeHasFiles(['text/plain'], 'https://example.com'), false);
});
