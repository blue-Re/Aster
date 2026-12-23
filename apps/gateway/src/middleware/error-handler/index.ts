import type { Next, ParameterizedContext } from 'koa';
import { logger } from '../../runtime/logger/index.js';

export async function errorHandler(ctx: ParameterizedContext, next: Next) {
  try {
    await next();
  } catch (error) {
    const status = (error as any)?.status ?? (error as any)?.statusCode ?? 500;
    const message = error instanceof Error ? error.message : 'Internal Server Error';
    if (status >= 500) logger.error({ err: error, path: ctx.path }, 'Unhandled API error');
    ctx.status = status;
    ctx.body = { error: message };
  }
}
