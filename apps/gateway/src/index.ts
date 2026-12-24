import { createServer } from './server/index.js';
import { config } from './config/index.js';
import { logger } from './runtime/logger/index.js';
import { closeDb, getDb } from './db.js';
import { initSecrets, initSecretsBridge } from './runtime/secrets/index.js';
import { McpManager } from './services/mcp/manager.js';
import { startAutomationScheduler, stopAutomationScheduler } from './services/automation/scheduler.js';

// 启动即加载密钥（仅内存）并打开数据库（首次会建表并写入种子数据）
initSecrets();
initSecretsBridge();
getDb();

// 四期：定时任务调度器（ASTER_SCHEDULER=off 可关闭，兼容旧 HARNESS_SCHEDULER）
if ((process.env.ASTER_SCHEDULER ?? process.env.HARNESS_SCHEDULER ?? '').toLowerCase() !== 'off') {
  startAutomationScheduler();
}

const server = createServer().listen(config.gatewayPort, '127.0.0.1', () => {
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : config.gatewayPort;
  logger.info({ port, database: config.databaseFile }, 'Aster Gateway listening');
});

let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'Shutting down');
  stopAutomationScheduler();
  try {
    new McpManager(getDb()).closeAll();
  } catch {
    // 忽略关闭 MCP 连接时的错误
  }
  server.close(() => {
    closeDb();
    process.exit(0);
  });
  // 兜底：5 秒后强制退出
  setTimeout(() => process.exit(0), 5_000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
