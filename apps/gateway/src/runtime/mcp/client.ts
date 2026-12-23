import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { HARNESS_VERSION } from '@agent-harness/contracts';
import type { JsonSchema } from '../tools/types.js';

/** 客户端声明的 MCP 协议版本；服务端会在 initialize 响应里返回它实际支持的版本 */
export const MCP_PROTOCOL_VERSION = '2025-06-18';

export class McpConnectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'McpConnectionError';
  }
}

export type McpInitResult = {
  protocolVersion: string | null;
  serverInfo: { name?: string; version?: string } | null;
  capabilities: Record<string, unknown>;
  sessionId: string | null;
};

export type McpToolInfo = {
  name: string;
  description: string;
  inputSchema: JsonSchema;
};

export type McpResourceInfo = {
  uri: string;
  name: string;
  description: string;
  mimeType: string | null;
};

export type McpResourceContent = {
  uri: string;
  mimeType?: string | null;
  text?: string;
  blob?: string;
};

export type McpToolCallResult = {
  content: Array<Record<string, unknown>>;
  structuredContent?: unknown;
  isError: boolean;
};

type RequestOptions = { timeoutMs?: number; signal?: AbortSignal };

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  cleanup: () => void;
};

type JsonRpcResponse = { id?: unknown; result?: unknown; error?: { code?: number; message?: string } };

function rpcError(error: { code?: number; message?: string } | undefined): McpConnectionError {
  return new McpConnectionError(`MCP 错误（${error?.code ?? '?'}）：${error?.message ?? '未知错误'}`);
}

function abortError(): Error {
  const error = new Error('操作已取消');
  error.name = 'AbortError';
  return error;
}

function describeFetchError(error: unknown, url: string): string {
  if (error instanceof Error) {
    if (error.name === 'TimeoutError') return `连接 MCP HTTP 服务超时：${url}`;
    if (error.name === 'AbortError') return '操作已取消';
    const cause = (error as Error & { cause?: unknown }).cause;
    const detail = cause instanceof Error ? cause.message : '';
    return `无法连接 MCP HTTP 服务 ${url}：${error.message}${detail ? `（${detail}）` : ''}`;
  }
  return `无法连接 MCP HTTP 服务 ${url}：${String(error)}`;
}

/* ------------------------------------------------------------------ */
/* stdio 传输：子进程 + 按行分隔的 JSON-RPC                              */
/* ------------------------------------------------------------------ */

export class StdioMcpTransport {
  private child: ChildProcessWithoutNullStreams | null = null;
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private buffer = '';
  private stderrTail = '';
  private closed = false;
  private failure: Error | null = null;

  constructor(
    private readonly options: {
      command: string;
      args?: string[];
      env?: Record<string, string>;
      cwd?: string | null;
    },
  ) {}

  start(): void {
    try {
      this.child = spawn(this.options.command, this.options.args ?? [], {
        cwd: this.options.cwd || undefined,
        env: { ...process.env, ...(this.options.env ?? {}) },
        stdio: ['pipe', 'pipe', 'pipe'],
      }) as ChildProcessWithoutNullStreams;
    } catch (error) {
      throw new McpConnectionError(
        `无法启动 MCP 服务：${error instanceof Error ? error.message : String(error)}`,
      );
    }
    this.child.stdout.setEncoding('utf8');
    this.child.stderr.setEncoding('utf8');
    this.child.stdout.on('data', (chunk: string) => this.onStdout(chunk));
    this.child.stderr.on('data', (chunk: string) => {
      this.stderrTail = `${this.stderrTail}${chunk}`.slice(-4000);
    });
    this.child.on('error', (error) => {
      this.fail(new McpConnectionError(`无法启动 MCP 服务「${this.options.command}」：${error.message}`));
    });
    this.child.on('exit', (code, signal) => {
      const tail = this.stderrTail.trim().slice(-600);
      this.fail(
        new McpConnectionError(
          `MCP 服务进程已退出（code=${code ?? 'null'}${signal ? ` signal=${signal}` : ''}）${tail ? `：${tail}` : ''}`,
        ),
      );
    });
    this.child.stdin.on('error', () => {
      // 子进程提前退出时写入会失败，由 exit / error 事件统一报错
    });
  }

  private onStdout(chunk: string): void {
    this.buffer += chunk;
    let index = this.buffer.indexOf('\n');
    while (index >= 0) {
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      if (line) this.handleLine(line);
      index = this.buffer.indexOf('\n');
    }
  }

  private handleLine(line: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      // 某些服务会把日志写到 stdout，忽略非 JSON 行
      return;
    }
    const list = Array.isArray(parsed) ? parsed : [parsed];
    for (const raw of list) {
      if (!raw || typeof raw !== 'object') continue;
      const message = raw as JsonRpcResponse & { method?: string; params?: unknown };
      if (message.method) {
        // 服务端发起的请求（ping 等）
        if (message.id !== undefined && message.id !== null) {
          if (message.method === 'ping') this.write({ jsonrpc: '2.0', id: message.id, result: {} });
          else
            this.write({
              jsonrpc: '2.0',
              id: message.id,
              error: { code: -32601, message: `Method not found: ${message.method}` },
            });
        }
        continue;
      }
      if (message.id === undefined || message.id === null) continue;
      const pending = this.pending.get(Number(message.id));
      if (!pending) continue;
      this.pending.delete(Number(message.id));
      pending.cleanup();
      if (message.error) pending.reject(rpcError(message.error));
      else pending.resolve(message.result);
    }
  }

  private write(message: unknown): void {
    if (this.closed || !this.child) throw this.failure ?? new McpConnectionError('MCP 连接已关闭');
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private fail(error: Error): void {
    if (this.failure) return;
    this.failure = error;
    this.closed = true;
    for (const [, pending] of this.pending) {
      pending.cleanup();
      pending.reject(error);
    }
    this.pending.clear();
  }

  request<T = unknown>(method: string, params?: unknown, options: RequestOptions = {}): Promise<T> {
    if (this.closed || !this.child) {
      return Promise.reject(this.failure ?? new McpConnectionError('MCP 连接已关闭'));
    }
    const id = this.nextId;
    this.nextId += 1;
    const timeoutMs = options.timeoutMs ?? 30_000;
    return new Promise<T>((resolve, reject) => {
      const signal = options.signal;
      const onAbort = () => {
        const entry = this.pending.get(id);
        if (!entry) return;
        this.pending.delete(id);
        entry.cleanup();
        reject(abortError());
      };
      const timer = setTimeout(() => {
        const entry = this.pending.get(id);
        if (!entry) return;
        this.pending.delete(id);
        entry.cleanup();
        reject(new McpConnectionError(`MCP 请求超时：${method}（${timeoutMs} ms）`));
      }, timeoutMs);
      timer.unref?.();
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      };
      if (signal?.aborted) {
        cleanup();
        reject(abortError());
        return;
      }
      signal?.addEventListener('abort', onAbort, { once: true });
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
        cleanup,
      });
      try {
        this.write({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) });
      } catch (error) {
        this.pending.delete(id);
        cleanup();
        reject(error instanceof Error ? error : new McpConnectionError(String(error)));
      }
    });
  }

  async notify(method: string, params?: unknown): Promise<void> {
    this.write({ jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.fail(new McpConnectionError('MCP 连接已关闭'));
    const child = this.child;
    if (!child) return;
    try {
      child.stdin.end();
    } catch {
      // 忽略
    }
    try {
      child.kill('SIGTERM');
    } catch {
      // 忽略
    }
    const killTimer = setTimeout(() => {
      try {
        if (!child.killed) child.kill('SIGKILL');
      } catch {
        // 忽略
      }
    }, 1500);
    killTimer.unref?.();
  }
}

/* ------------------------------------------------------------------ */
/* Streamable HTTP 传输                                                */
/* ------------------------------------------------------------------ */

function findResponse(payload: unknown, id: number): JsonRpcResponse | null {
  const list = Array.isArray(payload) ? payload : [payload];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const message = raw as JsonRpcResponse;
    if (Number(message.id) === id && ('result' in message || 'error' in message)) return message;
  }
  return null;
}

export class HttpMcpTransport {
  private sessionId: string | null = null;
  private protocolVersion: string | null = null;
  private nextId = 1;
  private closed = false;

  constructor(
    private readonly options: { url: string; headers?: Record<string, string> },
  ) {}

  setProtocolVersion(version: string | null): void {
    this.protocolVersion = version;
  }

  getSessionId(): string | null {
    return this.sessionId;
  }

  private buildHeaders(extra?: Record<string, string>): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(this.options.headers ?? {}),
      ...(this.sessionId ? { 'Mcp-Session-Id': this.sessionId } : {}),
      ...(this.protocolVersion ? { 'MCP-Protocol-Version': this.protocolVersion } : {}),
      ...(extra ?? {}),
    };
  }

  private timeoutSignal(options: RequestOptions): { signal: AbortSignal; cleanup: () => void } {
    const timeoutMs = options.timeoutMs ?? 30_000;
    const timeout = AbortSignal.timeout(timeoutMs);
    if (!options.signal) return { signal: timeout, cleanup: () => undefined };
    return { signal: AbortSignal.any([options.signal, timeout]), cleanup: () => undefined };
  }

  async request<T = unknown>(method: string, params?: unknown, options: RequestOptions = {}): Promise<T> {
    if (this.closed) throw new McpConnectionError('MCP 连接已关闭');
    const id = this.nextId;
    this.nextId += 1;
    const payload = { jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) };
    const { signal } = this.timeoutSignal(options);
    let response: Response;
    try {
      response = await fetch(this.options.url, {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify(payload),
        signal,
      });
    } catch (error) {
      throw new McpConnectionError(describeFetchError(error, this.options.url));
    }
    const session = response.headers.get('mcp-session-id');
    if (session) this.sessionId = session;
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new McpConnectionError(
        `MCP HTTP 服务返回 ${response.status}${text ? `：${text.slice(0, 300)}` : ''}`,
      );
    }
    const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
    if (contentType.includes('text/event-stream')) {
      return this.readSse(response, id, method, signal);
    }
    const text = await response.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      throw new McpConnectionError('MCP HTTP 服务返回了无法解析的响应');
    }
    const found = findResponse(parsed, id);
    if (!found) throw new McpConnectionError(`MCP HTTP 响应缺少与 ${method} 对应的结果`);
    if (found.error) throw rpcError(found.error);
    return found.result as T;
  }

  private async readSse(
    response: Response,
    id: number,
    method: string,
    signal: AbortSignal,
  ): Promise<any> {
    const reader = response.body?.getReader();
    if (!reader) throw new McpConnectionError('MCP SSE 响应没有可读的数据流');
    const decoder = new TextDecoder();
    let buffer = '';
    let dataLines: string[] = [];
    // 用对象持有结果，避免闭包赋值被 TS 控制流分析误判为恒为 null
    const state: { result: JsonRpcResponse | null } = { result: null };

    const dispatch = (): void => {
      if (dataLines.length === 0) return;
      const data = dataLines.join('\n');
      dataLines = [];
      let parsed: unknown;
      try {
        parsed = JSON.parse(data);
      } catch {
        return;
      }
      const list = Array.isArray(parsed) ? parsed : [parsed];
      for (const raw of list) {
        if (!raw || typeof raw !== 'object') continue;
        const message = raw as JsonRpcResponse & { method?: string };
        if (message.method && message.id !== undefined && message.id !== null) {
          // 服务端发起的请求（如 ping）：尽力回应
          void this.replyToServerRequest(message.id, message.method);
          continue;
        }
        if (Number(message.id) === id && ('result' in message || 'error' in message)) state.result = message;
      }
    };

    try {
      while (!signal.aborted) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let index = buffer.indexOf('\n');
        while (index >= 0) {
          let line = buffer.slice(0, index);
          buffer = buffer.slice(index + 1);
          if (line.endsWith('\r')) line = line.slice(0, -1);
          if (line === '') dispatch();
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
          index = buffer.indexOf('\n');
          if (state.result) break;
        }
        if (state.result) break;
      }
      // 流结束时把残留的最后一条事件也处理掉
      if (!state.result && buffer.trim().startsWith('data:')) {
        dataLines.push(buffer.trim().slice(5).replace(/^ /, ''));
      }
      if (!state.result) dispatch();
    } catch (error) {
      if (signal.aborted || (error instanceof Error && error.name === 'AbortError')) throw abortError();
      throw new McpConnectionError(`读取 MCP SSE 响应失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      try {
        await reader.cancel();
      } catch {
        // 忽略
      }
    }
    const finalResult = state.result as JsonRpcResponse | null;
    if (!finalResult) throw new McpConnectionError(`MCP SSE 流结束但没有返回 ${method} 的结果`);
    if (finalResult.error) throw rpcError(finalResult.error);
    return finalResult.result;
  }

  private async replyToServerRequest(id: unknown, method: string): Promise<void> {
    const body =
      method === 'ping'
        ? { jsonrpc: '2.0', id, result: {} }
        : { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
    try {
      await fetch(this.options.url, {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      // 忽略
    }
  }

  async notify(method: string, params?: unknown): Promise<void> {
    if (this.closed) throw new McpConnectionError('MCP 连接已关闭');
    const payload = { jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) };
    let response: Response;
    try {
      response = await fetch(this.options.url, {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      throw new McpConnectionError(describeFetchError(error, this.options.url));
    }
    const session = response.headers.get('mcp-session-id');
    if (session) this.sessionId = session;
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new McpConnectionError(`MCP HTTP 服务返回 ${response.status}${text ? `：${text.slice(0, 300)}` : ''}`);
    }
    // 通知不需要响应体
    try {
      await response.body?.cancel();
    } catch {
      // 忽略
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    const sessionId = this.sessionId;
    if (!sessionId) return;
    void fetch(this.options.url, {
      method: 'DELETE',
      headers: { ...(this.options.headers ?? {}), 'Mcp-Session-Id': sessionId },
      signal: AbortSignal.timeout(5_000),
    }).catch(() => undefined);
  }
}

/* ------------------------------------------------------------------ */
/* 客户端：initialize + 工具 / 资源操作                                  */
/* ------------------------------------------------------------------ */

export type McpClientOptions =
  | {
      transport: 'stdio';
      command: string;
      args?: string[];
      env?: Record<string, string>;
      cwd?: string | null;
    }
  | { transport: 'http'; url: string; headers?: Record<string, string> };

export class McpClient {
  private transport: StdioMcpTransport | HttpMcpTransport | null = null;
  private initResult: McpInitResult | null = null;

  async connect(): Promise<McpInitResult> {
    if (this.transport && this.initResult) return this.initResult;
    let transport: StdioMcpTransport | HttpMcpTransport;
    if (this.options.transport === 'stdio') {
      if (!this.options.command || !this.options.command.trim()) {
        throw new McpConnectionError('stdio 类型的 MCP 服务需要填写启动命令');
      }
      const stdio = new StdioMcpTransport({
        command: this.options.command.trim(),
        args: this.options.args ?? [],
        env: this.options.env ?? {},
        cwd: this.options.cwd ?? null,
      });
      stdio.start();
      transport = stdio;
    } else {
      transport = new HttpMcpTransport({ url: this.options.url, headers: this.options.headers ?? {} });
    }
    this.transport = transport;
    try {
      const result = (await transport.request(
        'initialize',
        {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: 'glass-harness', version: HARNESS_VERSION },
        },
        { timeoutMs: 20_000 },
      )) as Record<string, unknown> | null;
      const protocolVersion =
        typeof result?.protocolVersion === 'string' ? result.protocolVersion : MCP_PROTOCOL_VERSION;
      if (transport instanceof HttpMcpTransport) transport.setProtocolVersion(protocolVersion);
      await transport.notify('notifications/initialized', {});
      const info = result?.serverInfo as { name?: string; version?: string } | undefined;
      this.initResult = {
        protocolVersion,
        serverInfo: info && typeof info === 'object' ? { name: info.name, version: info.version } : null,
        capabilities:
          result?.capabilities && typeof result.capabilities === 'object'
            ? (result.capabilities as Record<string, unknown>)
            : {},
        sessionId: transport instanceof HttpMcpTransport ? transport.getSessionId() : null,
      };
      return this.initResult;
    } catch (error) {
      transport.close();
      this.transport = null;
      if (error instanceof McpConnectionError) throw error;
      throw new McpConnectionError(error instanceof Error ? error.message : String(error));
    }
  }

  private requireTransport(): StdioMcpTransport | HttpMcpTransport {
    if (!this.transport || !this.initResult) throw new McpConnectionError('MCP 尚未连接');
    return this.transport;
  }

  async listTools(signal?: AbortSignal): Promise<McpToolInfo[]> {
    const transport = this.requireTransport();
    const tools: McpToolInfo[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < 20; page += 1) {
      const result = (await transport.request(
        'tools/list',
        cursor ? { cursor } : {},
        { timeoutMs: 20_000, signal },
      )) as { tools?: Array<Record<string, unknown>>; nextCursor?: string } | null;
      for (const raw of result?.tools ?? []) {
        const name = typeof raw.name === 'string' ? raw.name : '';
        if (!name || seen.has(name)) continue;
        seen.add(name);
        tools.push({
          name,
          description: typeof raw.description === 'string' ? raw.description : '',
          inputSchema:
            raw.inputSchema && typeof raw.inputSchema === 'object'
              ? (raw.inputSchema as JsonSchema)
              : { type: 'object', properties: {} },
        });
      }
      cursor = typeof result?.nextCursor === 'string' && result.nextCursor ? result.nextCursor : undefined;
      if (!cursor) break;
    }
    return tools;
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    options: RequestOptions = {},
  ): Promise<McpToolCallResult> {
    const transport = this.requireTransport();
    const result = (await transport.request(
      'tools/call',
      { name, arguments: args ?? {} },
      { timeoutMs: options.timeoutMs ?? 120_000, signal: options.signal },
    )) as Record<string, unknown> | null;
    const content = Array.isArray(result?.content)
      ? (result.content as Array<Record<string, unknown>>)
      : [];
    return {
      content,
      structuredContent: result?.structuredContent,
      isError: Boolean(result?.isError),
    };
  }

  async listResources(signal?: AbortSignal): Promise<McpResourceInfo[]> {
    const transport = this.requireTransport();
    const resources: McpResourceInfo[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < 20; page += 1) {
      const result = (await transport.request(
        'resources/list',
        cursor ? { cursor } : {},
        { timeoutMs: 20_000, signal },
      )) as { resources?: Array<Record<string, unknown>>; nextCursor?: string } | null;
      for (const raw of result?.resources ?? []) {
        const uri = typeof raw.uri === 'string' ? raw.uri : '';
        if (!uri || seen.has(uri)) continue;
        seen.add(uri);
        resources.push({
          uri,
          name: typeof raw.name === 'string' ? raw.name : uri,
          description: typeof raw.description === 'string' ? raw.description : '',
          mimeType: typeof raw.mimeType === 'string' ? raw.mimeType : null,
        });
      }
      cursor = typeof result?.nextCursor === 'string' && result.nextCursor ? result.nextCursor : undefined;
      if (!cursor) break;
    }
    return resources;
  }

  async readResource(uri: string, signal?: AbortSignal): Promise<McpResourceContent[]> {
    const transport = this.requireTransport();
    const result = (await transport.request(
      'resources/read',
      { uri },
      { timeoutMs: 30_000, signal },
    )) as { contents?: Array<Record<string, unknown>> } | null;
    return (result?.contents ?? []).map((item) => ({
      uri: typeof item.uri === 'string' ? item.uri : uri,
      mimeType: typeof item.mimeType === 'string' ? item.mimeType : null,
      ...(typeof item.text === 'string' ? { text: item.text } : {}),
      ...(typeof item.blob === 'string' ? { blob: item.blob } : {}),
    }));
  }

  async ping(signal?: AbortSignal): Promise<void> {
    const transport = this.requireTransport();
    await transport.request('ping', undefined, { timeoutMs: 10_000, signal });
  }

  close(): void {
    this.transport?.close();
    this.transport = null;
    this.initResult = null;
  }

  constructor(private readonly options: McpClientOptions) {}
}

/** 把 tools/call 返回的 content 数组压成文本，便于进入模型上下文 */
export function mcpContentToText(content: Array<Record<string, unknown>>): string {
  const parts: string[] = [];
  for (const item of content) {
    const type = String(item.type ?? '');
    if (type === 'text') {
      parts.push(String(item.text ?? ''));
    } else if (type === 'image') {
      parts.push(`[image ${String(item.mimeType ?? 'image')}，${String(item.data ?? '').length} base64 字符]`);
    } else if (type === 'audio') {
      parts.push(`[audio ${String(item.mimeType ?? 'audio')}]`);
    } else if (type === 'resource' && item.resource && typeof item.resource === 'object') {
      const resource = item.resource as Record<string, unknown>;
      const text = typeof resource.text === 'string' ? resource.text : JSON.stringify(resource);
      parts.push(text);
    } else if (type === 'resource_link') {
      parts.push(`[resource ${String(item.uri ?? '')}]`);
    } else {
      parts.push(JSON.stringify(item));
    }
  }
  return parts.join('\n').trim();
}
