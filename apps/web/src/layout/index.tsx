import { useEffect, useMemo, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { api } from '../api';
import { CommandPalette, type PaletteAction } from '../components/command-palette';
import { Icon } from '../components/icons';
import { Onboarding } from '../components/onboarding';
import { useAppData } from '../state/app';
import { getPref, setPref } from '../state/prefs';
import type { Conversation } from '../types';

type GroupKey = 'pinned' | 'today' | 'yesterday' | 'week' | 'older';

const GROUP_LABELS: Record<GroupKey, string> = {
  pinned: '已置顶',
  today: '今天',
  yesterday: '昨天',
  week: '7 天内',
  older: '更早',
};

const GROUP_ORDER: GroupKey[] = ['pinned', 'today', 'yesterday', 'week', 'older'];

function dayStart(time: number): number {
  const date = new Date(time);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

function groupOf(iso: string): Exclude<GroupKey, 'pinned'> {
  const time = new Date(iso).getTime();
  if (!Number.isFinite(time)) return 'older';
  const diff = dayStart(Date.now()) - dayStart(time);
  if (diff <= 0) return 'today';
  if (diff <= 24 * 60 * 60 * 1000) return 'yesterday';
  if (diff <= 7 * 24 * 60 * 60 * 1000) return 'week';
  return 'older';
}

function shortTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

export function AppLayout() {
  const { conversations, ready, refreshConversations } = useAppData();
  const navigate = useNavigate();
  const location = useLocation();

  const [query, setQuery] = useState('');
  const [searchResults, setSearchResults] = useState<Conversation[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [renamingId, setRenamingId] = useState('');
  const [renameValue, setRenameValue] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [actionError, setActionError] = useState('');
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [onboardingOpen, setOnboardingOpen] = useState(() => getPref('onboarded') !== '1');

  const match = location.pathname.match(/^\/chat\/([^/]+)/);
  const activeId = match?.[1] ?? '';

  // 搜索：标题 + 消息内容（走网关 SQLite LIKE 查询）
  useEffect(() => {
    const keyword = query.trim();
    if (!keyword) {
      setSearchResults(null);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearchResults(null);
    setSearching(true);
    const handle = window.setTimeout(() => {
      api
        .conversations({ includeArchived: true, q: keyword })
        .then((items) => {
          if (!cancelled) setSearchResults(items);
        })
        .catch(() => {
          if (!cancelled) setSearchResults(null);
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
  }, [query, conversations]);

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return conversations;
    if (searchResults) return searchResults;
    return conversations.filter(
      (item) =>
        item.title.toLowerCase().includes(keyword) ||
        (item.agentName ?? '').toLowerCase().includes(keyword),
    );
  }, [conversations, query, searchResults]);

  const activeConversations = useMemo(() => filtered.filter((item) => !item.archived), [filtered]);
  const archivedConversations = useMemo(() => filtered.filter((item) => item.archived), [filtered]);

  const groups = useMemo(() => {
    const buckets: Record<GroupKey, Conversation[]> = {
      pinned: [],
      today: [],
      yesterday: [],
      week: [],
      older: [],
    };
    for (const item of activeConversations) {
      if (item.pinned) buckets.pinned.push(item);
      else buckets[groupOf(item.updatedAt)].push(item);
    }
    return GROUP_ORDER.filter((key) => buckets[key].length > 0).map((key) => ({
      key,
      label: GROUP_LABELS[key],
      items: buckets[key],
    }));
  }, [activeConversations]);

  const patchConversation = async (id: string, patch: { pinned?: boolean; archived?: boolean; title?: string }) => {
    setActionError('');
    try {
      await api.updateConversation(id, patch);
      await refreshConversations();
      if (patch.archived && id === activeId) navigate('/chat');
    } catch (reason: any) {
      setActionError(reason?.message ?? '操作失败');
    }
  };

  const deleteConversation = async (item: Conversation) => {
    if (!window.confirm(`删除对话「${item.title}」及其全部消息？`)) return;
    setActionError('');
    try {
      await api.deleteConversation(item.id);
      await refreshConversations();
      if (item.id === activeId) navigate('/chat');
    } catch (reason: any) {
      setActionError(reason?.message ?? '删除失败');
    }
  };

  const submitRename = async (item: Conversation) => {
    const title = renameValue.trim();
    setRenamingId('');
    if (!title || title === item.title) return;
    await patchConversation(item.id, { title });
  };

  const openNewChat = () => {
    navigate('/chat');
    window.setTimeout(() => document.getElementById('composer-input')?.focus(), 40);
  };

  const focusComposer = () => {
    const element = document.getElementById('composer-input') as HTMLTextAreaElement | null;
    if (element) {
      element.focus();
      return;
    }
    navigate('/chat');
    window.setTimeout(() => document.getElementById('composer-input')?.focus(), 60);
  };

  const focusSearch = () => {
    const element = document.getElementById('sidebar-search-input') as HTMLInputElement | null;
    element?.focus();
  };

  const closeOnboarding = (result?: { agentId: string; modelId: string }) => {
    setPref('onboarded', '1');
    if (result?.agentId) setPref('defaultAgentId', result.agentId);
    if (result?.modelId) setPref('defaultModelId', result.modelId);
    setOnboardingOpen(false);
    if (result) navigate('/chat');
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;
      if (mod && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPaletteOpen((open) => !open);
        return;
      }
      if (mod && event.shiftKey && event.key.toLowerCase() === 'o') {
        event.preventDefault();
        openNewChat();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const paletteActions: PaletteAction[] = [
    { id: 'new-chat', label: '新对话', hint: '⌘⇧O', run: openNewChat },
    { id: 'focus-input', label: '聚焦输入框', run: focusComposer },
    { id: 'search', label: '搜索对话', run: focusSearch },
    { id: 'library', label: '打开 资料', run: () => navigate('/library') },
    { id: 'settings', label: '打开 设置', run: () => navigate('/settings') },
    { id: 'models', label: '设置 · 模型', run: () => navigate('/settings?tab=models') },
    { id: 'agents', label: '设置 · 助手', run: () => navigate('/settings?tab=agents') },
    { id: 'data', label: '设置 · 数据与备份', run: () => navigate('/settings?tab=data') },
  ];

  const renderItem = (item: Conversation) => {
    const active = item.id === activeId;
    if (renamingId === item.id) {
      return (
        <div className={`conv-item ${active ? 'active' : ''}`} key={item.id}>
          <input
            className="conv-rename"
            value={renameValue}
            autoFocus
            onChange={(event) => setRenameValue(event.target.value)}
            onBlur={() => void submitRename(item)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.currentTarget.blur();
              if (event.key === 'Escape') {
                setRenameValue(item.title);
                setRenamingId('');
              }
            }}
          />
        </div>
      );
    }
    return (
      <div className={`conv-item ${active ? 'active' : ''}`} key={item.id}>
        <button className="conv-main" onClick={() => navigate(`/chat/${item.id}`)} title={item.title}>
          <span className="conv-title">{item.title}</span>
          <span className="conv-meta">
            {item.agentName ?? '助手'} · {shortTime(item.updatedAt)}
          </span>
        </button>
        <div className="conv-actions">
          {!item.archived && (
            <button
              className={`icon-btn ${item.pinned ? 'is-on' : ''}`}
              title={item.pinned ? '取消置顶' : '置顶'}
              onClick={() => void patchConversation(item.id, { pinned: !item.pinned })}
            >
              <Icon name="pin" size={13} />
            </button>
          )}
          {!item.archived && (
            <button
              className="icon-btn"
              title="重命名"
              onClick={() => {
                setRenamingId(item.id);
                setRenameValue(item.title);
              }}
            >
              <Icon name="edit" size={13} />
            </button>
          )}
          <button
            className="icon-btn"
            title={item.archived ? '恢复' : '归档'}
            onClick={() => void patchConversation(item.id, { archived: !item.archived })}
          >
            <Icon name={item.archived ? 'restore' : 'archive'} size={13} />
          </button>
          <button className="icon-btn danger" title="删除" onClick={() => void deleteConversation(item)}>
            <Icon name="trash" size={13} />
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="app-shell">
      <div className="window-drag" aria-hidden="true" />
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">GH</div>
          <span className="brand-name">Glass Harness</span>
        </div>

        <button className="new-chat-btn" onClick={openNewChat}>
          <Icon name="plus" size={15} />
          <span>新对话</span>
        </button>

        <div className="sidebar-search">
          <Icon name="search" size={14} />
          <input
            id="sidebar-search-input"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索对话与内容（⌘K）"
            aria-label="搜索对话"
          />
          {query && (
            <button className="search-clear" onClick={() => setQuery('')} title="清空搜索">
              <Icon name="close" size={12} />
            </button>
          )}
        </div>

        <div className="conv-list">
          {actionError && <div className="sidebar-error">{actionError}</div>}
          {!ready && <div className="sidebar-empty">正在加载…</div>}
          {ready && groups.length === 0 && archivedConversations.length === 0 && (
            <div className="sidebar-empty">
              {query.trim() ? (searching ? '正在搜索…' : '没有匹配的对话') : '还没有对话'}
            </div>
          )}
          {groups.map((group) => (
            <div className="conv-group" key={group.key}>
              <div className="conv-group-label">{group.label}</div>
              {group.items.map(renderItem)}
            </div>
          ))}
          {archivedConversations.length > 0 && (
            <div className="conv-group archived-group">
              <button className="archived-toggle" onClick={() => setShowArchived((value) => !value)}>
                <Icon name="archive" size={13} />
                <span>已归档</span>
                <span className="count">{archivedConversations.length}</span>
                <Icon name="chevron" size={12} className={`chevron ${showArchived ? 'open' : ''}`} />
              </button>
              {showArchived && archivedConversations.map(renderItem)}
            </div>
          )}
        </div>

        <nav className="sidebar-footer">
          <NavLink
            to="/library"
            className={({ isActive }) => `side-link ${isActive ? 'active' : ''}`}
          >
            <Icon name="library" size={16} />
            <span>资料</span>
          </NavLink>
          <NavLink
            to="/evals"
            className={({ isActive }) => `side-link ${isActive ? 'active' : ''}`}
          >
            <Icon name="beaker" size={16} />
            <span>评测</span>
          </NavLink>
          <NavLink
            to="/settings"
            className={({ isActive }) => `side-link ${isActive ? 'active' : ''}`}
          >
            <Icon name="settings" size={16} />
            <span>设置</span>
          </NavLink>
        </nav>
      </aside>

      <main className="main-area">
        <Outlet />
      </main>

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} actions={paletteActions} />

      {onboardingOpen && ready && (
        <Onboarding onDone={(result) => closeOnboarding(result)} onSkip={() => closeOnboarding()} />
      )}
    </div>
  );
}
