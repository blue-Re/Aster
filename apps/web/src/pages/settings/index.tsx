import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../../api';
import { Icon } from '../../components/icons';
import { Select } from '../../components/select';
import { joinList, localeFor, useI18n, type TranslationKey } from '../../lib/i18n';
import {
  DEFAULT_REASONING_LEVELS,
  normalizeModelCapabilities,
  normalizeReasoningLevels,
  REASONING_LEVEL_ORDER,
} from '../../lib/models';
import { PROVIDER_PRESETS } from '../../lib/providers';
import { deleteModelSecret, listModelSecretIds, saveModelSecret } from '../../lib/secrets';
import { useAppData } from '../../state/app';
import type {
  Agent,
  DiagnosticsOverview,
  DiscoveredModel,
  Model,
  ModelCapability,
  ReasoningLevel,
} from '../../types';
import { AutomationPanel } from './automation-panel';
import { ExtensionsPanel } from './extensions-panel';
import { GeneralPanel } from './general-panel';

/* ------------------------------------------------------------------ */
/* 模型                                                                */
/* ------------------------------------------------------------------ */

type Capability = ModelCapability;

const CAPABILITY_KEYS: Record<Capability, TranslationKey> = {
  tools: 'settings.models.cap.tools',
  vision: 'settings.models.cap.vision',
  reasoning: 'settings.models.cap.reasoning',
  embedding: 'settings.models.cap.embedding',
};

const CAPABILITY_HINT_KEYS: Record<Capability, TranslationKey> = {
  tools: 'settings.models.cap.toolsHint',
  vision: 'settings.models.cap.visionHint',
  reasoning: 'settings.models.cap.reasoningHint',
  embedding: 'settings.models.cap.embeddingHint',
};

const CAPABILITIES: Capability[] = ['tools', 'vision', 'reasoning', 'embedding'];

const REASONING_LEVEL_KEYS: Record<ReasoningLevel, TranslationKey> = {
  none: 'chat.reasoning.short.none',
  on: 'chat.reasoning.short.on',
  low: 'chat.reasoning.short.low',
  medium: 'chat.reasoning.short.medium',
  high: 'chat.reasoning.short.high',
};

type ModelForm = {
  name: string;
  providerType: 'openai_compatible' | 'mock';
  modelName: string;
  baseUrl: string;
  apiKeyEnv: string;
  apiKey: string;
  contextWindow: string;
  maxOutputTokens: string;
  temperature: string;
  description: string;
  capabilities: Capability[];
  reasoningEfforts: ReasoningLevel[];
};

const EMPTY_MODEL_FORM: ModelForm = {
  name: '',
  providerType: 'openai_compatible',
  modelName: '',
  baseUrl: '',
  apiKeyEnv: '',
  apiKey: '',
  contextWindow: '32768',
  maxOutputTokens: '2048',
  temperature: '0.3',
  description: '',
  capabilities: ['tools'],
  reasoningEfforts: [],
};

function modelFormFromModel(model: Model): ModelForm {
  return {
    name: model.name,
    providerType: model.provider,
    modelName: model.modelName,
    baseUrl: model.baseUrl ?? '',
    apiKeyEnv: model.apiKeyEnv ?? '',
    apiKey: '',
    contextWindow: String(model.contextWindow),
    maxOutputTokens: String(model.maxOutputTokens),
    temperature: String(model.temperature),
    description: model.description,
    capabilities: (model.capabilities ?? ['tools']).filter((item): item is Capability =>
      (CAPABILITIES as string[]).includes(item),
    ),
    reasoningEfforts: normalizeReasoningLevels(model.reasoningEfforts),
  };
}

function modelPayloadFromForm(form: ModelForm): Record<string, unknown> {
  return {
    name: form.name.trim(),
    providerType: form.providerType,
    modelName: form.modelName.trim(),
    baseUrl: form.baseUrl.trim() ? form.baseUrl.trim() : null,
    apiKeyEnv: form.apiKeyEnv.trim() ? form.apiKeyEnv.trim() : null,
    contextWindow: Number(form.contextWindow) || 16384,
    maxOutputTokens: Number(form.maxOutputTokens) || 2048,
    temperature: Number.isFinite(Number(form.temperature)) ? Number(form.temperature) : 0.3,
    description: form.description.trim(),
    capabilities: form.capabilities,
    reasoningEfforts: form.reasoningEfforts,
  };
}

function formatBytes(size: number): string {
  if (size >= 1024 * 1024) return `${(size / 1024 / 1024).toFixed(1)} MB`;
  if (size >= 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${size} B`;
}

function ModelsPanel() {
  const { t } = useI18n();
  const { models, ready, refreshModels } = useAppData();
  const [discovered, setDiscovered] = useState<DiscoveredModel[]>([]);
  const [discoverReachable, setDiscoverReachable] = useState<boolean | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState<{ ok: boolean; message: string } | null>(null);
  const [secretIds, setSecretIds] = useState<string[]>([]);

  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState('');
  const [presetId, setPresetId] = useState('deepseek');
  const [form, setForm] = useState<ModelForm>(EMPTY_MODEL_FORM);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [discoveringRemote, setDiscoveringRemote] = useState(false);
  const [remoteModels, setRemoteModels] = useState<string[]>([]);
  const [remoteMessage, setRemoteMessage] = useState('');

  const preset = PROVIDER_PRESETS.find((item) => item.id === presetId) ?? PROVIDER_PRESETS[0];

  useEffect(() => {
    api
      .discoverModels()
      .then((result) => {
        setDiscovered(result.items);
        setDiscoverReachable(result.reachable);
      })
      .catch(() => setDiscoverReachable(false));
    listModelSecretIds()
      .then(setSecretIds)
      .catch(() => setSecretIds([]));
  }, []);

  const reloadSecrets = async () => {
    try {
      setSecretIds(await listModelSecretIds());
    } catch {
      // 忽略
    }
  };

  const openCreate = () => {
    setEditingId('');
    setPresetId('deepseek');
    setTestResult(null);
    setRemoteModels([]);
    setRemoteMessage('');
    setForm({
      ...EMPTY_MODEL_FORM,
      name: t('providers.deepseek.name'),
      baseUrl: 'https://api.deepseek.com/v1',
      apiKeyEnv: 'DEEPSEEK_API_KEY',
    });
    setFormOpen(true);
  };

  const openEdit = (model: Model) => {
    setEditingId(model.id);
    setPresetId('custom');
    setTestResult(null);
    setRemoteModels([]);
    setRemoteMessage('');
    setForm(modelFormFromModel(model));
    setFormOpen(true);
  };

  const choosePreset = (id: string) => {
    setPresetId(id);
    const next = PROVIDER_PRESETS.find((item) => item.id === id);
    if (!next) return;
    setForm((current) => ({
      ...current,
      name:
        current.name.trim() && current.name !== t(preset.labelKey)
          ? current.name
          : next.id === 'custom'
            ? ''
            : t(next.labelKey),
      baseUrl: next.baseUrl,
      apiKeyEnv: next.apiKeyEnv,
    }));
  };

  const pickDiscovered = (item: DiscoveredModel) => {
    const capabilities = normalizeModelCapabilities(item.capabilities);
    const existing = models.find(
      (model) => model.modelName === item.id && (model.baseUrl ?? '').includes('11434'),
    );
    setEditingId(existing?.id ?? '');
    setPresetId('ollama');
    setTestResult(null);
    setForm({
      ...EMPTY_MODEL_FORM,
      name: existing?.name ?? `Ollama · ${item.id}`,
      modelName: item.id,
      baseUrl: existing?.baseUrl ?? 'http://127.0.0.1:11434/v1',
      apiKeyEnv: existing?.apiKeyEnv ?? '',
      apiKey: '',
      contextWindow: item.contextWindow
        ? String(item.contextWindow)
        : existing
          ? String(existing.contextWindow)
          : EMPTY_MODEL_FORM.contextWindow,
      maxOutputTokens: existing ? String(existing.maxOutputTokens) : EMPTY_MODEL_FORM.maxOutputTokens,
      temperature: existing ? String(existing.temperature) : EMPTY_MODEL_FORM.temperature,
      description: existing?.description ?? '',
      capabilities,
      reasoningEfforts: item.reasoningEfforts
        ? normalizeReasoningLevels(item.reasoningEfforts)
        : capabilities.includes('reasoning')
          ? [...DEFAULT_REASONING_LEVELS]
          : [],
    });
    setFormOpen(true);
  };

  const update = (patch: Partial<ModelForm>) => setForm((current) => ({ ...current, ...patch }));

  const toggleCapability = (capability: Capability) => {
    setForm((current) => ({
      ...current,
      capabilities: current.capabilities.includes(capability)
        ? current.capabilities.filter((item) => item !== capability)
        : [...current.capabilities, capability],
      reasoningEfforts:
        capability === 'reasoning' &&
        !current.capabilities.includes('reasoning') &&
        current.reasoningEfforts.length === 0
          ? [...DEFAULT_REASONING_LEVELS]
          : current.reasoningEfforts,
    }));
  };

  const toggleReasoningLevel = (level: ReasoningLevel) => {
    setForm((current) => {
      const selected = current.reasoningEfforts.includes(level);
      return {
        ...current,
        reasoningEfforts: selected
          ? current.reasoningEfforts.filter((item) => item !== level)
          : REASONING_LEVEL_ORDER.filter((item) =>
              item === level || current.reasoningEfforts.includes(item),
            ),
      };
    });
  };

  const runTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const result = await api.testModel({
        providerType: form.providerType,
        modelName: form.modelName.trim(),
        baseUrl: form.baseUrl.trim() || null,
        apiKey: form.apiKey.trim() || undefined,
        apiKeyEnv: form.apiKeyEnv.trim() || undefined,
        modelId: editingId || undefined,
      });
      setTestResult({ ok: result.ok, message: result.message });
    } catch (reason: any) {
      setTestResult({ ok: false, message: reason?.message ?? t('settings.models.testFailed') });
    } finally {
      setTesting(false);
    }
  };

  const testSaved = async (model: Model) => {
    setNotice(null);
    try {
      const result = await api.testModel({
        providerType: model.provider,
        modelName: model.modelName,
        baseUrl: model.baseUrl,
        apiKeyEnv: model.apiKeyEnv,
        modelId: model.id,
      });
      setNotice({ ok: result.ok, message: t('settings.models.testResult', { name: model.name, message: result.message }) });
    } catch (reason: any) {
      setNotice({ ok: false, message: reason?.message ?? t('settings.models.testFailed') });
    }
  };

  const discoverCloud = async () => {
    setDiscoveringRemote(true);
    setRemoteMessage('');
    setRemoteModels([]);
    try {
      const result = await api.discoverRemoteModels({
        baseUrl: form.baseUrl.trim() || null,
        apiKey: form.apiKey.trim() || undefined,
        apiKeyEnv: form.apiKeyEnv.trim() || undefined,
        modelId: editingId || undefined,
      });
      if (result.reachable) {
        setRemoteModels(result.items.map((item) => item.id));
        if (result.items.length === 0) setRemoteMessage(t('settings.models.remoteEmpty'));
      } else {
        setRemoteMessage(result.message ?? t('settings.models.remoteUnavailable'));
      }
    } catch (reason: any) {
      setRemoteMessage(reason?.message ?? t('settings.models.remoteListFailed'));
    } finally {
      setDiscoveringRemote(false);
    }
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    try {
      const saved = editingId
        ? await api.updateModel(editingId, modelPayloadFromForm(form))
        : await api.createModel(modelPayloadFromForm(form));
      if (form.apiKey.trim()) {
        await saveModelSecret(saved.id, form.apiKey.trim());
      }
      await reloadSecrets();
      await refreshModels();
      setFormOpen(false);
      setEditingId('');
      setForm((current) => ({ ...current, apiKey: '' }));
    } catch (reason: any) {
      setError(reason?.message ?? t('settings.models.saveFailed'));
    }
  };

  const remove = async (model: Model) => {
    if (!window.confirm(t('settings.models.deleteConfirm', { name: model.name }))) return;
    setError('');
    try {
      await api.deleteModel(model.id);
      await reloadSecrets();
      await refreshModels();
    } catch (reason: any) {
      setError(reason?.message ?? t('settings.models.deleteFailed'));
    }
  };

  const clearSecret = async (model: Model) => {
    if (!window.confirm(t('settings.models.clearSecretConfirm', { name: model.name }))) return;
    try {
      await deleteModelSecret(model.id);
      await reloadSecrets();
    } catch (reason: any) {
      setError(reason?.message ?? t('settings.models.clearSecretFailed'));
    }
  };

  if (!ready) {
    return (
      <section className="panel-card">
        <div className="empty-state">{t('settings.models.loading')}</div>
      </section>
    );
  }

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
      {notice && (
        <div className={`test-result ${notice.ok ? 'ok' : 'fail'}`}>
          <span>{notice.message}</span>
          <button onClick={() => setNotice(null)} title={t('common.close')}>
            <Icon name="close" size={13} />
          </button>
        </div>
      )}

      <section className="panel-card">
        <div className="panel-head">
          <h2 className="panel-title">{t('settings.models.configuredTitle')}</h2>
          <button className="btn btn-primary btn-sm" onClick={openCreate}>
            <Icon name="plus" size={14} /> {t('settings.models.add')}
          </button>
        </div>
        {models.length === 0 ? (
          <div className="empty-state">{t('settings.models.empty')}</div>
        ) : (
          <div className="row-list">
            {models.map((model) => {
              const hasSecret = secretIds.includes(model.id);
              return (
                <div className="row-card" key={model.id}>
                  <div className="row-main">
                    <div className="row-title">
                      {model.name}
                      <span className="row-tag">{model.modelName}</span>
                      {(model.capabilities ?? []).map((capability) => (
                        <span className="cap-tag" key={capability}>
                          {CAPABILITY_KEYS[capability as Capability] ? t(CAPABILITY_KEYS[capability as Capability]) : capability}
                        </span>
                      ))}
                    </div>
                    <div className="row-sub">
                      {model.baseUrl ?? t('models.builtin')} · {t('settings.models.contextOutput', { context: model.contextWindow, output: model.maxOutputTokens })}
                      {' · '}
                      {hasSecret ? t('settings.models.secret.saved') : model.apiKeyEnv ? t('settings.models.secret.env', { name: model.apiKeyEnv }) : t('settings.models.secret.unset')}
                    </div>
                  </div>
                  <div className="row-actions">
                    <button className="btn btn-ghost btn-sm" onClick={() => void testSaved(model)}>
                      {t('common.test')}
                    </button>
                    <button className="btn btn-ghost btn-sm" onClick={() => openEdit(model)}>
                      {t('common.edit')}
                    </button>
                    <button className="btn btn-ghost btn-sm danger" onClick={() => void remove(model)}>
                      {t('common.delete')}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {formOpen && (
        <section className="panel-card">
          <div className="panel-head">
            <h2 className="panel-title">{editingId ? t('settings.models.editTitle') : t('settings.models.add')}</h2>
            <button className="link-btn" onClick={() => setFormOpen(false)}>
              {t('common.cancel')}
            </button>
          </div>
          <form className="form-grid" onSubmit={save}>
            <label className="field">
              <span>{t('settings.models.providerPreset')}</span>
              <Select
                value={presetId}
                options={PROVIDER_PRESETS.map((item) => ({ value: item.id, label: t(item.labelKey) }))}
                onChange={choosePreset}
                ariaLabel={t('settings.models.providerPreset')}
                variant="field"
              />
            </label>
            <label className="field">
              <span>{t('settings.models.displayName')}</span>
              <input
                value={form.name}
                onChange={(event) => update({ name: event.target.value })}
                placeholder={t('settings.models.displayNamePlaceholder')}
                required
              />
            </label>
            <label className="field">
              <span>{t('settings.models.modelName')}</span>
              <input
                value={form.modelName}
                onChange={(event) => update({ modelName: event.target.value })}
                placeholder={t(preset.modelHintKey)}
                required
              />
            </label>
            <label className="field span-2">
              <span>{t('settings.models.baseUrl')}</span>
              <input
                value={form.baseUrl}
                onChange={(event) => update({ baseUrl: event.target.value })}
                placeholder="https://api.deepseek.com/v1"
              />
            </label>
            <label className="field span-2">
              <span>{t('settings.models.apiKeyLabel')}</span>
              <input
                type="password"
                value={form.apiKey}
                onChange={(event) => update({ apiKey: event.target.value })}
                placeholder={
                  editingId && secretIds.includes(editingId)
                    ? t('settings.models.apiKeySavedPlaceholder')
                    : 'sk-…'
                }
                autoComplete="off"
              />
              <small className="field-hint">{t('settings.models.apiKeyHint')}</small>
            </label>
            <div className="field span-2">
              <span>{t('settings.models.modelCapabilities')}</span>
              <div className="cap-row" role="group" aria-label={t('settings.models.modelCapabilities')}>
                {CAPABILITIES.map((capability) => {
                  const checked = form.capabilities.includes(capability);
                  const hint = t(CAPABILITY_HINT_KEYS[capability]);
                  return (
                    <label
                      key={capability}
                      className={`cap-option ${checked ? 'selected' : ''}`}
                      title={hint}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        aria-label={t(CAPABILITY_KEYS[capability])}
                        onChange={() => toggleCapability(capability)}
                      />
                      <span className="cap-option-check" aria-hidden="true">
                        <Icon name="check" size={12} />
                      </span>
                      <span className="cap-option-label">{t(CAPABILITY_KEYS[capability])}</span>
                    </label>
                  );
                })}
              </div>
              <small className="field-hint">
                {t('settings.models.capabilitiesHint')}
              </small>
            </div>

            {form.capabilities.includes('reasoning') && (
              <div className="field span-2">
                <span>{t('settings.models.reasoningLevels')}</span>
                <div
                  className="cap-row reasoning-level-row"
                  role="group"
                  aria-label={t('settings.models.reasoningLevels')}
                >
                  {REASONING_LEVEL_ORDER.map((level) => {
                    const checked = form.reasoningEfforts.includes(level);
                    return (
                      <label
                        key={level}
                        className={`cap-option ${checked ? 'selected' : ''}`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          aria-label={t(REASONING_LEVEL_KEYS[level])}
                          onChange={() => toggleReasoningLevel(level)}
                        />
                        <span className="cap-option-check" aria-hidden="true">
                          <Icon name="check" size={12} />
                        </span>
                        <span className="cap-option-label">{t(REASONING_LEVEL_KEYS[level])}</span>
                      </label>
                    );
                  })}
                </div>
                <small className="field-hint">{t('settings.models.reasoningLevelsHint')}</small>
              </div>
            )}

            <details className="advanced-panel span-2 model-advanced-panel">
              <summary>{t('settings.models.advancedSummary')}</summary>
              <div className="form-grid advanced-form-grid">
                <label className="field">
                  <span>{t('settings.models.protocol')}</span>
                  <Select
                    value={form.providerType}
                    options={[
                      { value: 'openai_compatible', label: 'OpenAI-compatible' },
                      { value: 'mock', label: t('settings.models.offlineDiagnostic') },
                    ]}
                    onChange={(value) => update({ providerType: value as ModelForm['providerType'] })}
                    ariaLabel={t('settings.models.protocol')}
                    variant="field"
                  />
                </label>
                <label className="field">
                  <span>{t('settings.models.apiKeyEnv')}</span>
                  <input
                    value={form.apiKeyEnv}
                    onChange={(event) => update({ apiKeyEnv: event.target.value })}
                    placeholder={t('settings.models.apiKeyEnvPlaceholder')}
                  />
                </label>
                <label className="field">
                  <span>{t('settings.models.contextWindow')}</span>
                  <input
                    type="number"
                    min={1024}
                    value={form.contextWindow}
                    onChange={(event) => update({ contextWindow: event.target.value })}
                  />
                </label>
                <label className="field">
                  <span>{t('settings.models.maxOutput')}</span>
                  <input
                    type="number"
                    min={128}
                    value={form.maxOutputTokens}
                    onChange={(event) => update({ maxOutputTokens: event.target.value })}
                  />
                </label>
                <label className="field">
                  <span>{t('settings.models.temperature')}</span>
                  <input
                    type="number"
                    step="0.05"
                    min={0}
                    max={2}
                    value={form.temperature}
                    onChange={(event) => update({ temperature: event.target.value })}
                  />
                </label>
                <label className="field">
                  <span>{t('settings.models.descriptionOptional')}</span>
                  <input
                    value={form.description}
                    onChange={(event) => update({ description: event.target.value })}
                    placeholder={t('settings.models.descriptionPlaceholder')}
                  />
                </label>
                <div className="field-hint span-2">
                  {t('settings.models.advancedHint')}
                </div>
              </div>
            </details>

            {remoteMessage && <div className="field-hint span-2">{remoteMessage}</div>}
            {remoteModels.length > 0 && (
              <div className="discovered-list span-2">
                {remoteModels.slice(0, 40).map((id) => (
                  <button
                    key={id}
                    type="button"
                    className={`discovered-item ${form.modelName === id ? 'selected' : ''}`}
                    onClick={() => update({ modelName: id })}
                  >
                    <span className="discovered-name">{id}</span>
                  </button>
                ))}
              </div>
            )}
            {testResult && (
              <div className={`test-result span-2 ${testResult.ok ? 'ok' : 'fail'}`}>{testResult.message}</div>
            )}

            <div className="form-actions span-2">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => void discoverCloud()}
                disabled={discoveringRemote}
              >
                {discoveringRemote ? t('settings.models.fetching') : t('settings.models.fetchModels')}
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void runTest()} disabled={testing}>
                {testing ? t('common.testing') : t('settings.models.testConnection')}
              </button>
              {editingId && secretIds.includes(editingId) && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm danger"
                  onClick={() => {
                    const model = models.find((item) => item.id === editingId);
                    if (model) void clearSecret(model);
                  }}
                >
                  {t('settings.models.clearSavedSecret')}
                </button>
              )}
              <span className="grow" />
              <button type="button" className="btn btn-ghost" onClick={() => setFormOpen(false)}>
                {t('common.cancel')}
              </button>
              <button className="btn btn-primary" type="submit">
                {editingId ? t('common.saveChanges') : t('settings.models.saveModel')}
              </button>
            </div>
          </form>
        </section>
      )}

      <section className="panel-card">
        <div className="panel-head">
          <h2 className="panel-title">{t('settings.models.ollamaTitle')}</h2>
          <span className="panel-sub">
            {discoverReachable === null
              ? t('settings.models.detecting')
              : discoverReachable
                ? t('settings.models.downloadedModels', { count: discovered.length })
                : t('settings.models.ollamaNotFound')}
          </span>
        </div>
        {discovered.length === 0 ? (
          <div className="empty-state compact">
            {discoverReachable === false
              ? t('settings.models.ollamaStartHint')
              : discoverReachable
                ? t('settings.models.ollamaEmpty')
                : t('settings.models.detectingShort')}
          </div>
        ) : (
          <div className="discovered-list">
            {discovered.map((item) => (
              <button
                className="discovered-item"
                key={item.id}
                onClick={() => pickDiscovered(item)}
                title={t('settings.models.clickToFill')}
              >
                <span className="discovered-name">{item.id}</span>
                <span className="discovered-meta">
                  {item.size ? `${(item.size / 1024 / 1024 / 1024).toFixed(1)} GB` : t('common.local')}
                  {item.contextWindow ? ` · ${item.contextWindow} ctx` : ''}
                </span>
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 助手                                                                */
/* ------------------------------------------------------------------ */

type AgentForm = {
  name: string;
  description: string;
  modelId: string;
  systemPrompt: string;
  maxSteps: string;
  memoryScope: string;
  toolNames: string[];
  knowledgeBaseIds: string[];
};

const CODING_AGENT_TOOLS = [
  'inspect_project',
  'list_dir',
  'glob',
  'grep',
  'read_file',
  'write_file',
  'edit_file',
  'apply_patch',
  'read_image',
  'run_command',
  'git_status',
  'git_diff',
  'web_search',
  'web_fetch',
  'ask_user_question',
  'todo_write',
  'load_skill',
  'run_subagent',
];


type CapabilityGroup = {
  id: string;
  labelKey: TranslationKey;
  descriptionKey: TranslationKey;
  tools: string[];
};

const CAPABILITY_GROUPS: CapabilityGroup[] = [
  {
    id: 'basic',
    labelKey: 'settings.agents.group.basic.label',
    descriptionKey: 'settings.agents.group.basic.description',
    tools: ['calculator', 'current_time'],
  },
  {
    id: 'workspace',
    labelKey: 'settings.agents.group.workspace.label',
    descriptionKey: 'settings.agents.group.workspace.description',
    tools: [
      'inspect_project',
      'list_dir',
      'glob',
      'grep',
      'read_file',
      'write_file',
      'edit_file',
      'apply_patch',
      'read_image',
      'run_command',
      'git_status',
      'git_diff',
    ],
  },
  {
    id: 'web',
    labelKey: 'settings.agents.group.web.label',
    descriptionKey: 'settings.agents.group.web.description',
    tools: ['web_search', 'web_fetch'],
  },
  {
    id: 'computer',
    labelKey: 'settings.agents.group.computer.label',
    descriptionKey: 'settings.agents.group.computer.description',
    tools: ['computer'],
  },
  {
    id: 'remote',
    labelKey: 'settings.agents.group.remote.label',
    descriptionKey: 'settings.agents.group.remote.description',
    tools: ['ssh_exec'],
  },
  {
    id: 'collaboration',
    labelKey: 'settings.agents.group.collaboration.label',
    descriptionKey: 'settings.agents.group.collaboration.description',
    tools: ['ask_user_question', 'todo_write', 'load_skill', 'run_subagent'],
  },
];

const KNOWN_CAPABILITY_TOOLS = new Set(CAPABILITY_GROUPS.flatMap((group) => group.tools));

type Translate = (key: TranslationKey, vars?: Record<string, string | number>) => string;

function summarizeCapabilities(toolNames: string[], t: Translate, lang: 'zh' | 'en'): string {
  const labels = CAPABILITY_GROUPS.filter((group) =>
    group.tools.some((name) => toolNames.includes(name)),
  ).map((group) => t(group.labelKey));
  if (toolNames.some((name) => !KNOWN_CAPABILITY_TOOLS.has(name))) {
    labels.push(t('settings.agents.group.other.label'));
  }
  return labels.length > 0 ? joinList(labels, lang) : t('settings.agents.noTools');
}

function emptyAgentForm(modelId: string, systemPrompt: string): AgentForm {
  return {
    name: '',
    description: '',
    modelId,
    systemPrompt,
    maxSteps: '8',
    memoryScope: 'default',
    toolNames: [],
    knowledgeBaseIds: [],
  };
}

function AgentsPanel() {
  const { t, lang } = useI18n();
  const { agents, models, tools, ready, refreshAgents, refreshConversations } = useAppData();
  const navigate = useNavigate();
  const [error, setError] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState('');
  const [form, setForm] = useState<AgentForm>(() => emptyAgentForm('', t('settings.agents.defaultPrompt')));
  const [knowledgeBases, setKnowledgeBases] = useState<Array<{ id: string; name: string }>>([]);

  useEffect(() => {
    api
      .knowledgeBases()
      .then((items) => setKnowledgeBases(items.map((item) => ({ id: item.id, name: item.name }))))
      .catch(() => setKnowledgeBases([]));
  }, []);

  const openCreate = () => {
    setEditingId('');
    setForm(emptyAgentForm(models[0]?.id ?? '', t('settings.agents.defaultPrompt')));
    setFormOpen(true);
  };

  const openCodingPreset = () => {
    setEditingId('');
    setForm({
      ...emptyAgentForm(models[0]?.id ?? '', t('settings.agents.codingPrompt')),
      name: t('settings.agents.presetName'),
      description: t('settings.agents.presetDescription'),
      maxSteps: '24',
      toolNames: CODING_AGENT_TOOLS.filter((name) => tools.some((tool) => tool.name === name)),
    });
    setFormOpen(true);
  };

  const openEdit = (agent: Agent) => {
    setEditingId(agent.id);
    setForm({
      name: agent.name,
      description: agent.description,
      modelId: agent.modelId,
      systemPrompt: agent.systemPrompt,
      maxSteps: String(agent.maxSteps),
      memoryScope: agent.memoryScope,
      toolNames: [...agent.toolNames],
      knowledgeBaseIds: [...(agent.knowledgeBaseIds ?? [])],
    });
    setFormOpen(true);
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!form.name.trim() || !form.modelId) return;
    setError('');
    const payload = {
      name: form.name.trim(),
      description: form.description.trim(),
      modelId: form.modelId,
      systemPrompt: form.systemPrompt,
      maxSteps: Number(form.maxSteps) || 8,
      memoryScope: form.memoryScope.trim() || 'default',
      toolNames: form.toolNames,
      knowledgeBaseIds: form.knowledgeBaseIds,
    };
    try {
      if (editingId) await api.updateAgent(editingId, payload);
      else await api.createAgent(payload);
      await refreshAgents();
      setFormOpen(false);
      setEditingId('');
    } catch (reason: any) {
      setError(reason?.message ?? t('settings.agents.saveFailed'));
    }
  };

  const remove = async (agent: Agent) => {
    if (!window.confirm(t('settings.agents.deleteConfirm', { name: agent.name }))) return;
    try {
      await api.deleteAgent(agent.id);
      await refreshAgents();
      await refreshConversations();
    } catch (reason: any) {
      setError(reason?.message ?? t('settings.agents.deleteFailed'));
    }
  };

  const startChat = async (agent: Agent) => {
    try {
      const conversation = await api.createConversation(agent.id);
      await refreshConversations();
      navigate(`/chat/${conversation.id}`);
    } catch (reason: any) {
      setError(reason?.message ?? t('settings.agents.chatCreateFailed'));
    }
  };

  const toggleTool = (name: string) => {
    setForm((current) => ({
      ...current,
      toolNames: current.toolNames.includes(name)
        ? current.toolNames.filter((item) => item !== name)
        : [...current.toolNames, name],
    }));
  };

  const toggleCapabilityGroup = (names: string[]) => {
    setForm((current) => {
      const allSelected = names.length > 0 && names.every((name) => current.toolNames.includes(name));
      return {
        ...current,
        toolNames: allSelected
          ? current.toolNames.filter((name) => !names.includes(name))
          : [...new Set([...current.toolNames, ...names])],
      };
    });
  };

  const toggleKnowledgeBase = (id: string) => {
    setForm((current) => ({
      ...current,
      knowledgeBaseIds: current.knowledgeBaseIds.includes(id)
        ? current.knowledgeBaseIds.filter((item) => item !== id)
        : [...current.knowledgeBaseIds, id],
    }));
  };

  if (!ready) {
    return (
      <section className="panel-card">
        <div className="empty-state">{t('settings.agents.loading')}</div>
      </section>
    );
  }

  const toolNameSet = new Set(tools.map((tool) => tool.name));
  const resolvedCapabilityGroups: Array<CapabilityGroup & { availableTools: string[] }> = CAPABILITY_GROUPS.map(
    (group) => ({
      ...group,
      availableTools: group.tools.filter((name) => toolNameSet.has(name)),
    }),
  ).filter((group) => group.availableTools.length > 0);
  const otherTools = tools.filter((tool) => !KNOWN_CAPABILITY_TOOLS.has(tool.name));
  if (otherTools.length > 0) {
    resolvedCapabilityGroups.push({
      id: 'other',
      labelKey: 'settings.agents.group.other.label',
      descriptionKey: 'settings.agents.group.other.description',
      tools: otherTools.map((tool) => tool.name),
      availableTools: otherTools.map((tool) => tool.name),
    });
  }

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
          <h2 className="panel-title">{t('settings.agents.title')}</h2>
          <div className="row-actions">
            <button
              className="btn btn-ghost btn-sm"
              onClick={openCodingPreset}
              disabled={models.length === 0 || tools.length === 0}
            >
              {t('settings.agents.codingPreset')}
            </button>
            <button className="btn btn-primary btn-sm" onClick={openCreate} disabled={models.length === 0}>
              <Icon name="plus" size={14} /> {t('settings.agents.new')}
            </button>
          </div>
        </div>
        <p className="panel-sub panel-sub-block">
          {t('settings.agents.intro')}
        </p>
        {agents.length === 0 ? (
          <div className="empty-state">{t('settings.agents.empty')}</div>
        ) : (
          <div className="row-list">
            {agents.map((agent) => {
              const model = models.find((item) => item.id === agent.modelId);
              return (
                <div className="row-card" key={agent.id}>
                  <div className="row-main">
                    <div className="row-title">
                      {agent.name}
                      {agent.description ? <span className="row-desc"> · {agent.description}</span> : null}
                    </div>
                    <div className="row-sub">
                      {model?.name ?? t('settings.agents.noModel')} · {summarizeCapabilities(agent.toolNames, t, lang)}
                      {agent.knowledgeBaseIds && agent.knowledgeBaseIds.length > 0
                        ? ` · ${t('settings.agents.knowledgeCount', { count: agent.knowledgeBaseIds.length })}`
                        : ` · ${t('settings.agents.allKnowledge')}`}
                    </div>
                  </div>
                  <div className="row-actions">
                    <button className="btn btn-ghost btn-sm" onClick={() => void startChat(agent)}>
                      {t('settings.agents.chat')}
                    </button>
                    <button className="btn btn-ghost btn-sm" onClick={() => openEdit(agent)}>
                      {t('common.edit')}
                    </button>
                    <button className="btn btn-ghost btn-sm danger" onClick={() => void remove(agent)}>
                      {t('common.delete')}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {formOpen && (
        <section className="panel-card">
          <div className="panel-head">
            <h2 className="panel-title">{editingId ? t('settings.agents.editTitle') : t('settings.agents.createTitle')}</h2>
            <button className="link-btn" onClick={() => setFormOpen(false)}>
              {t('common.cancel')}
            </button>
          </div>
          <form className="form-grid" onSubmit={save}>
            <label className="field">
              <span>{t('settings.agents.name')}</span>
              <input
                value={form.name}
                onChange={(event) => setForm({ ...form, name: event.target.value })}
                placeholder={t('settings.agents.namePlaceholder')}
                required
              />
            </label>
            <label className="field">
              <span>{t('settings.agents.defaultModel')}</span>
              <Select
                value={form.modelId}
                options={models.map((model) => ({
                  value: model.id,
                  label: model.name,
                  hint: model.modelName,
                }))}
                onChange={(value) => setForm({ ...form, modelId: value })}
                ariaLabel={t('settings.agents.defaultModel')}
                variant="field"
              />
            </label>
            <label className="field span-2">
              <span>{t('settings.agents.descriptionOptional')}</span>
              <input
                value={form.description}
                onChange={(event) => setForm({ ...form, description: event.target.value })}
                placeholder={t('settings.agents.descriptionPlaceholder')}
              />
            </label>

            <div className="span-2">
              <div className="field-label">{t('settings.agents.capabilitiesTools')}</div>
              <p className="panel-note">
                {t('settings.agents.capabilitiesNote')}
              </p>
              <div className="tool-group-grid">
                {resolvedCapabilityGroups.map((group) => {
                  const selectedCount = group.availableTools.filter((name) => form.toolNames.includes(name)).length;
                  const allSelected = selectedCount === group.availableTools.length;
                  return (
                    <div className={`tool-group-card ${selectedCount > 0 ? 'selected' : ''}`} key={group.id}>
                      <label className="tool-group-toggle">
                        <input
                          type="checkbox"
                          checked={allSelected}
                          onChange={() => toggleCapabilityGroup(group.availableTools)}
                          aria-label={t('settings.agents.enableGroupAria', { name: t(group.labelKey) })}
                        />
                        <span className="check-card-main">
                          <strong>{t(group.labelKey)}</strong>
                          <span>{t(group.descriptionKey)}</span>
                        </span>
                        <span className="row-tag">
                          {selectedCount}/{group.availableTools.length}
                        </span>
                      </label>
                      <details className="tool-group-details">
                        <summary>{t('settings.agents.viewIndividualTools')}</summary>
                        <div className="check-grid">
                          {group.availableTools.map((name) => {
                            const tool = tools.find((item) => item.name === name);
                            const checked = form.toolNames.includes(name);
                            return (
                              <label key={name} className={`check-card ${checked ? 'selected' : ''}`} title={tool?.description}>
                                <input type="checkbox" checked={checked} onChange={() => toggleTool(name)} />
                                <span className="check-card-main">
                                  <strong>{name}</strong>
                                  <span>{tool?.description ?? t('settings.agents.builtinTool')}</span>
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      </details>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="span-2">
              <div className="field-label">{t('settings.agents.knowledgeAccess')}</div>
              <p className="panel-note">{t('settings.agents.knowledgeNote')}</p>
              <div className="check-grid">
                {knowledgeBases.length === 0 && <span className="field-hint">{t('settings.agents.noKnowledge')}</span>}
                {knowledgeBases.map((base) => {
                  const checked = form.knowledgeBaseIds.includes(base.id);
                  return (
                    <label key={base.id} className={`check-card ${checked ? 'selected' : ''}`}>
                      <input type="checkbox" checked={checked} onChange={() => toggleKnowledgeBase(base.id)} />
                      <span className="check-card-main">
                        <strong>{base.name}</strong>
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>

            <details className="advanced-panel span-2">
              <summary>{t('settings.agents.advancedSummary')}</summary>
              <div className="form-grid advanced-form-grid">
                <label className="field span-2">
                  <span>{t('settings.agents.systemPrompt')}</span>
                  <textarea
                    value={form.systemPrompt}
                    onChange={(event) => setForm({ ...form, systemPrompt: event.target.value })}
                    rows={5}
                  />
                </label>
                <label className="field">
                  <span>{t('settings.agents.maxSteps')}</span>
                  <input
                    type="number"
                    min={1}
                    max={50}
                    value={form.maxSteps}
                    onChange={(event) => setForm({ ...form, maxSteps: event.target.value })}
                  />
                </label>
                <label className="field">
                  <span>{t('settings.agents.memoryScope')}</span>
                  <input
                    value={form.memoryScope}
                    onChange={(event) => setForm({ ...form, memoryScope: event.target.value })}
                    placeholder="default"
                  />
                  <small className="field-hint">{t('settings.agents.memoryScopeHint')}</small>
                </label>
              </div>
            </details>

            <div className="form-actions span-2">
              <button type="button" className="btn btn-ghost" onClick={() => setFormOpen(false)}>
                {t('common.cancel')}
              </button>
              <button className="btn btn-primary" type="submit">
                {editingId ? t('common.saveChanges') : t('settings.agents.create')}
              </button>
            </div>
          </form>
        </section>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 工具                                                                */
/* ------------------------------------------------------------------ */

function CapabilitiesPanel() {
  const { t } = useI18n();
  const { tools, ready } = useAppData();
  const [diagnostics, setDiagnostics] = useState<DiagnosticsOverview | null>(null);
  const [statusError, setStatusError] = useState('');

  useEffect(() => {
    api
      .diagnosticsOverview()
      .then((status) => {
        setDiagnostics(status);
        setStatusError('');
      })
      .catch((reason: any) => {
        setDiagnostics(null);
        setStatusError(reason?.message ?? t('settings.capabilities.loadFailed'));
      });
  }, []);

  const computerStatus = diagnostics?.capabilities.computer ?? null;
  const sshStatus = diagnostics?.capabilities.ssh ?? null;

  if (!ready) {
    return (
      <section className="panel-card">
        <div className="empty-state">{t('settings.capabilities.loading')}</div>
      </section>
    );
  }

  const computerReady =
    Boolean(computerStatus?.supported) &&
    computerStatus?.accessibilityTrusted !== false &&
    computerStatus?.powershellAvailable !== false;
  const computerStateLabel = !computerStatus
    ? statusError
      ? t('settings.capabilities.statusFailed')
      : t('settings.capabilities.detecting')
    : !computerStatus.supported
      ? t('settings.capabilities.unsupported')
      : computerStatus.backend === 'windows'
        ? computerStatus.powershellAvailable === false
          ? t('settings.capabilities.powershellUnavailable')
          : t('settings.capabilities.readyPending')
        : computerStatus.accessibilityTrusted === true
          ? t('settings.capabilities.ready')
          : computerStatus.accessibilityTrusted === false
            ? t('settings.capabilities.needsPermissions')
            : t('settings.capabilities.permissionUnknown');

  const sshHint = !sshStatus
    ? t('settings.capabilities.ssh.detectingHint')
    : sshStatus.available
      ? t('settings.capabilities.ssh.readyHint')
      : t('settings.capabilities.ssh.missingHint');
  const computerHint = !computerStatus
    ? t('settings.capabilities.computer.detectingHint')
    : !computerStatus.supported
      ? t('settings.capabilities.computer.unsupportedHint')
      : computerStatus.backend === 'windows'
        ? computerStatus.powershellAvailable === false
          ? t('settings.capabilities.powershellUnavailable')
          : t('settings.capabilities.readyPending')
        : computerStatus.accessibilityTrusted === true
          ? t('settings.capabilities.computer.macosTrustedHint')
          : computerStatus.accessibilityTrusted === false
            ? t('settings.capabilities.computer.macosPermissionHint')
            : t('settings.capabilities.computer.detectingHint');

  return (
    <div className="stack">
      <section className="panel-card">
        <div className="panel-head">
          <h2 className="panel-title">{t('settings.capabilities.title')}</h2>
          <span className="panel-sub">{t('settings.capabilities.subtitle')}</span>
        </div>
        <p className="panel-note">
          {t('settings.capabilities.note')}
        </p>
        <div className="capability-status-grid">
          <article className="capability-status-card">
            <div className="capability-status-head">
              <strong>{t('settings.capabilities.workspace.title')}</strong>
              <span className={`status-pill ${tools.length > 0 ? 'connected' : 'error'}`}>
                {tools.length > 0 ? t('settings.capabilities.available') : t('settings.capabilities.unavailable')}
              </span>
            </div>
            <p>{t('settings.capabilities.workspace.desc')}</p>
            <small>{t('settings.capabilities.workspace.hint')}</small>
          </article>

          <article className="capability-status-card">
            <div className="capability-status-head">
              <strong>{t('settings.capabilities.remote.title')}</strong>
              <span
                className={`status-pill ${
                  !sshStatus ? 'unknown' : sshStatus.available ? 'connected' : 'error'
                }`}
              >
                {!sshStatus ? t('settings.capabilities.ssh.detecting') : sshStatus.available ? t('settings.capabilities.ready') : t('settings.capabilities.ssh.notDetected')}
              </span>
            </div>
            <p>{t('settings.capabilities.remote.desc')}</p>
            <small>
              {sshHint}
            </small>
          </article>

          <article className="capability-status-card">
            <div className="capability-status-head">
              <strong>{t('settings.capabilities.computer.title')}</strong>
              <span className={`status-pill ${computerReady ? 'connected' : 'unknown'}`}>
                {computerStateLabel}
              </span>
            </div>
            <p>{t('settings.capabilities.computer.desc')}</p>
            <small>
              {computerHint}
              {computerStatus?.screen
                ? t('settings.capabilities.computer.screen', { width: computerStatus.screen.width, height: computerStatus.screen.height })
                : ''}
            </small>
          </article>

          <article className="capability-status-card">
            <div className="capability-status-head">
              <strong>{t('settings.capabilities.extensions.title')}</strong>
              <span className="status-pill unknown">{t('settings.capabilities.extensions.onDemand')}</span>
            </div>
            <p>{t('settings.capabilities.extensions.desc')}</p>
            <small>{t('settings.capabilities.extensions.hint')}</small>
          </article>
        </div>
        {statusError && <div className="field-hint danger-text">{statusError}</div>}
      </section>

      <section className="panel-card">
        <details className="advanced-panel developer-details">
          <summary>{t('settings.capabilities.developerSummary', { count: tools.length })}</summary>
          <p className="panel-note">
            {t('settings.capabilities.developerNote')}
          </p>
          {tools.length === 0 ? (
            <div className="empty-state compact">{t('settings.capabilities.noTools')}</div>
          ) : (
            <div className="row-list">
              {tools.map((tool) => (
                <div className="row-card" key={tool.name}>
                  <div className="row-main">
                    <div className="row-title">
                      <span className="mono">{tool.name}</span>
                      {tool.kind && <span className="row-tag">{tool.kind}</span>}
                      {tool.requiresWorkspace && <span className="row-tag">{t('settings.capabilities.requiresWorkspace')}</span>}
                    </div>
                    <div className="row-sub">{tool.description}</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </details>
      </section>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 数据与备份                                                          */
/* ------------------------------------------------------------------ */

type BackupItem = { name: string; file: string; size: number; createdAt: string };

function DataPanel() {
  const { t, lang } = useI18n();
  const {
    health,
    refreshHealth,
    refreshModels,
    refreshAgents,
    refreshConversations,
  } = useAppData();
  const navigate = useNavigate();

  const [backups, setBackups] = useState<BackupItem[]>([]);
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupMessage, setBackupMessage] = useState('');
  const [dataDir, setDataDir] = useState('');
  const [dirInput, setDirInput] = useState('');
  const [settingsFile, setSettingsFile] = useState('');
  const [dirMessage, setDirMessage] = useState('');
  const [dirBusy, setDirBusy] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    api
      .backups()
      .then(setBackups)
      .catch(() => setBackups([]));
    api
      .getDataDir()
      .then((info) => {
        setDataDir(info.dataDir);
        setDirInput(info.dataDir);
        setSettingsFile(info.settingsFile);
      })
      .catch(() => undefined);
  }, []);

  const doBackup = async () => {
    setBackupBusy(true);
    setBackupMessage('');
    setError('');
    try {
      const result = await api.backup();
      setBackupMessage(t('settings.data.backupCreated', { file: result.file, size: formatBytes(result.size) }));
      setBackups(await api.backups());
    } catch (reason: any) {
      setError(reason?.message ?? t('settings.data.backupFailed'));
    } finally {
      setBackupBusy(false);
    }
  };

  const saveDataDir = async () => {
    const next = dirInput.trim();
    if (!next) return;
    setDirBusy(true);
    setDirMessage('');
    setError('');
    try {
      const result = await api.setDataDir(next);
      setDataDir(result.dataDir);
      setDirMessage(t('settings.data.dirSaved'));
    } catch (reason: any) {
      setError(reason?.message ?? t('settings.data.dirSaveFailed'));
    } finally {
      setDirBusy(false);
    }
  };

  const resetAll = async () => {
    const first = window.prompt(t('settings.data.resetPrompt'));
    if (first !== 'RESET') return;
    if (!window.confirm(t('settings.data.resetConfirm'))) return;
    setResetBusy(true);
    setError('');
    try {
      await api.resetAll();
      await Promise.all([refreshHealth(), refreshModels(), refreshAgents(), refreshConversations()]);
      navigate('/chat');
    } catch (reason: any) {
      setError(reason?.message ?? t('settings.data.resetFailed'));
    } finally {
      setResetBusy(false);
    }
  };

  if (!health) {
    return (
      <section className="panel-card">
        <div className="empty-state">{t('settings.data.loading')}</div>
      </section>
    );
  }

  const gatewayUrl = window.desktopRuntime?.apiBaseUrl ?? 'http://127.0.0.1:4000/api';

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
          <h2 className="panel-title">{t('settings.data.localTitle')}</h2>
          <span className="panel-sub">{t('settings.data.localSub')}</span>
        </div>
        <p className="panel-note">
          {t('settings.data.localNote')}
        </p>
        <details className="advanced-panel">
          <summary>{t('settings.data.runtimeDetails')}</summary>
          <div className="kv-list">
            <div className="kv-row">
              <span className="kv-key">{t('settings.data.versionStorage')}</span>
              <span className="kv-value mono">{t('settings.data.storageValue', { version: health.version })}</span>
            </div>
            <div className="kv-row">
              <span className="kv-key">{t('settings.data.dataFile')}</span>
              <span className="kv-value mono">{health.storage.file}</span>
            </div>
            <div className="kv-row">
              <span className="kv-key">{t('settings.data.localOllama')}</span>
              <span className="kv-value">
                {health.ollama.reachable ? t('settings.data.online') : t('settings.data.notDetected')} · {health.ollama.baseUrl}
              </span>
            </div>
            <div className="kv-row">
              <span className="kv-key">{t('settings.data.settingsFile')}</span>
              <span className="kv-value mono">{settingsFile || '—'}</span>
            </div>
            <div className="kv-row">
              <span className="kv-key">{t('settings.data.logFile')}</span>
              <span className="kv-value mono">{health.logFile ?? t('settings.data.devLog')}</span>
            </div>
            <div className="kv-row">
              <span className="kv-key">Gateway</span>
              <span className="kv-value mono">{gatewayUrl}</span>
            </div>
            <div className="kv-row">
              <span className="kv-key">{t('settings.data.uptime')}</span>
              <span className="kv-value">{t('settings.data.minutes', { minutes: Math.floor(health.uptimeSeconds / 60) })}</span>
            </div>
          </div>
          <div className="stat-grid stat-grid-inline">
            <div className="stat"><span>{t('settings.data.stat.agents')}</span><strong>{health.counts.agents}</strong></div>
            <div className="stat"><span>{t('settings.data.stat.models')}</span><strong>{health.counts.models}</strong></div>
            <div className="stat"><span>{t('settings.data.stat.conversations')}</span><strong>{health.counts.conversations}</strong></div>
            <div className="stat"><span>{t('settings.data.stat.runs')}</span><strong>{health.counts.runs}</strong></div>
            <div className="stat"><span>{t('settings.data.stat.memories')}</span><strong>{health.counts.memories}</strong></div>
            <div className="stat"><span>{t('settings.data.stat.knowledge')}</span><strong>{health.counts.knowledgeBases}</strong></div>
          </div>
        </details>
      </section>

      <section className="panel-card">
        <div className="panel-head">
          <h2 className="panel-title">{t('settings.data.backupTitle')}</h2>
          <button className="btn btn-primary btn-sm" onClick={() => void doBackup()} disabled={backupBusy}>
            {backupBusy ? t('settings.data.backingUp') : t('settings.data.backupNow')}
          </button>
        </div>
        <p className="panel-sub panel-sub-block">
          {t('settings.data.backupNote')}
        </p>
        {backupMessage && <div className="test-result ok">{backupMessage}</div>}
        {backups.length === 0 ? (
          <div className="empty-state compact">{t('settings.data.noBackups')}</div>
        ) : (
          <div className="row-list">
            {backups.slice(0, 8).map((item) => (
              <div className="row-card" key={item.name}>
                <div className="row-main">
                  <div className="row-title mono">{item.name}</div>
                  <div className="row-sub">
                    {formatBytes(item.size)} · {new Date(item.createdAt).toLocaleString(localeFor(lang), { hour12: false })}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="panel-card">
        <div className="panel-head">
          <h2 className="panel-title">{t('settings.data.dirTitle')}</h2>
          <span className="panel-sub">{t('settings.data.currentDir', { path: dataDir || health.storage.file })}</span>
        </div>
        <div className="inline-form data-dir-form">
          <input value={dirInput} onChange={(event) => setDirInput(event.target.value)} aria-label={t('settings.data.dirAria')} />
          <button className="btn btn-ghost btn-sm" onClick={() => void saveDataDir()} disabled={dirBusy || !dirInput.trim()}>
            {dirBusy ? t('common.saving') : t('common.save')}
          </button>
        </div>
        <p className="panel-note">
          {t('settings.data.dirNote')}
        </p>
        {dirMessage && <div className="test-result ok">{dirMessage}</div>}
      </section>

      <section className="panel-card">
        <div className="panel-head">
          <h2 className="panel-title">{t('settings.data.resetTitle')}</h2>
        </div>
        <p className="panel-note">
          {t('settings.data.resetNote')}
        </p>
        <div className="form-actions reset-actions">
          <button className="btn btn-ghost btn-sm danger" onClick={() => void resetAll()} disabled={resetBusy}>
            {resetBusy ? t('settings.data.resetting') : t('settings.data.resetAll')}
          </button>
        </div>
      </section>

    </div>
  );
}

/* ------------------------------------------------------------------ */

type AdvancedSection = 'capabilities' | 'extensions' | 'data';

const TABS = [
  { id: 'models', labelKey: 'settings.tab.models' },
  { id: 'agents', labelKey: 'settings.tab.agents' },
  { id: 'automation', labelKey: 'settings.tab.automation' },
  { id: 'general', labelKey: 'settings.tab.general' },
  { id: 'advanced', labelKey: 'settings.tab.advanced' },
] as const;

const ADVANCED_SECTIONS: Array<{ id: AdvancedSection; labelKey: TranslationKey; descriptionKey: TranslationKey }> = [
  { id: 'capabilities', labelKey: 'settings.advanced.capabilities.label', descriptionKey: 'settings.advanced.capabilities.description' },
  { id: 'extensions', labelKey: 'settings.advanced.extensions.label', descriptionKey: 'settings.advanced.extensions.description' },
  { id: 'data', labelKey: 'settings.advanced.data.label', descriptionKey: 'settings.advanced.data.description' },
];

const LEGACY_ADVANCED_TABS: Record<string, AdvancedSection> = {
  tools: 'capabilities',
  extensions: 'extensions',
  data: 'data',
};

function AdvancedPanel({
  section,
  onSectionChange,
}: {
  section: AdvancedSection;
  onSectionChange: (section: AdvancedSection) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="stack">
      <div className="settings-advanced-note">
        <strong>{t('settings.advanced.title')}</strong>
        <span>{t('settings.advanced.note')}</span>
      </div>
      <div className="sub-tabs" role="tablist" aria-label={t('settings.advanced.sectionAria')}>
        {ADVANCED_SECTIONS.map((item) => (
          <button
            key={item.id}
            className={`sub-tab ${section === item.id ? 'active' : ''}`}
            role="tab"
            aria-selected={section === item.id}
            title={t(item.descriptionKey)}
            onClick={() => onSectionChange(item.id)}
          >
            {t(item.labelKey)}
          </button>
        ))}
      </div>
      {section === 'capabilities' && <CapabilitiesPanel />}
      {section === 'extensions' && <ExtensionsPanel />}
      {section === 'data' && <DataPanel />}
    </div>
  );
}

export function SettingsPage() {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const raw = params.get('tab') ?? 'models';
  const legacySection = LEGACY_ADVANCED_TABS[raw] ?? null;
  const tab = legacySection ? 'advanced' : TABS.some((item) => item.id === raw) ? raw : 'models';
  const requestedSection = params.get('section');
  const section: AdvancedSection =
    legacySection ??
    (requestedSection === 'extensions' || requestedSection === 'data' || requestedSection === 'capabilities'
      ? requestedSection
      : 'capabilities');

  const selectTab = (id: (typeof TABS)[number]['id']) => {
    if (id === 'advanced') {
      setParams({ tab: 'advanced', section: 'capabilities' }, { replace: true });
      return;
    }
    setParams({ tab: id }, { replace: true });
  };

  return (
    <div className="page">
      <div className="page-inner">
        <header className="page-header">
          <div>
            <h1 className="page-title">{t('settings.title')}</h1>
            <p className="page-desc">{t('settings.desc')}</p>
          </div>
        </header>
        <div className="tabs" role="tablist">
          {TABS.map((item) => (
            <button
              key={item.id}
              className={`tab ${tab === item.id ? 'active' : ''}`}
              role="tab"
              aria-selected={tab === item.id}
              onClick={() => selectTab(item.id)}
            >
              {t(item.labelKey)}
            </button>
          ))}
        </div>
        {tab === 'models' && <ModelsPanel />}
        {tab === 'agents' && <AgentsPanel />}
        {tab === 'automation' && <AutomationPanel />}
        {tab === 'general' && <GeneralPanel />}
        {tab === 'advanced' && (
          <AdvancedPanel
            section={section}
            onSectionChange={(next) => setParams({ tab: 'advanced', section: next }, { replace: true })}
          />
        )}
      </div>
    </div>
  );
}
