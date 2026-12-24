import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import { FakeModelServer } from './helpers/fake-model-server.js';

const dataDir = mkdtempSync(join(tmpdir(), 'harness-attachments-'));
process.env.HARNESS_DATA_DIR = dataDir;
process.env.GATEWAY_PORT = '0';
process.env.MEMORY_EXTRACTION = 'off';
process.env.LOG_LEVEL = 'error';

const SECRET_TOKEN = 'ATTACHMENT_SECRET_TOKEN_42';
let baseUrl = '';
let server: Server | null = null;
let fake: FakeModelServer;
let modelId = '';
let visionModelId = '';
let agentId = '';
let conversationId = '';
let visionConversationId = '';

async function api<T = any>(path: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  });
  const text = await response.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: response.status, body };
}

function parseSse(buffer: string): { events: any[]; rest: string } {
  const events: any[] = [];
  let rest = buffer;
  for (;;) {
    const index = rest.indexOf('\n\n');
    if (index < 0) break;
    const raw = rest.slice(0, index);
    rest = rest.slice(index + 2);
    let data = '';
    for (const line of raw.split('\n')) {
      if (line.startsWith('data:')) data += line.slice(5).trim();
    }
    if (data) events.push(JSON.parse(data));
  }
  return { events, rest };
}

async function collectSse(path: string, body: unknown): Promise<any[]> {
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert.equal(response.status, 200, 'SSE 状态应为 200');
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const events: any[] = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parsed = parseSse(buffer);
    buffer = parsed.rest;
    events.push(...parsed.events);
  }
  return events;
}

function textUpload(name: string, content: string) {
  return {
    name,
    mime: 'text/plain',
    dataUrl: `data:text/plain;base64,${Buffer.from(content, 'utf8').toString('base64')}`,
  };
}

before(async () => {
  fake = new FakeModelServer((body) => {
    const system = (body.messages ?? [])
      .filter((message: any) => message.role === 'system')
      .map((message: any) => String(message.content ?? ''))
      .join('\n');
    return {
      kind: 'reply',
      text: system.includes(SECRET_TOKEN) ? '已读取附件内容' : '未读取附件内容',
    };
  });
  await fake.start();
  const { createServer } = await import('../server/index.js');
  const app = createServer();
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server!.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;

  const model = await api('/api/models', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Attachment Fake Model',
      providerType: 'openai_compatible',
      modelName: 'fake-chat',
      baseUrl: fake.baseUrl,
      contextWindow: 16384,
      maxOutputTokens: 1024,
    }),
  });
  assert.equal(model.status, 201);
  modelId = model.body.id;

  const visionModel = await api('/api/models', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Attachment Vision Fake Model',
      providerType: 'openai_compatible',
      modelName: 'fake-chat',
      baseUrl: fake.baseUrl,
      contextWindow: 16384,
      maxOutputTokens: 1024,
      capabilities: ['vision'],
    }),
  });
  assert.equal(visionModel.status, 201);
  visionModelId = visionModel.body.id;

  const agent = await api('/api/agents', {
    method: 'POST',
    body: JSON.stringify({ name: '附件助手', modelId, maxSteps: 2 }),
  });
  assert.equal(agent.status, 201);
  agentId = agent.body.id;

  const conversation = await api('/api/conversations', {
    method: 'POST',
    body: JSON.stringify({ agentId }),
  });
  assert.equal(conversation.status, 201);
  conversationId = conversation.body.id;

  const visionAgent = await api('/api/agents', {
    method: 'POST',
    body: JSON.stringify({ name: '视觉附件助手', modelId: visionModelId, maxSteps: 2 }),
  });
  assert.equal(visionAgent.status, 201);

  const visionConversation = await api('/api/conversations', {
    method: 'POST',
    body: JSON.stringify({ agentId: visionAgent.body.id }),
  });
  assert.equal(visionConversation.status, 201);
  visionConversationId = visionConversation.body.id;
});

after(async () => {
  await fake?.stop();
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  rmSync(dataDir, { recursive: true, force: true });
});

test('通用附件：上传、读取、下载响应头和删除闭环', async () => {
  const content = '附件内容：ATTACHMENT_SECRET_TOKEN_42\n第二行';
  const uploaded = await api('/api/attachments', {
    method: 'POST',
    body: JSON.stringify(textUpload('notes.txt', content)),
  });
  assert.equal(uploaded.status, 201);
  assert.match(uploaded.body.id, /^attachment-[0-9a-f-]{36}$/i);
  assert.equal(uploaded.body.name, 'notes.txt');
  assert.equal(uploaded.body.mime, 'text/plain');
  assert.equal(uploaded.body.size, Buffer.byteLength(content));
  assert.equal(uploaded.body.url, `/attachments/${uploaded.body.id}`);

  const preview = await fetch(`${baseUrl}/api${uploaded.body.url}`);
  assert.equal(preview.status, 200);
  assert.match(preview.headers.get('content-type') ?? '', /^text\/plain/);
  assert.match(preview.headers.get('content-disposition') ?? '', /^inline;/);
  assert.equal(await preview.text(), content);

  const download = await fetch(`${baseUrl}/api${uploaded.body.url}?download=1`);
  assert.equal(download.status, 200);
  assert.match(download.headers.get('content-disposition') ?? '', /^attachment;/);

  const removed = await api(`/api/attachments/${uploaded.body.id}`, { method: 'DELETE' });
  assert.equal(removed.status, 204);
  const missing = await fetch(`${baseUrl}/api${uploaded.body.url}`);
  assert.equal(missing.status, 404);
});

test('通用附件：发送时注入文本内容，重跑消息时自动复用附件', async () => {
  const uploaded = await api('/api/attachments', {
    method: 'POST',
    body: JSON.stringify(textUpload('report.txt', `报告正文\n${SECRET_TOKEN}`)),
  });
  assert.equal(uploaded.status, 201);

  const events = await collectSse(`/api/conversations/${conversationId}/messages`, {
    input: '请总结附件',
    attachments: [uploaded.body],
  });
  const done = events.find((event) => event.type === 'done');
  assert.equal(done?.status, 'succeeded');
  assert.match(done?.output ?? '', /已读取附件内容/);

  const firstRequest = fake.requests.at(-1)?.body;
  const firstSystem = (firstRequest?.messages ?? [])
    .filter((message: any) => message.role === 'system')
    .map((message: any) => String(message.content))
    .join('\n');
  assert.match(firstSystem, /<attachments_context>/);
  assert.match(firstSystem, new RegExp(SECRET_TOKEN));
  assert.doesNotMatch(firstSystem, /data:text\/plain;base64/);

  const detail = await api(`/api/conversations/${conversationId}`);
  assert.equal(detail.status, 200);
  const userMessage = detail.body.messages.find((message: any) => message.role === 'user');
  assert.ok(userMessage);
  const firstRun = detail.body.runs.find((run: any) => run.id === userMessage.runId);
  const attachmentStep = firstRun?.steps.find((step: any) => step.type === 'attachments');
  assert.equal(attachmentStep?.items?.[0]?.id, uploaded.body.id);
  assert.equal(attachmentStep?.items?.[0]?.name, 'report.txt');

  const rerunEvents = await collectSse(
    `/api/conversations/${conversationId}/messages/${userMessage.id}/rerun`,
    {},
  );
  const rerunDone = rerunEvents.find((event) => event.type === 'done');
  assert.equal(rerunDone?.status, 'succeeded');
  assert.match(rerunDone?.output ?? '', /已读取附件内容/);

  const rerunRequest = fake.requests.at(-1)?.body;
  const rerunSystem = (rerunRequest?.messages ?? [])
    .filter((message: any) => message.role === 'system')
    .map((message: any) => String(message.content))
    .join('\n');
  assert.match(rerunSystem, new RegExp(SECRET_TOKEN));

  const followupEvents = await collectSse(`/api/conversations/${conversationId}/messages`, {
    input: '继续解释刚才附件里的内容',
  });
  const followupDone = followupEvents.find((event) => event.type === 'done');
  assert.equal(followupDone?.status, 'succeeded');
  assert.match(followupDone?.output ?? '', /已读取附件内容/, '后续追问应继续看到最近附件的内容');
  const followupRequest = fake.requests.at(-1)?.body;
  const followupSystem = (followupRequest?.messages ?? [])
    .filter((message: any) => message.role === 'system')
    .map((message: any) => String(message.content))
    .join('\n');
  assert.match(followupSystem, new RegExp(SECRET_TOKEN));
});

test('图片附件在新上传链路中仍按视觉能力注入 image_url', async () => {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  );
  const uploaded = await api('/api/attachments', {
    method: 'POST',
    body: JSON.stringify({
      name: 'pixel.png',
      mime: 'image/png',
      dataUrl: `data:image/png;base64,${png.toString('base64')}`,
    }),
  });
  assert.equal(uploaded.status, 201);

  const events = await collectSse(`/api/conversations/${visionConversationId}/messages`, {
    input: '看看这张图片',
    attachments: [uploaded.body],
  });
  assert.equal(events.find((event) => event.type === 'done')?.status, 'succeeded');
  const request = fake.requests.at(-1)?.body;
  assert.ok(
    request.messages.some(
      (message: any) =>
        message.role === 'user' &&
        Array.isArray(message.content) &&
        message.content.some(
          (part: any) =>
            part?.type === 'image_url' && String(part.image_url?.url).startsWith('data:image/png;base64,'),
        ),
    ),
    '视觉模型应收到附件图片的 image_url',
  );
});

test('附件上传会拒绝非法 MIME 与空文件', async () => {
  const invalidMime = await api('/api/attachments', {
    method: 'POST',
    body: JSON.stringify({
      name: 'bad.bin',
      mime: 'not-a-mime',
      dataUrl: 'data:application/octet-stream;base64,aGk=',
    }),
  });
  assert.equal(invalidMime.status, 400);

  const empty = await api('/api/attachments', {
    method: 'POST',
    body: JSON.stringify({
      name: 'empty.txt',
      mime: 'text/plain',
      dataUrl: 'data:text/plain;base64,',
    }),
  });
  assert.equal(empty.status, 400);
});
