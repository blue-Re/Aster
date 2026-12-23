import type { Context } from 'koa';

export type SseWriter = {
  /** 发送一个具名事件（event: <type> + data: <json>） */
  send(event: { type: string } & Record<string, unknown>): void;
  /** 结束响应 */
  end(): void;
  /** 对端是否已断开或响应已结束 */
  readonly closed: boolean;
  /** 在客户端断开时触发回调（响应正常结束后不再触发） */
  onClientClose(callback: () => void): void;
};

/**
 * 建立 SSE 响应。调用后 Koa 不再接管响应，由 writer 直接写 ctx.res。
 */
export function createSseWriter(ctx: Context): SseWriter {
  ctx.respond = false;
  const res = ctx.res;
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();

  let endedByServer = false;
  const write = (chunk: string): void => {
    if (endedByServer || res.writableEnded || res.destroyed) return;
    try {
      res.write(chunk);
    } catch {
      // 连接已断开，忽略写入失败
    }
  };

  const heartbeat = setInterval(() => write(': ping\n\n'), 15_000);
  heartbeat.unref?.();

  return {
    send(event) {
      write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    },
    end() {
      if (endedByServer) return;
      endedByServer = true;
      clearInterval(heartbeat);
      try {
        res.end();
      } catch {
        // 忽略
      }
    },
    get closed() {
      return endedByServer || res.writableEnded || res.destroyed;
    },
    onClientClose(callback) {
      res.on('close', () => {
        if (!endedByServer) callback();
      });
    },
  };
}
