import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, type UploadProgress } from '../../api';
import { Icon } from '../../components/icons';
import { ProgressBar } from '../../components/progress';
import { Select } from '../../components/select';
import { localeFor, useI18n, type TranslationKey } from '../../lib/i18n';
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

const KIND_LABEL_KEYS: Record<string, TranslationKey> = {
  preference: 'memory.kind.preference',
  identity: 'memory.kind.identity',
  work_context: 'memory.kind.workContext',
  instruction: 'memory.kind.instruction',
  fact: 'memory.kind.fact',
  note: 'memory.kind.note',
};

const KIND_OPTIONS: MemoryKind[] = ['preference', 'identity', 'work_context', 'instruction', 'fact', 'note'];

type Translate = (key: TranslationKey, vars?: Record<string, string | number>) => string;

type UploadTaskPhase = 'queued' | 'reading' | 'uploading' | 'processing' | 'done' | 'error';

type UploadTask = {
  id: string;
  name: string;
  size: number;
  progress: number | null;
  phase: UploadTaskPhase;
  error?: string;
};

function kindLabel(kind: string, t: Translate): string {
  const key = KIND_LABEL_KEYS[kind];
  return key ? t(key) : kind;
}

function sourceLabel(item: MemoryItem, t: Translate): string {
  if (item.source === 'conversation') return t('memory.source.conversation');
  if (item.source === 'manual') return t('memory.source.manual');
  return item.source;
}

function uploadTaskStatus(task: UploadTask, t: Translate): string {
  if (task.phase === 'queued') return t('knowledge.uploadPhase.queued');
  if (task.phase === 'reading') return t('knowledge.uploadPhase.reading');
  if (task.phase === 'uploading') {
    return task.progress === null
      ? t('knowledge.uploadPhase.uploading')
      : `${t('knowledge.uploadPhase.uploading')} ${Math.round(task.progress)}%`;
  }
  if (task.phase === 'processing') return t('knowledge.uploadPhase.processing');
  if (task.phase === 'done') return t('knowledge.uploadPhase.done');
  return t('knowledge.uploadPhase.error');
}

function readFileWithProgress(file: File, onProgress: (percent: number) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total);
    };
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('read-failed'));
    reader.readAsDataURL(file);
  });
}

function KnowledgePanel() {
  const { t, lang } = useI18n();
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
  const [uploadTasks, setUploadTasks] = useState<UploadTask[]>([]);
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
      setError(reason?.message ?? t('knowledge.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  const loadDocuments = useCallback(async (baseId: string) => {
    if (!baseId) {
      setDocuments([]);
      return;
    }
    try {
      setDocuments(await api.knowledgeDocuments(baseId));
    } catch (reason: any) {
      setError(reason?.message ?? t('knowledge.docsLoadFailed'));
    }
  }, [t]);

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
      setError(reason?.message ?? t('knowledge.createFailed'));
    }
  };

  const removeBase = async (base: KnowledgeBase) => {
    if (!window.confirm(t('knowledge.deleteBaseConfirm', { name: base.name }))) return;
    try {
      await api.deleteKnowledgeBase(base.id);
      if (selected === base.id) setSelected('');
      await loadBases();
    } catch (reason: any) {
      setError(reason?.message ?? t('knowledge.deleteFailed'));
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
      setError(reason?.message ?? t('knowledge.addFailed'));
    }
  };

  const removeDoc = async (doc: KnowledgeDocument) => {
    if (!window.confirm(t('knowledge.deleteDocConfirm', { title: doc.title }))) return;
    try {
      await api.deleteKnowledgeDocument(doc.id);
      await loadDocuments(selected);
      await loadBases();
    } catch (reason: any) {
      setError(reason?.message ?? t('knowledge.deleteFailed'));
    }
  };

  const uploadFiles = async (files: FileList | File[]): Promise<void> => {
    if (!selected) {
      setError(t('knowledge.selectBaseFirst'));
      return;
    }
    const list = Array.from(files);
    if (list.length === 0) return;
    const baseId = selected;
    const stamp = Date.now();
    const tasks: UploadTask[] = list.map((file, index) => ({
      id: `upload_${stamp}_${index}`,
      name: file.name,
      size: file.size,
      progress: 0,
      phase: index === 0 ? 'reading' : 'queued',
    }));
    const updateTask = (id: string, patch: Partial<UploadTask>) => {
      setUploadTasks((current) =>
        current.map((task) => (task.id === id ? { ...task, ...patch } : task)),
      );
    };
    setUploadTasks(tasks);
    setUploading(true);
    setError('');
    let imported = 0;
    for (let index = 0; index < list.length; index += 1) {
      const file = list[index];
      const task = tasks[index];
      updateTask(task.id, { progress: 0, phase: 'reading' });
      try {
        const dataUrl = await readFileWithProgress(file, (ratio) => {
          updateTask(task.id, { progress: Math.round(ratio * 8), phase: 'reading' });
        });
        const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
        updateTask(task.id, { progress: 8, phase: 'uploading' });
        await api.uploadKnowledgeDocument(baseId, file.name, base64, (progress: UploadProgress) => {
          if (progress.phase === 'processing') {
            updateTask(task.id, { progress: 95, phase: 'processing' });
            return;
          }
          const percent = progress.percent === null ? 8 : 8 + Math.round(progress.percent * 0.87);
          updateTask(task.id, { progress: percent, phase: 'uploading' });
        });
        updateTask(task.id, { progress: 100, phase: 'done' });
        imported += 1;
      } catch (reason: any) {
        const message = reason?.message ?? t('knowledge.importFileFailed', { name: file.name });
        updateTask(task.id, { progress: 100, phase: 'error', error: message });
        setError(message);
      }
    }
    setUploading(false);
    if (imported > 0) {
      await loadDocuments(baseId);
      await loadBases();
    }
  };

  const importFromUrl = async (event: FormEvent) => {
    event.preventDefault();
    if (!selected) {
      setError(t('knowledge.selectBaseFirst'));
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
      setError(reason?.message ?? t('knowledge.urlImportFailed'));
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
      setError(reason?.message ?? t('knowledge.reindexFailed'));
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
      setError(reason?.message ?? t('knowledge.embeddingSaveFailed'));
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
      setError(reason?.message ?? t('knowledge.searchFailed'));
    } finally {
      setSearching(false);
    }
  };

  const selectedBase = bases.find((base) => base.id === selected) ?? null;
  const uploadCompleted = uploadTasks.filter(
    (task) => task.phase === 'done' || task.phase === 'error',
  ).length;
  const uploadActive = uploadTasks.find(
    (task) => task.phase === 'reading' || task.phase === 'uploading' || task.phase === 'processing',
  );
  const uploadHasError = uploadTasks.some((task) => task.phase === 'error');
  const uploadOverall = uploadTasks.length === 0
    ? 0
    : Math.round(
        uploadTasks.reduce(
          (sum, task) =>
            sum + (task.phase === 'done' || task.phase === 'error' ? 100 : task.progress ?? 0),
          0,
        ) / uploadTasks.length,
      );

  return (
    <div className="stack">
      {error && (
        <div className="error-banner">
          <span>{error}</span>
          <button onClick={() => setError('')} title={t('common.close')}>
            <Icon name="close" size={14} />
          </button>
        </div>
      )}
      <div className="panel-grid">
        <aside className="panel-card">
          <div className="panel-head">
            <h2 className="panel-title">{t('knowledge.title')}</h2>
            <span className="count">{bases.length}</span>
          </div>
          <div className="base-list">
            {loading && <div className="empty-state">{t('common.loading')}</div>}
            {!loading && bases.length === 0 && <div className="empty-state">{t('knowledge.noBases')}</div>}
            {bases.map((base) => (
              <div className={`base-item ${selected === base.id ? 'selected' : ''}`} key={base.id}>
                <button className="base-main" onClick={() => setSelected(base.id)}>
                  <span className="base-name">{base.name}</span>
                  <span className="base-meta">{t('knowledge.docCount', { count: base.documentCount ?? 0 })}</span>
                </button>
                <button className="base-del" title={t('knowledge.deleteBase')} onClick={() => void removeBase(base)}>
                  <Icon name="trash" size={13} />
                </button>
              </div>
            ))}
          </div>
          <form className="inline-form" onSubmit={createBase}>
            <input
              value={baseName}
              onChange={(event) => setBaseName(event.target.value)}
              placeholder={t('knowledge.newBasePlaceholder')}
              aria-label={t('knowledge.newBasePlaceholder')}
            />
            <button className="btn btn-ghost btn-sm" type="submit">
              {t('common.create')}
            </button>
          </form>
        </aside>

        <div className="stack">
          <section className="panel-card">
            <div className="panel-head">
              <h2 className="panel-title">{t('knowledge.addMaterials')}</h2>
              <span className="panel-sub">
                {selectedBase ? t('knowledge.addedTo', { name: selectedBase.name }) : t('knowledge.chooseBaseFirst')}
              </span>
            </div>
            <p className="panel-note">
              {t('knowledge.autoChunkNote')}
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
                {uploading ? t('knowledge.processing') : t('knowledge.upload')}
                <input
                  type="file"
                  multiple
                  accept=".md,.markdown,.txt,.text,.html,.htm,.json,.csv,.pdf,.docx"
                  disabled={uploading}
                  onChange={(event) => {
                    if (event.target.files) void uploadFiles(event.target.files);
                    event.target.value = '';
                  }}
                  hidden
                />
              </label>
              <span className="upload-hint">{t('knowledge.uploadHint')}</span>
            </div>
            {uploadTasks.length > 0 && (
              <div className={`upload-progress-panel${uploadHasError ? ' has-error' : ''}`}>
                <div className="upload-progress-head">
                  <strong>
                    {uploading
                      ? t('knowledge.uploadProgressTitle', {
                          done: uploadCompleted,
                          total: uploadTasks.length,
                        })
                      : uploadHasError
                        ? t('knowledge.uploadProgressPartial')
                        : t('knowledge.uploadProgressComplete')}
                  </strong>
                  {!uploading && (
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => setUploadTasks([])}
                      title={t('common.close')}
                      aria-label={t('common.close')}
                    >
                      <Icon name="close" size={12} />
                    </button>
                  )}
                </div>
                <ProgressBar
                  value={uploadOverall}
                  indeterminate={Boolean(uploadActive && uploadActive.phase === 'processing')}
                  tone={uploadHasError ? 'danger' : uploading ? 'accent' : 'success'}
                  detail={
                    uploadActive
                      ? `${uploadActive.name} · ${uploadTaskStatus(uploadActive, t)}`
                      : `${uploadOverall}%`
                  }
                />
                {uploadTasks.length > 1 && (
                  <div className="upload-task-list">
                    {uploadTasks.map((task) => (
                      <div className={`upload-task-row phase-${task.phase}`} key={task.id}>
                        <span className="upload-task-name" title={task.name}>{task.name}</span>
                        <span className="upload-task-status">{uploadTaskStatus(task, t)}</span>
                        <div className="upload-task-bar">
                          <ProgressBar
                            compact
                            value={task.progress}
                            indeterminate={task.phase === 'processing'}
                            tone={
                              task.phase === 'error'
                                ? 'danger'
                                : task.phase === 'done'
                                  ? 'success'
                                  : 'accent'
                            }
                          />
                        </div>
                        {task.error && <span className="upload-task-error">{task.error}</span>}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
            <form className="inline-form url-import-form" onSubmit={importFromUrl}>
              <input
                value={urlInput}
                onChange={(event) => setUrlInput(event.target.value)}
                placeholder={t('knowledge.urlPlaceholder')}
                aria-label={t('knowledge.urlLabel')}
              />
              <button className="btn btn-ghost btn-sm" type="submit" disabled={!selected || !urlInput.trim() || urlBusy}>
                {urlBusy ? t('knowledge.fetching') : t('knowledge.importWebpage')}
              </button>
            </form>
            {urlBusy && (
              <div className="url-import-progress">
                <ProgressBar compact indeterminate label={t('knowledge.urlProgress')} />
              </div>
            )}
            <form className="form-stack" onSubmit={createDoc}>
              <input
                value={docTitle}
                onChange={(event) => setDocTitle(event.target.value)}
                placeholder={t('knowledge.docTitlePlaceholder')}
                aria-label={t('knowledge.docTitleLabel')}
                required
              />
              <textarea
                value={docContent}
                onChange={(event) => setDocContent(event.target.value)}
                rows={6}
                placeholder={t('knowledge.docContentPlaceholder')}
                aria-label={t('knowledge.docContentLabel')}
                required
              />
              <div className="form-actions">
                <button
                  className="btn btn-primary"
                  type="submit"
                  disabled={!selected || !docTitle.trim() || !docContent.trim()}
                >
                  {t('knowledge.addToBase')}
                </button>
              </div>
            </form>
          </section>

          <section className="panel-card">
            <div className="panel-head">
              <h2 className="panel-title">{t('knowledge.addedDocs')}</h2>
              <span className="panel-sub">{t('knowledge.docCountShort', { count: documents.length })}</span>
            </div>
            {documents.length === 0 ? (
              <div className="empty-state">
                {selected ? t('knowledge.emptySelected') : t('knowledge.emptyPick')}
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
                            ? t('knowledge.indexFailed', { error: doc.indexError || t('knowledge.retryLater') })
                            : t('knowledge.available', {
                                mode: embedded ? t('knowledge.smartSearch') : t('knowledge.keywordSearch'),
                                count: doc.chunkCount ?? 0,
                              })}
                          {' · '}
                          {new Date(doc.createdAt).toLocaleDateString(localeFor(lang))}
                        </span>
                      </div>
                      <span className="doc-actions">
                        {failed ? (
                          <button className="link-btn" onClick={() => void reindexDoc(doc)}>
                            {t('knowledge.retryProcessing')}
                          </button>
                        ) : (
                          <button className="link-btn" onClick={() => void reindexDoc(doc)} title={t('knowledge.rebuildTitle')}>
                            {t('knowledge.rebuildIndex')}
                          </button>
                        )}
                        <button className="link-btn danger" onClick={() => void removeDoc(doc)}>
                          {t('common.delete')}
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
              <h2 className="panel-title">{t('knowledge.verifyTitle')}</h2>
              <span className="panel-sub">
                {embedding?.configured ? t('knowledge.smartEnabled', { model: embedding.modelName ?? '' }) : t('knowledge.keywordNoConfig')}
              </span>
            </div>
            <form className="search-form" onSubmit={search}>
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t('knowledge.queryPlaceholder')}
                aria-label={t('knowledge.searchLabel')}
              />
              <button className="btn btn-ghost btn-sm" type="submit" disabled={searching}>
                {searching ? t('knowledge.searching') : t('knowledge.verify')}
              </button>
            </form>
            <div className="search-results">
              {results.length > 0 ? (
                results.map((result) => (
                  <div className="result-card" key={result.id}>
                    <div className="result-head">
                      <strong>{result.title}</strong>
                      <span className="result-score">{result.mode === 'hybrid' ? t('knowledge.smartSearch') : t('knowledge.keywordSearch')}</span>
                    </div>
                    <p>{result.content}</p>
                  </div>
                ))
              ) : (
                <div className="empty-state compact">{t('knowledge.verifyEmpty')}</div>
              )}
            </div>
            <details className="advanced-panel">
              <summary>{t('knowledge.advanced')}</summary>
              <p className="panel-note">
                {t('knowledge.advancedNote')}
              </p>
              <div className="embedding-row">
                <label className="field embedding-field">
                  <span>{t('knowledge.vectorModel')}</span>
                  <Select
                    value={embedding?.modelId ?? ''}
                    options={[
                      { value: '', label: t('knowledge.noVector') },
                      ...embeddingModels.map((model) => ({ value: model.id, label: `${model.name} · ${model.modelName}` })),
                    ]}
                    onChange={(value) => void saveEmbedding(value || null)}
                    ariaLabel={t('knowledge.embeddingModelLabel')}
                    variant="field"
                  />
                </label>
                <label className="weight-field">
                  <span>{t('knowledge.vectorWeight', { weight: weight.toFixed(2) })}</span>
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
                  {t('knowledge.noEmbeddingModels')}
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
  const { t, lang } = useI18n();
  const { agents } = useAppData();
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [items, setItems] = useState<MemoryItem[]>([]);
  const [embedding, setEmbedding] = useState<KnowledgeEmbeddingStatus | null>(null);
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
    api
      .knowledgeEmbeddingSettings()
      .then(setEmbedding)
      .catch(() => setEmbedding(null));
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
  const [memoryExportState, setMemoryExportState] = useState<{
    progress: number | null;
    done: boolean;
  } | null>(null);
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
      setError(reason?.message ?? t('memory.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [scope, includeArchived, t]);

  const cleanupDuplicates = async (): Promise<void> => {
    try {
      const result = await api.cleanupMemoryDuplicates(scope || undefined);
      setDupMessage(t('memory.cleanupDone', { archived: result.archived, groups: result.groups }));
      await load();
    } catch (reason: any) {
      setError(reason?.message ?? t('memory.cleanupDuplicatesFailed'));
    }
  };

  const scopeOptions = [
    { value: '', label: t('memory.scope.all') },
    { value: 'default', label: t('memory.scope.default') },
    ...workspaces.map((workspace) => ({
      value: `workspace:${workspace.id}`,
      label: t('memory.scope.workspace', { name: workspace.name }),
    })),
    ...agents.map((agent) => ({
      value: `agent:${agent.id}`,
      label: t('memory.scope.agent', { name: agent.name }),
    })),
  ];

  useEffect(() => {
    void load();
  }, [load]);

  const exportMemories = async (): Promise<void> => {
    if (memoryExportState && !memoryExportState.done) return;
    setMemoryExportState({ progress: 0, done: false });
    try {
      const data = await api.exportMemories((progress) => {
        setMemoryExportState((current) =>
          current ? { ...current, progress: progress.percent } : current,
        );
      });
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'memories.json';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setMemoryExportState({ progress: 100, done: true });
      window.setTimeout(() => setMemoryExportState(null), 900);
    } catch (reason: any) {
      setMemoryExportState(null);
      setError(reason?.message ?? t('memory.exportFailed'));
    }
  };

  const importMemoriesFile = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const items = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.items) ? parsed.items : null;
      if (!items) throw new Error(t('memory.invalidImport'));
      const result = await api.importMemories(items);
      window.alert(t('memory.importDone', { created: result.created, updated: result.updated, skipped: result.skipped }));
      await load();
    } catch (reason: any) {
      setError(reason?.message ?? t('memory.importFailed'));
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
      setError(reason?.message ?? t('memory.searchFailed'));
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
      setError(reason?.message ?? t('memory.addFailed'));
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
      setError(reason?.message ?? t('memory.saveFailed'));
    }
  };

  const toggleStatus = async (item: MemoryItem) => {
    try {
      await api.updateMemory(item.id, { status: item.status === 'active' ? 'archived' : 'active' });
      await load();
    } catch (reason: any) {
      setError(reason?.message ?? t('memory.updateFailed'));
    }
  };

  const remove = async (item: MemoryItem) => {
    if (!window.confirm(t('memory.deleteConfirm', { content: item.content.slice(0, 40) }))) return;
    try {
      await api.deleteMemory(item.id);
      await load();
    } catch (reason: any) {
      setError(reason?.message ?? t('memory.deleteFailed'));
    }
  };

  return (
    <div className="stack">
      {error && (
        <div className="error-banner">
          <span>{error}</span>
          <button onClick={() => setError('')} title={t('common.close')}>
            <Icon name="close" size={14} />
          </button>
        </div>
      )}

      <section className="panel-card">
        <div className="panel-head">
          <h2 className="panel-title">{t('memory.title')}</h2>
          <span className="panel-sub">{t('memory.autoCount', { count: items.length })}</span>
        </div>
        <p className="panel-note memory-auto-note">{t('memory.autoNote')}</p>
        <p className="panel-note memory-language-note">
          {embedding?.configured
            ? t('memory.semanticEnabled', { model: embedding.modelName ?? '' })
            : t('memory.semanticHint')}
        </p>
        {memoryExportState && (
          <div className="memory-export-progress">
            <ProgressBar
              compact
              value={memoryExportState.progress}
              indeterminate={!memoryExportState.done && memoryExportState.progress === null}
              tone={memoryExportState.done ? 'success' : 'accent'}
              label={memoryExportState.done ? t('memory.exportDone') : t('memory.exporting')}
              detail={memoryExportState.progress !== null ? `${memoryExportState.progress}%` : undefined}
            />
          </div>
        )}
        <div className="memory-toolbar">
          <div className="memory-scope-filter">
            <Select
              value={scope}
              options={scopeOptions}
              onChange={setScope}
              ariaLabel={t('memory.filterScopeLabel')}
              variant="field"
              size="sm"
            />
          </div>
          <form className="search-form" onSubmit={search}>
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('memory.searchPlaceholder')}
              aria-label={t('memory.searchLabel')}
            />
            <button className="btn btn-ghost btn-sm" type="submit" disabled={searching}>
              {searching ? t('common.searching') : t('common.search')}
            </button>
          </form>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={includeArchived}
              onChange={(event) => setIncludeArchived(event.target.checked)}
            />
            {t('memory.showArchived')}
          </label>
        </div>

        <details className="collapse-form">
          <summary>{t('memory.manualAdd')}</summary>
          <div className="form-actions memory-manage-actions">
            <button
              className="btn btn-ghost btn-sm"
              type="button"
              onClick={() => void exportMemories()}
              disabled={Boolean(memoryExportState && !memoryExportState.done)}
            >
              {memoryExportState && !memoryExportState.done
                ? t('memory.exporting')
                : t('common.export')}
            </button>
            <button
              className="btn btn-ghost btn-sm"
              type="button"
              onClick={() => fileInputRef.current?.click()}
            >
              {t('common.import')}
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              hidden
              onChange={(event) => void importMemoriesFile(event)}
            />
          </div>
          <form className="form-stack" onSubmit={add}>
            <textarea
              value={newContent}
              onChange={(event) => setNewContent(event.target.value)}
              rows={3}
              placeholder={t('memory.newPlaceholder')}
              aria-label={t('memory.newLabel')}
            />
            <div className="form-row">
              <label className="field">
                <span>{t('memory.type')}</span>
                <Select
                  value={newKind}
                  options={KIND_OPTIONS.map((kind) => ({ value: kind, label: kindLabel(kind, t) }))}
                  onChange={(value) => setNewKind(value as MemoryKind)}
                  ariaLabel={t('memory.typeLabel')}
                  variant="field"
                />
              </label>
              <label className="field">
                <span>{t('memory.scopeLabel')}</span>
                <Select
                  value={scope}
                  options={scopeOptions}
                  onChange={setScope}
                  ariaLabel={t('memory.scopeAria')}
                  variant="field"
                />
              </label>
              <label className="field">
                <span>{t('memory.keyOptional')}</span>
                <input value={newKey} onChange={(event) => setNewKey(event.target.value)} placeholder={t('memory.keyPlaceholder')} />
              </label>
            </div>
            <div className="form-actions">
              <button className="btn btn-primary" type="submit" disabled={!newContent.trim()}>
                {t('memory.save')}
              </button>
            </div>
          </form>
        </details>
      </section>

      <section className="panel-card">
        <div className="panel-head">
          <h2 className="panel-title">{t('memory.savedTitle')}</h2>
          <button className="link-btn" onClick={() => void load()} disabled={loading}>
            {loading ? t('common.refreshing') : t('common.refresh')}
          </button>
        </div>
        {duplicates.length > 0 && (
          <div className="duplicate-bar">
            <span>{t('memory.duplicates', { count: duplicates.length })}</span>
            <button className="btn btn-ghost btn-sm" onClick={() => void cleanupDuplicates()}>
              {t('memory.cleanup')}
            </button>
          </div>
        )}
        {dupMessage && <div className="test-result ok">{dupMessage}</div>}
        {loading && items.length === 0 ? (
          <div className="empty-state">{t('memory.loading')}</div>
        ) : items.length === 0 ? (
          <div className="empty-state">
            {t('memory.empty')}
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
                    {kindLabel(item.kind, t)}
                  </span>
                  <strong className="memory-key">{item.key}</strong>
                  <span className="memory-grow" />
                  <div className="memory-actions">
                    {item.status === 'active' && (
                      <button className="link-btn" onClick={() => startEdit(item)}>
                        {t('common.edit')}
                      </button>
                    )}
                    <button className="link-btn" onClick={() => void toggleStatus(item)}>
                      {item.status === 'active' ? t('common.archive') : t('common.restore')}
                    </button>
                    <button className="link-btn danger" onClick={() => void remove(item)}>
                      {t('common.delete')}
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
                        options={KIND_OPTIONS.map((kind) => ({ value: kind, label: kindLabel(kind, t) }))}
                        onChange={(value) => setEditKind(value as MemoryKind)}
                        ariaLabel={t('memory.typeLabel')}
                        variant="field"
                        size="sm"
                      />
                      <button className="btn btn-primary btn-sm" onClick={() => void saveEdit(item)}>
                        {t('common.save')}
                      </button>
                      <button className="btn btn-ghost btn-sm" onClick={() => setEditingId('')}>
                        {t('common.cancel')}
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="memory-content">{item.content}</p>
                )}
                <div className="memory-meta">
                  {sourceLabel(item, t)} · {t('memory.confidence', { value: Math.round(item.confidence * 100) })} · {t('memory.uses', { count: item.useCount })}
                  {item.lastUsedAt
                    ? ` · ${t('memory.lastUsed', { date: new Date(item.lastUsedAt).toLocaleDateString(localeFor(lang)) })}`
                    : ''}{' '}
                  · {t('memory.updatedAt', { date: new Date(item.updatedAt).toLocaleString(localeFor(lang), { hour12: false }) })}
                  {typeof item.metadata?.conversationId === 'string' && item.metadata.conversationId ? (
                    <>
                      {' · '}
                      <Link className="link-inline" to={`/chat/${String(item.metadata.conversationId)}`}>
                        {t('memory.viewSource')}
                      </Link>
                    </>
                  ) : null}
                  {item.status === 'archived' ? ` · ${t('memory.archivedSuffix')}` : ''}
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
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'memory' ? 'memory' : 'knowledge';
  return (
    <div className="page">
      <div className="page-inner">
        <header className="page-header">
          <div>
            <h1 className="page-title">{t('library.title')}</h1>
            <p className="page-desc">{t('library.desc')}</p>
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
            {t('nav.knowledge')}
          </button>
          <button
            className={`tab ${tab === 'memory' ? 'active' : ''}`}
            role="tab"
            aria-selected={tab === 'memory'}
            onClick={() => setParams({ tab: 'memory' }, { replace: true })}
          >
            <Icon name="brain" size={14} />
            {t('nav.memory')}
          </button>
        </div>
        {tab === 'memory' ? <MemoryPanel /> : <KnowledgePanel />}
      </div>
    </div>
  );
}
