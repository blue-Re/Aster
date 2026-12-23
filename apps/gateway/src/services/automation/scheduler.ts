import { getDb } from '../../db.js';
import { logger } from '../../runtime/logger/index.js';
import { runDueAutomations } from './service.js';

let timer: ReturnType<typeof setInterval> | null = null;
let kickoff: ReturnType<typeof setTimeout> | null = null;
let ticking = false;

async function tick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    const executed = await runDueAutomations(getDb());
    if (executed.length > 0) logger.info({ count: executed.length }, 'Automation scheduler executed due jobs');
  } catch (error) {
    logger.warn({ err: error }, 'Automation scheduler tick failed');
  } finally {
    ticking = false;
  }
}

/** 启动定时任务调度器（网关入口调用；测试不会启动） */
export function startAutomationScheduler(intervalMs = 30_000): void {
  if (timer) return;
  timer = setInterval(() => void tick(), intervalMs);
  timer.unref?.();
  kickoff = setTimeout(() => void tick(), 2_000);
  kickoff.unref?.();
}

export function stopAutomationScheduler(): void {
  if (timer) clearInterval(timer);
  if (kickoff) clearTimeout(kickoff);
  timer = null;
  kickoff = null;
}
