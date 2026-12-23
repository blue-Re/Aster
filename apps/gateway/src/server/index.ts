import Koa from 'koa';
import cors from '@koa/cors';
import bodyParser from 'koa-bodyparser';
import { config } from '../config/index.js';
import { errorHandler } from '../middleware/error-handler/index.js';
import { createRouter } from '../router/index.js';

const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i;

export function createServer() {
  const app = new Koa();
  const router = createRouter();

  app.proxy = true;
  app.use(errorHandler);
  app.use(
    cors({
      origin: (ctx) => {
        const origin = ctx.get('Origin');
        // file:// 页面（打包后的桌面端）不带 Origin 或带 "null"
        if (!origin || origin === 'null') return '*';
        if (origin === config.webOrigin || LOCAL_ORIGIN.test(origin)) return origin;
        return '';
      },
      credentials: false,
    }),
  );
  app.use(bodyParser({ jsonLimit: '25mb' }));
  app.use(async (ctx, next) => {
    if (ctx.path === '/') {
      ctx.body = { service: 'agent-harness-gateway', docs: '/api/health' };
      return;
    }
    await next();
  });
  app.use(router.routes());
  app.use(router.allowedMethods());

  return app;
}
