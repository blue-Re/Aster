/** 活跃运行登记表：runId → 取消控制器。用于 POST /runs/:id/cancel。 */
export const activeRuns = new Map<string, AbortController>();

export function cancelRun(runId: string): boolean {
  const controller = activeRuns.get(runId);
  if (!controller) return false;
  controller.abort();
  return true;
}
