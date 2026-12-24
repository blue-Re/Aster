import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { api } from '../api';
import { translate } from '../lib/i18n';
import type { Agent, Conversation, Health, Model, ToolInfo } from '../types';

type AppDataValue = {
  health: Health | null;
  models: Model[];
  agents: Agent[];
  tools: ToolInfo[];
  /** 全部会话（含已归档），由侧栏和对话页共享 */
  conversations: Conversation[];
  ready: boolean;
  error: string;
  refreshHealth: () => Promise<void>;
  refreshModels: () => Promise<void>;
  refreshAgents: () => Promise<void>;
  refreshConversations: () => Promise<void>;
};

const AppDataContext = createContext<AppDataValue | null>(null);

export function AppDataProvider({ children }: { children: ReactNode }) {
  const [health, setHealth] = useState<Health | null>(null);
  const [models, setModels] = useState<Model[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [tools, setTools] = useState<ToolInfo[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');

  const refreshHealth = useCallback(async () => {
    setHealth(await api.health());
  }, []);
  const refreshModels = useCallback(async () => {
    setModels(await api.models());
  }, []);
  const refreshAgents = useCallback(async () => {
    setAgents(await api.agents());
  }, []);
  const refreshConversations = useCallback(async () => {
    setConversations(await api.conversations({ includeArchived: true }));
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [healthData, modelData, agentData, toolData, conversationData] = await Promise.all([
          api.health(),
          api.models(),
          api.agents(),
          api.tools(),
          api.conversations({ includeArchived: true }),
        ]);
        if (cancelled) return;
        setHealth(healthData);
        setModels(modelData);
        setAgents(agentData);
        setTools(toolData);
        setConversations(conversationData);
      } catch (reason: any) {
        if (!cancelled) setError(reason?.message ?? translate('app.gatewayConnectFailed'));
      } finally {
        if (!cancelled) setReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const value = useMemo<AppDataValue>(
    () => ({
      health,
      models,
      agents,
      tools,
      conversations,
      ready,
      error,
      refreshHealth,
      refreshModels,
      refreshAgents,
      refreshConversations,
    }),
    [
      health,
      models,
      agents,
      tools,
      conversations,
      ready,
      error,
      refreshHealth,
      refreshModels,
      refreshAgents,
      refreshConversations,
    ],
  );

  return <AppDataContext.Provider value={value}>{children}</AppDataContext.Provider>;
}

export function useAppData(): AppDataValue {
  const value = useContext(AppDataContext);
  if (!value) throw new Error('useAppData must be used inside AppDataProvider');
  return value;
}
