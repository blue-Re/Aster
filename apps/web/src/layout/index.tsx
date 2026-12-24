import { useEffect, useMemo, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { api } from '../api';
import { BrandMark } from '../components/brand-mark';
import { CommandPalette, type PaletteAction } from '../components/command-palette';
import { Icon } from '../components/icons';
import { Onboarding } from '../components/onboarding';
import { localeFor, useI18n, type TranslationKey } from '../lib/i18n';
import { useAppData } from '../state/app';
import { getPref, setPref } from '../state/prefs';
import type { Conversation } from '../types';

type GroupKey = 'pinned' | 'today' | 'yesterday' | 'week' | 'older';

const GROUP_ORDER: GroupKey[] = ['pinned', 'today', 'yesterday', 'week', 'older'];

const GROUP_LABEL_KEYS: Record<GroupKey, TranslationKey> = {
  pinned: 'nav.pinned',
  today: 'nav.today',
  yesterday: 'nav.yesterday',
  week: 'nav.week',
  older: 'nav.older',
};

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

function shortTime(iso: string, locale: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  }
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

export function AppLayout() {
  const { conversations, ready, refreshConversations } = useAppData();
  const { t, lang } = useI18n();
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
  const libraryTab =
    location.pathname === '/library' ? new URLSearchParams(location.search).get('tab') ?? 'knowledge' : '';
  const knowledgeActive = location.pathname === '/library' && libraryTab !== 'memory';
  const memoryActive = location.pathname === '/library' && libraryTab === 'memory';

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
      label: t(GROUP_LABEL_KEYS[key]),
      items: buckets[key],
    }));
  }, [activeConversations, t]);

  const patchConversation = async (id: string, patch: { pinned?: boolean; archived?: boolean; title?: string }) => {
    setActionError('');
    try {
      await api.updateConversation(id, patch);
      await refreshConversations();
      if (patch.archived && id === activeId) navigate('/chat');
    } catch (reason: any) {
      setActionError(reason?.message ?? t('nav.actionFailed'));
    }
  };

  const deleteConversation = async (item: Conversation) => {
    if (!window.confirm(t('nav.deleteConversationConfirm', { title: item.title }))) return;
    setActionError('');
    try {
      await api.deleteConversation(item.id);
      await refreshConversations();
      if (item.id === activeId) navigate('/chat');
    } catch (reason: any) {
      setActionError(reason?.message ?? t('nav.deleteFailed'));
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

  const closeOnboarding = (result?: { agentId: string; modelId: string; prompt?: string }) => {
    setPref('onboarded', '1');
    if (result?.agentId) setPref('defaultAgentId', result.agentId);
    if (result?.modelId) setPref('defaultModelId', result.modelId);
    if (result?.prompt) setPref('onboardingPrompt', result.prompt);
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
    { id: 'new-chat', label: t('nav.newChat'), hint: '⌘⇧O', run: openNewChat },
    { id: 'focus-input', label: t('nav.focusComposer'), run: focusComposer },
    { id: 'search', label: t('nav.searchLabel'), run: focusSearch },
    { id: 'knowledge', label: t('nav.knowledge'), run: () => navigate('/library?tab=knowledge') },
    { id: 'memory', label: t('nav.memory'), run: () => navigate('/library?tab=memory') },
    { id: 'settings', label: t('nav.openSettings'), run: () => navigate('/settings') },
    { id: 'models', label: t('nav.settingsModels'), run: () => navigate('/settings?tab=models') },
    { id: 'agents', label: t('nav.settingsAgents'), run: () => navigate('/settings?tab=agents') },
    { id: 'data', label: t('nav.settingsData'), run: () => navigate('/settings?tab=data') },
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
            {item.agentName ?? t('nav.assistantFallback')} · {shortTime(item.updatedAt, localeFor(lang))}
          </span>
        </button>
        <div className="conv-actions">
          {!item.archived && (
            <button
              className={`icon-btn ${item.pinned ? 'is-on' : ''}`}
              title={item.pinned ? t('nav.unpin') : t('nav.pin')}
              onClick={() => void patchConversation(item.id, { pinned: !item.pinned })}
            >
              <Icon name="pin" size={13} />
            </button>
          )}
          {!item.archived && (
            <button
              className="icon-btn"
              title={t('nav.rename')}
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
            title={item.archived ? t('common.restore') : t('common.archive')}
            onClick={() => void patchConversation(item.id, { archived: !item.archived })}
          >
            <Icon name={item.archived ? 'restore' : 'archive'} size={13} />
          </button>
          <button className="icon-btn danger" title={t('common.delete')} onClick={() => void deleteConversation(item)}>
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
          <BrandMark size={26} />
          <span className="brand-name">Aster</span>
        </div>

        <button className="new-chat-btn" onClick={openNewChat}>
          <Icon name="plus" size={15} />
          <span>{t('nav.newChat')}</span>
        </button>

        <div className="sidebar-search">
          <Icon name="search" size={14} />
          <input
            id="sidebar-search-input"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('nav.search')}
            aria-label={t('nav.searchLabel')}
          />
          {query && (
            <button className="search-clear" onClick={() => setQuery('')} title={t('nav.clearSearch')}>
              <Icon name="close" size={12} />
            </button>
          )}
        </div>

        <div className="conv-list">
          {actionError && <div className="sidebar-error">{actionError}</div>}
          {!ready && <div className="sidebar-empty">{t('nav.loading')}</div>}
          {ready && groups.length === 0 && archivedConversations.length === 0 && (
            <div className="sidebar-empty">
              {query.trim() ? (searching ? t('nav.searching') : t('nav.noMatches')) : t('nav.noConversations')}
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
                <span>{t('nav.archived')}</span>
                <span className="count">{archivedConversations.length}</span>
                <Icon name="chevron" size={12} className={`chevron ${showArchived ? 'open' : ''}`} />
              </button>
              {showArchived && archivedConversations.map(renderItem)}
            </div>
          )}
        </div>

        <nav className="sidebar-footer">
          <Link
            to="/library?tab=knowledge"
            className={`side-link ${knowledgeActive ? 'active' : ''}`}
            aria-current={knowledgeActive ? 'page' : undefined}
          >
            <Icon name="library" size={16} />
            <span>{t('nav.knowledge')}</span>
          </Link>
          <Link
            to="/library?tab=memory"
            className={`side-link ${memoryActive ? 'active' : ''}`}
            aria-current={memoryActive ? 'page' : undefined}
          >
            <Icon name="brain" size={16} />
            <span>{t('nav.memory')}</span>
          </Link>
          <div className="sidebar-footer-sep" aria-hidden="true" />
          <NavLink
            to="/evals"
            className={({ isActive }) => `side-link ${isActive ? 'active' : ''}`}
          >
            <Icon name="beaker" size={16} />
            <span>{t('nav.evals')}</span>
          </NavLink>
          <NavLink
            to="/settings"
            className={({ isActive }) => `side-link ${isActive ? 'active' : ''}`}
          >
            <Icon name="settings" size={16} />
            <span>{t('nav.settings')}</span>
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
