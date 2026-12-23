import { useEffect, useState } from 'react';
import { api } from '../api';
import { Icon } from './icons';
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
      setError(reason?.message ?? '读取目录失败');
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
      setError(reason?.message ?? '无法使用该目录');
    }
  };

  const removeRecent = async (workspace: Workspace): Promise<void> => {
    try {
      if (workspace.id === currentWorkspaceId) await onSelect(null);
      await api.deleteWorkspace(workspace.id);
      onWorkspacesChanged();
    } catch (reason: any) {
      setError(reason?.message ?? '移除失败');
    }
  };

  return (
    <div
      className="modal-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="modal-card workspace-modal" role="dialog" aria-label="选择工作区">
        <div className="modal-head">
          <h2>选择工作区</h2>
          <button className="icon-btn" onClick={onClose} title="关闭">
            <Icon name="close" size={14} />
          </button>
        </div>
        <p className="modal-desc">
          给 Agent 一个本地目录：它可以读写文件、运行命令；所有改动都会记录，可一键回滚。
        </p>

        {workspaces.length > 0 && (
          <div className="recent-workspaces">
            <div className="field-label">最近使用</div>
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
                  title="从列表移除"
                  onClick={() => void removeRecent(workspace)}
                >
                  <Icon name="trash" size={13} />
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="ws-browser">
          <div className="field-label">浏览目录</div>
          <div className="ws-path-row">
            <input
              value={pathInput}
              onChange={(event) => setPathInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void load(pathInput);
              }}
              placeholder="/Users/you/projects"
              aria-label="目录路径"
            />
            <button className="btn btn-ghost btn-sm" onClick={() => void load(pathInput)}>
              打开
            </button>
          </div>
          <div className="ws-dir-list">
            {loading ? (
              <div className="empty-state compact">读取中…</div>
            ) : entries.length === 0 ? (
              <div className="empty-state compact">没有子目录</div>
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
              不使用工作区
            </button>
          )}
          {parent && (
            <button className="btn btn-ghost btn-sm" onClick={() => void load(parent)}>
              上一级
            </button>
          )}
          <span className="grow" />
          <button className="btn btn-ghost" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" onClick={() => void chooseCurrent()}>
            选择此目录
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
      setError(reason?.message ?? '加载工作区失败');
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
      setError(reason?.message ?? '读取文件失败');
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
        <button className="icon-btn" onClick={onClose} title="关闭文件面板">
          <Icon name="close" size={14} />
        </button>
      </div>
      {git?.isRepo && (
        <div className="git-row">
          <span className="git-branch">⎇ {git.branch}</span>
          <span>{git.changedFiles?.length ? `${git.changedFiles.length} 个变更` : '工作区干净'}</span>
          <button
            className="link-btn"
            disabled={worktreeBusy}
            onClick={() => {
              const branch = window.prompt('新工作树的分支名称（留空自动生成）', '');
              if (branch === null) return;
              setWorktreeBusy(true);
              api
                .createWorktree(workspace.id, branch.trim() || undefined)
                .then((created) => onWorktree?.(created))
                .catch((reason: any) => setError(reason?.message ?? '创建 worktree 失败'))
                .finally(() => setWorktreeBusy(false));
            }}
          >
            {worktreeBusy ? '创建中…' : '新建工作树'}
          </button>
        </div>
      )}
      <div className="files-search">
        <Icon name="search" size={13} />
        <input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="过滤文件…" />
      </div>
      {error && <div className="test-result fail files-error">{error}</div>}
      <div className="files-list">
        {loading ? (
          <div className="empty-state">加载中…</div>
        ) : visible.length === 0 ? (
          <div className="empty-state">没有匹配的文件</div>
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
          <div className="empty-state">读取中…</div>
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
                    在文件夹中显示
                  </button>
                )}
                <button className="btn btn-ghost btn-sm" onClick={() => onInsertReference(preview.path)}>
                  引用到输入框
                </button>
              </span>
            </div>
            {preview.binary ? (
              <div className="empty-state">二进制 / 文件过大，无法预览</div>
            ) : (
              <pre>{preview.content}</pre>
            )}
          </>
        ) : (
          <div className="empty-state">点击左侧文件预览</div>
        )}
      </div>
    </aside>
  );
}
