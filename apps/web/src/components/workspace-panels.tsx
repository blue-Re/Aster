import { useEffect, useState } from 'react';
import { api } from '../api';
import { Icon } from './icons';
import { useI18n } from '../lib/i18n';
import type { Workspace, WorkspaceTreeEntry } from '../types';

export function WorkspaceModal({
  open,
  currentWorkspaceId,
  workspaces,
  onClose,
  onSelect,
  onWorkspacesChanged,
}: {
  open: boolean;
  currentWorkspaceId: string | null;
  workspaces: Workspace[];
  onClose: () => void;
  onSelect: (workspace: Workspace | null) => void | Promise<void>;
  onWorkspacesChanged: () => void;
}) {
  const { t } = useI18n();
  const [browsePath, setBrowsePath] = useState('');
  const [parent, setParent] = useState<string | null>(null);
  const [entries, setEntries] = useState<Array<{ name: string; path: string }>>([]);
  const [pathInput, setPathInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const load = async (target?: string): Promise<void> => {
    setLoading(true);
    setError('');
    try {
      const result = await api.fsList(target);
      setBrowsePath(result.path);
      setPathInput(result.path);
      setParent(result.parent);
      setEntries(result.entries);
    } catch (reason: any) {
      setError(reason?.message ?? t('workspace.readDirFailed'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      setError('');
      void load(undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  const chooseCurrent = async (): Promise<void> => {
    setError('');
    try {
      const workspace = await api.addWorkspace(browsePath);
      onWorkspacesChanged();
      await onSelect(workspace);
      onClose();
    } catch (reason: any) {
      setError(reason?.message ?? t('workspace.cannotUseDir'));
    }
  };

  const removeRecent = async (workspace: Workspace): Promise<void> => {
    try {
      if (workspace.id === currentWorkspaceId) await onSelect(null);
      await api.deleteWorkspace(workspace.id);
      onWorkspacesChanged();
    } catch (reason: any) {
      setError(reason?.message ?? t('workspace.removeFailed'));
    }
  };

  return (
    <div
      className="modal-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="modal-card workspace-modal" role="dialog" aria-label={t('workspace.selectWorkspace')}>
        <div className="modal-head">
          <h2>{t('workspace.selectWorkspace')}</h2>
          <button className="icon-btn" onClick={onClose} title={t('common.close')}>
            <Icon name="close" size={14} />
          </button>
        </div>
        <p className="modal-desc">
          {t('workspace.description')}
        </p>

        {workspaces.length > 0 && (
          <div className="recent-workspaces">
            <div className="field-label">{t('workspace.recent')}</div>
            {workspaces.map((workspace) => (
              <div
                className={`recent-ws ${workspace.id === currentWorkspaceId ? 'current' : ''}`}
                key={workspace.id}
              >
                <button
                  className="recent-ws-main"
                  onClick={() => {
                    void onSelect(workspace);
                    onClose();
                  }}
                >
                  <strong>{workspace.name}</strong>
                  <span className="mono">{workspace.path}</span>
                </button>
                <button
                  className="icon-btn danger"
                  title={t('workspace.removeFromList')}
                  onClick={() => void removeRecent(workspace)}
                >
                  <Icon name="trash" size={13} />
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="ws-browser">
          <div className="field-label">{t('workspace.browse')}</div>
          <div className="ws-path-row">
            <input
              value={pathInput}
              onChange={(event) => setPathInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void load(pathInput);
              }}
              placeholder="/Users/you/projects"
              aria-label={t('workspace.pathLabel')}
            />
            <button className="btn btn-ghost btn-sm" onClick={() => void load(pathInput)}>
              {t('workspace.open')}
            </button>
          </div>
          <div className="ws-dir-list">
            {loading ? (
              <div className="empty-state compact">{t('common.reading')}</div>
            ) : entries.length === 0 ? (
              <div className="empty-state compact">{t('workspace.noSubdirs')}</div>
            ) : (
              entries.map((entry) => (
                <button className="ws-dir-row" key={entry.path} onClick={() => void load(entry.path)}>
                  <span>{entry.name}</span>
                  <Icon name="chevron" size={13} />
                </button>
              ))
            )}
          </div>
        </div>

        {error && <div className="test-result fail">{error}</div>}

        <div className="modal-actions">
          {currentWorkspaceId && (
            <button
              className="btn btn-ghost btn-sm"
              onClick={() => {
                void onSelect(null);
                onClose();
              }}
            >
              {t('workspace.noWorkspace')}
            </button>
          )}
          {parent && (
            <button className="btn btn-ghost btn-sm" onClick={() => void load(parent)}>
              {t('workspace.parent')}
            </button>
          )}
          <span className="grow" />
          <button className="btn btn-ghost" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button className="btn btn-primary" onClick={() => void chooseCurrent()}>
            {t('workspace.selectThisDir')}
          </button>
        </div>
      </div>
    </div>
  );
}

export function FilesPanel({
  workspace,
  onClose,
  onInsertReference,
  onWorktree,
}: {
  workspace: Workspace;
  onClose: () => void;
  onInsertReference: (path: string) => void;
  onWorktree?: (workspace: Workspace) => void;
}) {
  const { t } = useI18n();
  const [entries, setEntries] = useState<WorkspaceTreeEntry[]>([]);
  const [git, setGit] = useState<{ isRepo: boolean; branch?: string; changedFiles?: string[] } | null>(null);
  const [filter, setFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [selectedPath, setSelectedPath] = useState('');
  const [preview, setPreview] = useState<{
    path: string;
    content: string;
    binary: boolean;
    size: number;
    truncated?: boolean;
  } | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [error, setError] = useState('');
  const [worktreeBusy, setWorktreeBusy] = useState(false);

  const load = async (): Promise<void> => {
    setLoading(true);
    setError('');
    try {
      const [tree, gitInfo] = await Promise.all([
        api.workspaceTree(workspace.id),
        api.workspaceGit(workspace.id).catch(() => null),
      ]);
      setEntries(tree.entries);
      setGit(gitInfo);
    } catch (reason: any) {
      setError(reason?.message ?? t('workspace.loadFailed'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setPreview(null);
    setSelectedPath('');
    setFilter('');
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspace.id]);

  const openFile = async (path: string): Promise<void> => {
    setSelectedPath(path);
    setPreviewLoading(true);
    try {
      setPreview(await api.workspaceFile(workspace.id, path));
    } catch (reason: any) {
      setError(reason?.message ?? t('workspace.readFileFailed'));
    } finally {
      setPreviewLoading(false);
    }
  };

  const keyword = filter.trim().toLowerCase();
  const visible = entries
    .filter((entry) => entry.type === 'file' && (!keyword || entry.path.toLowerCase().includes(keyword)))
    .slice(0, 400);

  return (
    <aside className="files-drawer">
      <div className="files-head">
        <div className="files-title">
          <strong>{workspace.name}</strong>
          <span className="mono files-path">{workspace.path}</span>
        </div>
        <button className="icon-btn" onClick={onClose} title={t('workspace.closeFiles')}>
          <Icon name="close" size={14} />
        </button>
      </div>
      {git?.isRepo && (
        <div className="git-row">
          <span className="git-branch">⎇ {git.branch}</span>
          <span>{git.changedFiles?.length ? t('workspace.changes', { count: git.changedFiles.length }) : t('workspace.clean')}</span>
          <button
            className="link-btn"
            disabled={worktreeBusy}
            onClick={() => {
              const branch = window.prompt(t('workspace.newWorktreePrompt'), '');
              if (branch === null) return;
              setWorktreeBusy(true);
              api
                .createWorktree(workspace.id, branch.trim() || undefined)
                .then((created) => onWorktree?.(created))
                .catch((reason: any) => setError(reason?.message ?? t('workspace.createWorktreeFailed')))
                .finally(() => setWorktreeBusy(false));
            }}
          >
            {worktreeBusy ? t('workspace.creating') : t('workspace.newWorktree')}
          </button>
        </div>
      )}
      <div className="files-search">
        <Icon name="search" size={13} />
        <input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder={t('workspace.filterFiles')} />
      </div>
      {error && <div className="test-result fail files-error">{error}</div>}
      <div className="files-list">
        {loading ? (
          <div className="empty-state">{t('common.loading')}</div>
        ) : visible.length === 0 ? (
          <div className="empty-state">{t('workspace.noMatchingFiles')}</div>
        ) : (
          visible.map((entry) => (
            <button
              key={entry.path}
              className={`file-row ${selectedPath === entry.path ? 'active' : ''}`}
              onClick={() => void openFile(entry.path)}
              title={entry.path}
            >
              {entry.path}
            </button>
          ))
        )}
      </div>
      <div className="file-preview">
        {previewLoading ? (
          <div className="empty-state">{t('common.reading')}</div>
        ) : preview ? (
          <>
            <div className="preview-head">
              <span className="mono">{preview.path}</span>
              <span className="preview-actions">
                {window.desktopRuntime?.openPath && (
                  <button
                    className="btn btn-ghost btn-sm"
                    onClick={() => void window.desktopRuntime?.openPath?.(`${workspace.path}/${preview.path}`)}
                  >
                    {t('workspace.showInFolder')}
                  </button>
                )}
                <button className="btn btn-ghost btn-sm" onClick={() => onInsertReference(preview.path)}>
                  {t('workspace.insertReference')}
                </button>
              </span>
            </div>
            {preview.binary ? (
              <div className="empty-state">{t('workspace.binaryTooLarge')}</div>
            ) : (
              <pre>{preview.content}</pre>
            )}
          </>
        ) : (
          <div className="empty-state">{t('workspace.clickFilePreview')}</div>
        )}
      </div>
    </aside>
  );
}
