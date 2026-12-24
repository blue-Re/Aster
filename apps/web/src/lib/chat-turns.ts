export type LiveTurnIdentity = { runId?: string; input: string } | null | undefined;

export type PersistedTurnIdentity = {
  input: string;
  assistantTexts: string[];
  run?: { id?: string; status?: string };
};

/**
 * 新会话第一次发送时，路由切换可能先拉取到正在落库的 persisted turn；
 * live 仍在流式展示时隐藏这一条，避免同一个用户输入出现两次。
 */
export function excludeLivePersistedTurn<T extends PersistedTurnIdentity>(
  turns: T[],
  live: LiveTurnIdentity,
): T[] {
  if (!live || turns.length === 0) return turns;
  const last = turns[turns.length - 1];
  const isLivePersistedTurn =
    (Boolean(live.runId) && last.run?.id === live.runId) ||
    (last.run?.status === 'running' && last.input === live.input) ||
    (!live.runId && last.input === live.input && last.assistantTexts.length === 0);
  return isLivePersistedTurn ? turns.slice(0, -1) : turns;
}
