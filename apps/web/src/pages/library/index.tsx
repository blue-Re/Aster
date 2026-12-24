import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../../api';
import { Icon } from '../../components/icons';
import { Select } from '../../components/select';
import { useAppData } from '../../state/app';
import type {
  KnowledgeBase,
  KnowledgeDocument,
  KnowledgeEmbeddingStatus,
  KnowledgeHit,
  MemoryItem,
  MemoryKind,
  Model,
  Workspace,
} from '../../types';

const KIND_LABELS: Record<string, string> = {
  preference: '偏好',
  identity: '身份',
  work_context: '工作上下文',
  instruction: '长期要求',
  fact: '事实',
  note: '笔记',
};

const KIND_OPTIONS: MemoryKind[] = ['preference', 'identity', 'work_context', 'instruction', 'fact', 'note'];

function sourceLabel(item: MemoryItem): string {
  if (item.source === 'conversation') return '对话自动提炼';
  if (item.source === 'manual') return '手动添加';
  return item.source;
}

function KnowledgePanel() {
  const [bases, setBases] = useState<KnowledgeBase[]>([]);
  const [selected, setSelected] = useState('');
  const [documents, setDocuments] = useState<KnowledgeDocument[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const [baseName, setBaseName] = useState('');
  const [docTitle, setDocTitle] = useState('');
  const [docContent, setDocContent] = useState('');

  const [query, setQuery] = useState('');
  const [results, setResults] = useState<KnowledgeHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [embedding, setEmbedding] = useState<KnowledgeEmbeddingStatus | null>(null);
  const [embeddingModels, setEmbeddingModels] = useState<Model[]>([]);
  const [weight, setWeight] = useState(0.5);
  const [savingEmbedding, setSavingEmbedding] = useState(false);
  const [urlInput, setUrlInput] = useState('');
  const [urlBusy, setUrlBusy] = useState(false);

  useEffect(() => {
    api
      .knowledgeEmbeddingSettings()
      .then((status) => {
        setEmbedding(status);
        setWeight(status.weight);
      })
      .catch(() => undefined);
    api
      .models()
      .then((items) => setEmbeddingModels(items.filter((model) => (model.capabilities ?? []).includes('embedding'))))
      .catch(() => setEmbeddingModels([]));
  }, []);

  const loadBases = useCallback(async () => {
    try {
      const data = await api.knowledgeBases();
      setBases(data);
      setSelected((current) => current || data[0]?.id || '');
    } catch (reason: any) {
      setError(reason?.message ?? '加载失败');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadDocuments = useCallback(async (baseId: string) => {
    if (!baseId) {
      setDocuments([]);
      return;
    }
    try {
      setDocuments(await api.knowledgeDocuments(baseId));
    } catch (reason: any) {
      setError(reason?.message ?? '加载文档失败');
    }
  }, []);

  useEffect(() => {
    void loadBases();
  }, [loadBases]);

  useEffect(() => {
    void loadDocuments(selected);
  }, [selected, loadDocuments]);

  const createBase = async (event: FormEvent) => {
    event.preventDefault();
    if (!baseName.trim()) return;
    try {
      const created = await api.createKnowledgeBase({ name: baseName.trim() });
      setBaseName('');
      await loadBases();
      setSelected(created.id);
    } catch (reason: any) {
      setError(reason?.message ?? '创建失败');
    }
  };

  const removeBase = async (base: KnowledgeBase) => {
    if (!window.confirm(`删除知识库「${base.name}」及其全部文档？`)) return;
    try {
      await api.deleteKnowledgeBase(base.id);
      if (selected === base.id) setSelected('');
      await loadBases();
    } catch (reason: any) {
      setError(reason?.message ?? '删除失败');
    }
  };

  const createDoc = async (event: FormEvent) => {
    event.preventDefault();
    if (!selected || !docTitle.trim() || !docContent.trim()) return;
    try {
      await api.createKnowledgeDocument(selected, { title: docTitle.trim(), content: docContent });
      setDocTitle('');
      setDocContent('');
      await loadDocuments(selected);
      await loadBases();
    } catch (reason: any) {
      setError(reason?.message ?? '添加失败');
    }
  };

  const removeDoc = async (doc: KnowledgeDocument) => {
    if (!window.confirm(`删除文档「${doc.title}」？`)) return;
    try {
      await api.deleteKnowledgeDocument(doc.id);
      await loadDocuments(selected);
      await loadBases();
    } catch (reason: any) {
      setError(reason?.message ?? '删除失败');
    }
  };

  const uploadFiles = async (files: FileList | File[]): Promise<void> => {
    if (!selected) {
      setError('请先选择左侧知识库');
      return;
    }
    const list = Array.from(files);
    if (list.length === 0) return;
    setUploading(true);
    setError('');
    let imported = 0;
    for (const file of list) {
      try {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(file);
        });
        const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
        await api.uploadKnowledgeDocument(selected, file.name, base64);
        imported += 1;
      } catch (reason: any) {
        setError(reason?.message ?? `导入 ${file.name} 失败`);
      }
    }
    setUploading(false);
    if (imported > 0) {
      await loadDocuments(selected);
      await loadBases();
    }
  };

  const importFromUrl = async (event: FormEvent) => {
    event.preventDefault();
    if (!selected) {
      setError('请先选择左侧知识库');
      return;
    }
    const url = urlInput.trim();
    if (!url) return;
    setUrlBusy(true);
    setError('');
    try {
      await api.createKnowledgeFromUrl(selected, { url });
      setUrlInput('');
      await loadDocuments(selected);
      await loadBases();
    } catch (reason: any) {
      setError(reason?.message ?? 'URL 导入失败');
    } finally {
      setUrlBusy(false);
    }
  };

  const reindexDoc = async (doc: KnowledgeDocument) => {
    setError('');
    try {
      await api.reindexKnowledgeDocument(doc.id);
      await loadDocuments(selected);
      await loadBases();
    } catch (reason: any) {
      setError(reason?.message ?? '重新索引失败');
    }
  };

  const saveEmbedding = async (modelId: string | null, nextWeight = weight) => {
    setSavingEmbedding(true);
    setError('');
    try {
      const status = await api.setKnowledgeEmbeddingSettings({ modelId, weight: nextWeight });
      setEmbedding(status);
      setWeight(status.weight);
    } catch (reason: any) {
      setError(reason?.message ?? '保存 Embedding 设置失败');
    } finally {
      setSavingEmbedding(false);
    }
  };

  const search = async (event: FormEvent) => {
    event.preventDefault();
    if (!query.trim()) return;
    setSearching(true);
    try {
      const response = await api.searchKnowledge(query.trim(), {
        baseId: selected || undefined,
        weight,
      });
      setResults(response.items);
      if (response.embedding) setEmbedding(response.embedding);
    } catch (reason: any) {
      setError(reason?.message ?? '搜索失败');
    } finally {
      setSearching(false);
    }
  };

  const selectedBase = bases.find((base) => base.id === selected) ?? null;

  return (
    <div className="stack">
      {error && (
        <div className="error-banner">
          <span>{error}</span>
          <button onClick={() => setError('')} title="关闭">
            <Icon name="close" size={14} />
          </button>
        </div>
      )}
      <div className="panel-grid">
        <aside className="panel-card">
          <div className="panel-head">
            <h2 className="panel-title">知识库</h2>
            <span className="count">{bases.length}</span>
          </div>
          <div className="base-list">
            {loading && <div className="empty-state">正在加载…</div>}
            {!loading && bases.length === 0 && <div className="empty-state">还没有知识库</div>}
            {bases.map((base) => (
              <div className={`base-item ${selected === base.id ? 'selected' : ''}`} key={base.id}>
                <button className="base-main" onClick={() => setSelected(base.id)}>
                  <span className="base-name">{base.name}</span>
                  <span className="base-meta">{base.documentCount ?? 0} 篇文档</span>
                </button>
                <button className="base-del" title="删除知识库" onClick={() => void removeBase(base)}>
                  <Icon name="trash" size={13} />
                </button>
              </div>
            ))}
          </div>
          <form className="inline-form" onSubmit={createBase}>
            <input
              value={baseName}
              onChange={(event) => setBaseName(event.target.value)}
              placeholder="新知识库名称"
              aria-label="新知识库名称"
            />
            <button className="btn btn-ghost btn-sm" type="submit">
              创建
            </button>
          </form>
        </aside>

        <div className="stack">
          <section className="panel-card">
            <div className="panel-head">
              <h2 className="panel-title">添加资料</h2>
              <span className="panel-sub">
                {selectedBase ? `添加到「${selectedBase.name}」` : '先选择左侧知识库'}
              </span>
            </div>
            <p className="panel-note">
              你不需要手动切分。资料上传或粘贴后，服务端会自动解析、分段并建立索引，完成后即可直接用于提问。
            </p>
            <div
              className="upload-row"
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                void uploadFiles(event.dataTransfer.files);
              }}
            >
              <label className="btn btn-ghost btn-sm upload-label">
                {uploading ? '正在处理…' : '上传文件（也可拖到这里）'}
                <input
                  type="file"
                  multiple
                  accept=".md,.markdown,.txt,.text,.html,.htm,.json,.csv,.pdf,.docx"
                  onChange={(event) => {
                    if (event.target.files) void uploadFiles(event.target.files);
                    event.target.value = '';
                  }}
                  hidden
                />
              </label>
              <span className="upload-hint">支持 md / txt / html / json / csv / pdf / docx</span>
            </div>
            <form className="inline-form url-import-form" onSubmit={importFromUrl}>
              <input
                value={urlInput}
                onChange={(event) => setUrlInput(event.target.value)}
                placeholder="粘贴网页 URL，导入后自动建立索引…"
                aria-label="导入网页 URL"
              />
              <button className="btn btn-ghost btn-sm" type="submit" disabled={!selected || !urlInput.trim() || urlBusy}>
                {urlBusy ? '正在抓取…' : '导入网页'}
              </button>
            </form>
            <form className="form-stack" onSubmit={createDoc}>
              <input
                value={docTitle}
                onChange={(event) => setDocTitle(event.target.value)}
                placeholder="资料标题"
                aria-label="文档标题"
                required
              />
              <textarea
                value={docContent}
                onChange={(event) => setDocContent(event.target.value)}
                rows={6}
                placeholder="粘贴或输入资料内容，系统会自动整理成可检索的知识片段…"
                aria-label="文档内容"
                required
              />
              <div className="form-actions">
                <button
                  className="btn btn-primary"
                  type="submit"
                  disabled={!selected || !docTitle.trim() || !docContent.trim()}
                >
                  添加到知识库
                </button>
              </div>
            </form>
          </section>

          <section className="panel-card">
            <div className="panel-head">
              <h2 className="panel-title">已添加资料</h2>
              <span className="panel-sub">{documents.length} 篇</span>
            </div>
            {documents.length === 0 ? (
              <div className="empty-state">
                {selected ? '这个知识库还没有资料，先在上方添加一篇。' : '选择一个知识库后查看资料。'}
              </div>
            ) : (
              <div className="doc-list">
                {documents.map((doc) => {
                  const failed = doc.indexStatus === 'failed';
                  const embedded = doc.indexStatus === 'embedded';
                  return (
                    <div className="doc-item" key={doc.id}>
                      <div className="doc-main">
                        <span className="doc-title">{doc.title}</span>
                        <span className={`doc-meta ${failed ? 'danger-text' : ''}`}>
                          {failed
                            ? `索引失败：${doc.indexError || '请稍后重试'}`
                            : `可用于提问 · ${embedded ? '智能检索' : '关键词检索'} · ${doc.chunkCount ?? 0} 个知识片段`}
                          {' · '}
                          {new Date(doc.createdAt).toLocaleDateString()}
                        </span>
                      </div>
                      <span className="doc-actions">
                        {failed ? (
                          <button className="link-btn" onClick={() => void reindexDoc(doc)}>
                            重试处理
                          </button>
                        ) : (
                          <button className="link-btn" onClick={() => void reindexDoc(doc)} title="内容更新或检索异常时重建即可">
                            重建索引
                          </button>
                        )}
                        <button className="link-btn danger" onClick={() => void removeDoc(doc)}>
                          删除
                        </button>
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="panel-card">
            <div className="panel-head">
              <h2 className="panel-title">验证检索</h2>
              <span className="panel-sub">
                {embedding?.configured ? `智能检索已启用 · ${embedding.modelName}` : '关键词检索 · 无需额外配置'}
              </span>
            </div>
            <form className="search-form" onSubmit={search}>
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="输入一个问题，看看 Agent 会找到哪些资料…"
                aria-label="检索测试"
              />
              <button className="btn btn-ghost btn-sm" type="submit" disabled={searching}>
                {searching ? '检索中…' : '验证检索'}
              </button>
            </form>
            <div className="search-results">
              {results.length > 0 ? (
                results.map((result) => (
                  <div className="result-card" key={result.id}>
                    <div className="result-head">
                      <strong>{result.title}</strong>
                      <span className="result-score">{result.mode === 'hybrid' ? '智能检索' : '关键词检索'}</span>
                    </div>
                    <p>{result.content}</p>
                  </div>
                ))
              ) : (
                <div className="empty-state compact">输入问题验证召回结果；这里只用于检查，不影响正常对话。</div>
              )}
            </div>
            <details className="advanced-panel">
              <summary>高级检索设置</summary>
              <p className="panel-note">
                默认的关键词检索已经可用。配置向量模型后会提高同义表达和语义问题的召回率；不知道如何选择时保持默认即可。
              </p>
              <div className="embedding-row">
                <label className="field embedding-field">
                  <span>向量模型（可选）</span>
                  <Select
                    value={embedding?.modelId ?? ''}
                    options={[
                      { value: '', label: '不使用向量（仅关键词检索）' },
                      ...embeddingModels.map((model) => ({ value: model.id, label: `${model.name} · ${model.modelName}` })),
                    ]}
                    onChange={(value) => void saveEmbedding(value || null)}
                    ariaLabel="Embedding 模型"
                    variant="field"
                  />
                </label>
                <label className="weight-field">
                  <span>向量权重 {weight.toFixed(2)}</span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={weight}
                    onChange={(event) => setWeight(Number(event.target.value))}
                    onMouseUp={() => void saveEmbedding(embedding?.modelId ?? null, weight)}
                    onTouchEnd={() => void saveEmbedding(embedding?.modelId ?? null, weight)}
                    disabled={!embedding?.configured || savingEmbedding}
                  />
                </label>
              </div>
              {embeddingModels.length === 0 && (
                <p className="panel-note">
                  还没有声明「向量」能力的模型。需要时可在 设置 → 模型 中添加（例如 Ollama 的 nomic-embed-text）。
                </p>
              )}
            </details>
          </section>
        </div>
      </div>
    </div>
  );
}

function MemoryPanel() {
  const { agents } = useAppData();
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [items, setItems] = useState<MemoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [scope, setScope] = useState('');
  const [duplicates, setDuplicates] = useState<
    Array<{
      similarity: number;
      a: { id: string; key: string; content: string; confidence: number };
      b: { id: string; key: string; content: string; confidence: number };
    }>
  >([]);
  const [dupMessage, setDupMessage] = useState('');

  useEffect(() => {
    api
      .workspaces()
      .then(setWorkspaces)
      .catch(() => setWorkspaces([]));
  }, []);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);

  const [newContent, setNewContent] = useState('');
  const [newKind, setNewKind] = useState<MemoryKind>('fact');
  const [newKey, setNewKey] = useState('');

  const [editingId, setEditingId] = useState('');
  const [editContent, setEditContent] = useState('');
  const [editKind, setEditKind] = useState<MemoryKind>('fact');
  const fileInputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setItems(await api.memory({ scope: scope || undefined, includeArchived }));
      api
        .memoryDuplicates(scope || undefined)
        .then(setDuplicates)
        .catch(() => setDuplicates([]));
    } catch (reason: any) {
      setError(reason?.message ?? '记忆加载失败');
    } finally {
      setLoading(false);
    }
  }, [scope, includeArchived]);

  const cleanupDuplicates = async (): Promise<void> => {
    try {
      const result = await api.cleanupMemoryDuplicates(scope || undefined);
      setDupMessage(`已归档 ${result.archived} 条重复记忆（${result.groups} 组）`);
      await load();
    } catch (reason: any) {
      setError(reason?.message ?? '清理重复失败');
    }
  };

  const scopeOptions = [
    { value: '', label: '全局（default）· 全部范围' },
    { value: 'default', label: '全局（default）' },
    ...workspaces.map((workspace) => ({ value: `workspace:${workspace.id}`, label: `工作区 · ${workspace.name}` })),
    ...agents.map((agent) => ({ value: `agent:${agent.id}`, label: `助手 · ${agent.name}` })),
  ];

  useEffect(() => {
    void load();
  }, [load]);

  const exportMemories = async (): Promise<void> => {
    try {
      const data = await api.exportMemories();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'memories.json';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (reason: any) {
      setError(reason?.message ?? '导出记忆失败');
    }
  };

  const importMemoriesFile = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const items = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.items) ? parsed.items : null;
      if (!items) throw new Error('JSON 需要是记忆数组，或包含 items 数组');
      const result = await api.importMemories(items);
      window.alert(`导入完成：新增 ${result.created}，更新 ${result.updated}，跳过 ${result.skipped}`);
      await load();
    } catch (reason: any) {
      setError(reason?.message ?? '导入记忆失败');
    }
  };

  const search = async (event: FormEvent) => {
    event.preventDefault();
    if (!query.trim()) {
      void load();
      return;
    }
    setSearching(true);
    setError('');
    try {
      setItems(await api.memory({ scope: scope || undefined, q: query.trim() }));
    } catch (reason: any) {
      setError(reason?.message ?? '搜索失败');
    } finally {
      setSearching(false);
    }
  };

  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (!newContent.trim()) return;
    setError('');
    try {
      await api.addMemory({
        content: newContent.trim(),
        kind: newKind,
        scope: scope || 'default',
        ...(newKey.trim() ? { key: newKey.trim() } : {}),
      });
      setNewContent('');
      setNewKey('');
      await load();
    } catch (reason: any) {
      setError(reason?.message ?? '添加失败');
    }
  };

  const startEdit = (item: MemoryItem) => {
    setEditingId(item.id);
    setEditContent(item.content);
    setEditKind(item.kind);
  };

  const saveEdit = async (item: MemoryItem) => {
    if (!editContent.trim()) return;
    try {
      await api.updateMemory(item.id, { content: editContent.trim(), kind: editKind });
      setEditingId('');
      await load();
    } catch (reason: any) {
      setError(reason?.message ?? '保存失败');
    }
  };

  const toggleStatus = async (item: MemoryItem) => {
    try {
      await api.updateMemory(item.id, { status: item.status === 'active' ? 'archived' : 'active' });
      await load();
    } catch (reason: any) {
      setError(reason?.message ?? '更新失败');
    }
  };

  const remove = async (item: MemoryItem) => {
    if (!window.confirm(`删除这条记忆？\n「${item.content.slice(0, 40)}」`)) return;
    try {
      await api.deleteMemory(item.id);
      await load();
    } catch (reason: any) {
      setError(reason?.message ?? '删除失败');
    }
  };

  return (
    <div className="stack">
      {error && (
        <div className="error-banner">
          <span>{error}</span>
          <button onClick={() => setError('')} title="关闭">
            <Icon name="close" size={14} />
          </button>
        </div>
      )}

      <section className="panel-card">
        <div className="panel-head">
          <h2 className="panel-title">长期记忆</h2>
          <div className="panel-actions">
            <span className="panel-sub">自动提炼 · 当前 {items.length} 条</span>
            <button className="btn btn-ghost btn-sm" onClick={() => void exportMemories()}>
              导出
            </button>
            <button className="btn btn-ghost btn-sm" onClick={() => fileInputRef.current?.click()}>
              导入
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              hidden
              onChange={(event) => void importMemoriesFile(event)}
            />
          </div>
        </div>
        <div className="memory-toolbar">
          <div className="memory-scope-filter">
            <Select
              value={scope}
              options={scopeOptions}
              onChange={setScope}
              ariaLabel="按范围筛选记忆"
              variant="field"
              size="sm"
            />
          </div>
          <form className="search-form" onSubmit={search}>
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索记忆（支持中文）…"
              aria-label="搜索记忆"
            />
            <button className="btn btn-ghost btn-sm" type="submit" disabled={searching}>
              {searching ? '搜索中…' : '搜索'}
            </button>
          </form>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={includeArchived}
              onChange={(event) => setIncludeArchived(event.target.checked)}
            />
            显示已归档
          </label>
        </div>

        <details className="collapse-form">
          <summary>＋ 手动添加一条记忆</summary>
          <form className="form-stack" onSubmit={add}>
            <textarea
              value={newContent}
              onChange={(event) => setNewContent(event.target.value)}
              rows={3}
              placeholder="例如：我偏好用中文回答，代码修改后要给出验证结果"
              aria-label="记忆内容"
            />
            <div className="form-row">
              <label className="field">
                <span>类型</span>
                <Select
                  value={newKind}
                  options={KIND_OPTIONS.map((kind) => ({ value: kind, label: KIND_LABELS[kind] }))}
                  onChange={(value) => setNewKind(value as MemoryKind)}
                  ariaLabel="记忆类型"
                  variant="field"
                />
              </label>
              <label className="field">
                <span>范围（存入哪个作用域）</span>
                <Select
                  value={scope}
                  options={scopeOptions}
                  onChange={setScope}
                  ariaLabel="记忆范围"
                  variant="field"
                />
              </label>
              <label className="field">
                <span>Key（可选）</span>
                <input value={newKey} onChange={(event) => setNewKey(event.target.value)} placeholder="留空自动生成" />
              </label>
            </div>
            <div className="form-actions">
              <button className="btn btn-primary" type="submit" disabled={!newContent.trim()}>
                保存记忆
              </button>
            </div>
          </form>
        </details>
      </section>

      <section className="panel-card">
        <div className="panel-head">
          <h2 className="panel-title">已保存</h2>
          <button className="link-btn" onClick={() => void load()} disabled={loading}>
            {loading ? '刷新中…' : '刷新'}
          </button>
        </div>
        {duplicates.length > 0 && (
          <div className="duplicate-bar">
            <span>发现 {duplicates.length} 组相似记忆（Jaccard ≥ 0.78）</span>
            <button className="btn btn-ghost btn-sm" onClick={() => void cleanupDuplicates()}>
              一键清理重复（归档较旧）
            </button>
          </div>
        )}
        {dupMessage && <div className="test-result ok">{dupMessage}</div>}
        {loading && items.length === 0 ? (
          <div className="empty-state">正在加载记忆…</div>
        ) : items.length === 0 ? (
          <div className="empty-state">
            还没有长期记忆。在对话中说「记住我偏好……」或在上方手动添加。
          </div>
        ) : (
          <div className="memory-list">
            {items.map((item) => (
              <article
                className={`memory-item ${item.status === 'archived' ? 'is-archived' : ''}`}
                key={item.id}
              >
                <div className="memory-head">
                  <span className={`memory-kind kind-${item.kind}`}>
                    {KIND_LABELS[item.kind] ?? item.kind}
                  </span>
                  <strong className="memory-key">{item.key}</strong>
                  <span className="memory-grow" />
                  <div className="memory-actions">
                    {item.status === 'active' && (
                      <button className="link-btn" onClick={() => startEdit(item)}>
                        编辑
                      </button>
                    )}
                    <button className="link-btn" onClick={() => void toggleStatus(item)}>
                      {item.status === 'active' ? '归档' : '恢复'}
                    </button>
                    <button className="link-btn danger" onClick={() => void remove(item)}>
                      删除
                    </button>
                  </div>
                </div>
                {editingId === item.id ? (
                  <div className="memory-edit">
                    <textarea
                      value={editContent}
                      onChange={(event) => setEditContent(event.target.value)}
                      rows={3}
                    />
                    <div className="memory-edit-actions">
                      <Select
                        value={editKind}
                        options={KIND_OPTIONS.map((kind) => ({ value: kind, label: KIND_LABELS[kind] }))}
                        onChange={(value) => setEditKind(value as MemoryKind)}
                        ariaLabel="记忆类型"
                        variant="field"
                        size="sm"
                      />
                      <button className="btn btn-primary btn-sm" onClick={() => void saveEdit(item)}>
                        保存
                      </button>
                      <button className="btn btn-ghost btn-sm" onClick={() => setEditingId('')}>
                        取消
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="memory-content">{item.content}</p>
                )}
                <div className="memory-meta">
                  {sourceLabel(item)} · 置信度 {Math.round(item.confidence * 100)}% · 使用 {item.useCount} 次
                  {item.lastUsedAt
                    ? ` · 最近使用 ${new Date(item.lastUsedAt).toLocaleDateString()}`
                    : ''}{' '}
                  · 更新于 {new Date(item.updatedAt).toLocaleString([], { hour12: false })}
                  {typeof item.metadata?.conversationId === 'string' && item.metadata.conversationId ? (
                    <>
                      {' · '}
                      <Link className="link-inline" to={`/chat/${String(item.metadata.conversationId)}`}>
                        查看来源对话
                      </Link>
                    </>
                  ) : null}
                  {item.status === 'archived' ? ' · 已归档' : ''}
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

export function LibraryPage() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'memory' ? 'memory' : 'knowledge';
  return (
    <div className="page">
      <div className="page-inner">
        <header className="page-header">
          <div>
            <h1 className="page-title">知识与记忆</h1>
            <p className="page-desc">集中管理知识库与长期记忆；Agent 会在对话时按需检索，并在回答中说明引用来源。</p>
          </div>
        </header>
        <div className="tabs" role="tablist">
          <button
            className={`tab ${tab === 'knowledge' ? 'active' : ''}`}
            role="tab"
            aria-selected={tab === 'knowledge'}
            onClick={() => setParams({ tab: 'knowledge' }, { replace: true })}
          >
            <Icon name="library" size={14} />
            知识库
          </button>
          <button
            className={`tab ${tab === 'memory' ? 'active' : ''}`}
            role="tab"
            aria-selected={tab === 'memory'}
            onClick={() => setParams({ tab: 'memory' }, { replace: true })}
          >
            <Icon name="brain" size={14} />
            记忆
          </button>
        </div>
        {tab === 'memory' ? <MemoryPanel /> : <KnowledgePanel />}
      </div>
    </div>
  );
}
