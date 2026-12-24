import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import { BrandMark } from './brand-mark';
import { Icon } from './icons';
import { Select } from './select';
import { useI18n, type TranslationKey } from '../lib/i18n';
import {
  DEFAULT_REASONING_LEVELS,
  normalizeModelCapabilities,
  normalizeReasoningLevels,
} from '../lib/models';
import { PROVIDER_PRESETS } from '../lib/providers';
import { saveModelSecret } from '../lib/secrets';
import { TASK_TEMPLATES } from '../lib/templates';
import { useAppData } from '../state/app';
import { getPref } from '../state/prefs';
import type { DiscoveredModel } from '../types';

type Step = 'source' | 'configure' | 'assistant' | 'done';
type Source = 'local' | 'cloud' | 'existing';

const STEP_KEYS: TranslationKey[] = [
  'onboarding.step.source',
  'onboarding.step.configure',
  'onboarding.step.assistant',
  'onboarding.step.done',
];

export function Onboarding({
  onDone,
  onSkip,
}: {
  onDone: (result: { agentId: string; modelId: string; prompt?: string }) => void;
  onSkip: () => void;
}) {
  const { t } = useI18n();
  const { models, agents, health, refreshModels } = useAppData();

  const [step, setStep] = useState<Step>('source');
  const [source, setSource] = useState<Source>('cloud');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // 本机 Ollama
  const [discovered, setDiscovered] = useState<DiscoveredModel[]>([]);
  const [discovering, setDiscovering] = useState(false);
  const [localError, setLocalError] = useState('');

  // 云端 API
  const [presetId, setPresetId] = useState('deepseek');
  const [name, setName] = useState('DeepSeek');
  const [baseUrl, setBaseUrl] = useState('https://api.deepseek.com/v1');
  const [apiKey, setApiKey] = useState('');
  const [modelName, setModelName] = useState('');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [discoveringRemote, setDiscoveringRemote] = useState(false);
  const [remoteModels, setRemoteModels] = useState<string[]>([]);
  const [remoteMessage, setRemoteMessage] = useState('');

  // 结果
  const [selectedModelId, setSelectedModelId] = useState('');
  const [selectedAgentId, setSelectedAgentId] = useState('');

  const preset = PROVIDER_PRESETS.find((item) => item.id === presetId) ?? PROVIDER_PRESETS[0];
  const cloudPresets = useMemo(() => PROVIDER_PRESETS.filter((item) => item.id !== 'ollama'), []);

  useEffect(() => {
    if (selectedAgentId) return;
    const saved = getPref('defaultAgentId');
    const first = agents.find((item) => item.id === saved) ?? agents[0];
    if (first) setSelectedAgentId(first.id);
  }, [agents, selectedAgentId]);

  useEffect(() => {
    if (source === 'local' && step === 'configure') {
      setDiscovering(true);
      setLocalError('');
      api
        .discoverModels()
        .then((result) => {
          setDiscovered(result.items);
          if (!result.reachable) setLocalError(t('onboarding.local.detectFailed'));
        })
        .catch((reason: any) => setLocalError(reason?.message ?? t('onboarding.local.probeFailed')))
        .finally(() => setDiscovering(false));
    }
  }, [source, step, t]);

  const chooseSource = (next: Source) => {
    setSource(next);
    setError('');
    if (next === 'existing') {
      const preferred = getPref('defaultModelId');
      const picked = models.find((item) => item.id === preferred) ?? models[0];
      if (picked) setSelectedModelId(picked.id);
      setStep('assistant');
      return;
    }
    setStep('configure');
  };

  const choosePreset = (id: string) => {
    setPresetId(id);
    const next = PROVIDER_PRESETS.find((item) => item.id === id);
    if (!next) return;
    setBaseUrl(next.baseUrl);
    const oldLabel = t(preset.labelKey);
    const nextLabel = t(next.labelKey);
    setName((current) => (!current || current === oldLabel || current === nextLabel ? (next.id === 'custom' ? '' : nextLabel) : current));
    setTestResult(null);
    setRemoteModels([]);
    setRemoteMessage('');
  };

  const useDiscovered = async (item: DiscoveredModel) => {
    setBusy(true);
    setError('');
    try {
      const existing = models.find(
        (model) => model.modelName === item.id && (model.baseUrl ?? '').includes('11434'),
      );
      if (existing) {
        setSelectedModelId(existing.id);
      } else {
        const capabilities = normalizeModelCapabilities(item.capabilities);
        const created = await api.createModel({
          name: `Ollama · ${item.id}`,
          providerType: 'openai_compatible',
          modelName: item.id,
          baseUrl: 'http://127.0.0.1:11434/v1',
          apiKeyEnv: null,
          contextWindow: item.contextWindow ?? 16384,
          maxOutputTokens: 2048,
          temperature: 0.3,
          description: '',
          capabilities,
          reasoningEfforts: item.reasoningEfforts
            ? normalizeReasoningLevels(item.reasoningEfforts)
            : capabilities.includes('reasoning')
              ? [...DEFAULT_REASONING_LEVELS]
              : [],
        });
        await refreshModels();
        setSelectedModelId(created.id);
      }
      setStep('assistant');
    } catch (reason: any) {
      setError(reason?.message ?? t('onboarding.saveModelFailed'));
    } finally {
      setBusy(false);
    }
  };

  const testCloud = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const result = await api.testModel({
        providerType: 'openai_compatible',
        modelName: modelName.trim(),
        baseUrl: baseUrl.trim(),
        apiKey: apiKey.trim() || undefined,
      });
      setTestResult({ ok: result.ok, message: result.message });
    } catch (reason: any) {
      setTestResult({ ok: false, message: reason?.message ?? t('onboarding.testFailed') });
    } finally {
      setTesting(false);
    }
  };

  const discoverCloud = async () => {
    setDiscoveringRemote(true);
    setRemoteMessage('');
    setRemoteModels([]);
    try {
      const result = await api.discoverRemoteModels({
        baseUrl: baseUrl.trim(),
        apiKey: apiKey.trim() || undefined,
      });
      if (result.reachable) {
        setRemoteModels(result.items.map((item) => item.id));
        if (result.items.length === 0) setRemoteMessage(t('onboarding.remoteEmpty'));
      } else {
        setRemoteMessage(result.message ?? t('onboarding.remoteUnavailable'));
      }
    } catch (reason: any) {
      setRemoteMessage(reason?.message ?? t('onboarding.remoteListFailed'));
    } finally {
      setDiscoveringRemote(false);
    }
  };

  const saveCloud = async () => {
    if (!name.trim() || !modelName.trim() || !baseUrl.trim()) {
      setError(t('onboarding.fillRequired'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      const created = await api.createModel({
        name: name.trim(),
        providerType: 'openai_compatible',
        modelName: modelName.trim(),
        baseUrl: baseUrl.trim(),
        apiKeyEnv: null,
        contextWindow: 32768,
        maxOutputTokens: 2048,
        temperature: 0.3,
        description: '',
        capabilities: ['tools'],
      });
      if (apiKey.trim()) await saveModelSecret(created.id, apiKey.trim());
      await refreshModels();
      setSelectedModelId(created.id);
      setStep('assistant');
    } catch (reason: any) {
      setError(reason?.message ?? t('onboarding.saveModelFailed'));
    } finally {
      setBusy(false);
    }
  };

  const stepIndex = step === 'source' ? 0 : step === 'configure' ? 1 : step === 'assistant' ? 2 : 3;
  const selectedModel = models.find((item) => item.id === selectedModelId) ?? null;
  const selectedAgent = agents.find((item) => item.id === selectedAgentId) ?? null;

  return (
    <div className="onboarding-overlay">
      <div className="onboarding-card">
        <div className="onboarding-head">
          <BrandMark size={32} />
          <div>
            <h1>{t('onboarding.title')}</h1>
            <p>{t('onboarding.subtitle')}</p>
          </div>
        </div>

        <div className="onboarding-steps">
          {STEP_KEYS.map((key, index) => (
            <div
              key={key}
              className={`onboarding-step ${index === stepIndex ? 'active' : ''} ${index < stepIndex ? 'done' : ''}`}
            >
              <span className="onboarding-step-index">{index < stepIndex ? '✓' : index + 1}</span>
              <span>{t(key)}</span>
            </div>
          ))}
        </div>

        <div className="onboarding-body">
          {error && <div className="error-banner onboarding-error">{error}</div>}

          {step === 'source' && (
            <div className="onboarding-source">
              <button className="onboarding-option" onClick={() => chooseSource('cloud')}>
                <span className="onboarding-option-icon">
                  <Icon name="model" size={20} />
                </span>
                <span className="onboarding-option-main">
                  <strong>{t('onboarding.cloud.title')}</strong>
                  <span>{t('onboarding.cloud.sub')}</span>
                </span>
                <Icon name="chevron" size={14} />
              </button>
              <button className="onboarding-option" onClick={() => chooseSource('local')}>
                <span className="onboarding-option-icon">
                  <Icon name="spark" size={20} />
                </span>
                <span className="onboarding-option-main">
                  <strong>{t('onboarding.local.title')}</strong>
                  <span>{health?.ollama.reachable ? t('onboarding.local.subOn') : t('onboarding.local.subOff')}</span>
                </span>
                <Icon name="chevron" size={14} />
              </button>
              {models.length > 0 && (
                <button className="link-btn onboarding-existing" onClick={() => chooseSource('existing')}>
                  {t('onboarding.existing')}
                </button>
              )}
            </div>
          )}

          {step === 'configure' && source === 'local' && (
            <div className="onboarding-configure">
              <p className="onboarding-tip">{t('onboarding.tip.chooseOllama')}</p>
              {discovering ? (
                <div className="empty-state">{t('onboarding.probingOllama')}</div>
              ) : discovered.length > 0 ? (
                <div className="discovered-list">
                  {discovered.map((item) => (
                    <button
                      key={item.id}
                      className="discovered-item"
                      disabled={busy}
                      onClick={() => void useDiscovered(item)}
                    >
                      <span className="discovered-name">{item.id}</span>
                      <span className="discovered-meta">
                        {item.size ? `${(item.size / 1024 / 1024 / 1024).toFixed(1)} GB` : t('common.local')}
                        {item.contextWindow ? ` · ${item.contextWindow} ctx` : ''}
                      </span>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="empty-state">{localError || t('onboarding.ollamaEmpty')}</div>
              )}
              <div className="onboarding-actions">
                <button className="link-btn" onClick={() => setStep('source')}>
                  {t('onboarding.back')}
                </button>
                <button className="btn btn-ghost btn-sm" onClick={() => chooseSource('cloud')}>
                  {t('onboarding.switchCloud')}
                </button>
              </div>
            </div>
          )}

          {step === 'configure' && source === 'cloud' && (
            <div className="onboarding-configure">
              <div className="form-grid">
                <label className="field">
                  <span>{t('onboarding.provider')}</span>
                  <Select
                    value={presetId}
                    options={cloudPresets.map((item) => ({ value: item.id, label: t(item.labelKey) }))}
                    onChange={choosePreset}
                    ariaLabel={t('onboarding.provider')}
                    variant="field"
                  />
                </label>
                <label className="field">
                  <span>{t('onboarding.displayName')}</span>
                  <input value={name} onChange={(event) => setName(event.target.value)} placeholder={t('onboarding.displayNamePlaceholder')} />
                </label>
                <label className="field">
                  <span>{t('onboarding.modelName')}</span>
                  <input
                    value={modelName}
                    onChange={(event) => setModelName(event.target.value)}
                    placeholder={t(preset.modelHintKey)}
                  />
                </label>
                <label className="field">
                  <span>{t('onboarding.apiKey')}</span>
                  <input
                    type="password"
                    value={apiKey}
                    onChange={(event) => setApiKey(event.target.value)}
                    placeholder="sk-…"
                    autoComplete="off"
                  />
                </label>
                <label className="field span-2">
                  <span>{t('onboarding.baseUrl')}</span>
                  <input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} />
                </label>
              </div>
              <div className="onboarding-actions">
                <button className="link-btn" onClick={() => setStep('source')}>
                  {t('onboarding.back')}
                </button>
                <span className="grow" />
                <button className="btn btn-ghost btn-sm" onClick={() => void discoverCloud()} disabled={discoveringRemote}>
                  {discoveringRemote ? t('onboarding.fetching') : t('onboarding.fetchModels')}
                </button>
                <button className="btn btn-ghost btn-sm" onClick={() => void testCloud()} disabled={testing}>
                  {testing ? t('common.testing') : t('onboarding.testConnection')}
                </button>
                <button className="btn btn-primary btn-sm" onClick={() => void saveCloud()} disabled={busy}>
                  {t('onboarding.saveContinue')}
                </button>
              </div>
              {remoteMessage && <div className="field-hint">{remoteMessage}</div>}
              {remoteModels.length > 0 && (
                <div className="discovered-list">
                  {remoteModels.slice(0, 30).map((id) => (
                    <button
                      key={id}
                      className={`discovered-item ${modelName === id ? 'selected' : ''}`}
                      onClick={() => setModelName(id)}
                    >
                      <span className="discovered-name">{id}</span>
                    </button>
                  ))}
                </div>
              )}
              {testResult && (
                <div className={`test-result ${testResult.ok ? 'ok' : 'fail'}`}>{testResult.message}</div>
              )}
            </div>
          )}

          {step === 'assistant' && (
            <div className="onboarding-assistant">
              <p className="onboarding-tip">{t('onboarding.assistantTip')}</p>
              <div className="onboarding-agents">
                {agents.map((agent) => (
                  <button
                    key={agent.id}
                    className={`onboarding-agent ${selectedAgentId === agent.id ? 'active' : ''}`}
                    onClick={() => setSelectedAgentId(agent.id)}
                  >
                    <span className="onboarding-agent-avatar">{agent.name.slice(0, 1)}</span>
                    <span className="onboarding-agent-main">
                      <strong>{agent.name}</strong>
                      <span>{agent.description || t('onboarding.genericAssistant')}</span>
                    </span>
                    {selectedAgentId === agent.id && <Icon name="check" size={16} />}
                  </button>
                ))}
                {agents.length === 0 && <div className="empty-state">{t('onboarding.assistantEmpty')}</div>}
              </div>
              <div className="onboarding-actions">
                <button
                  className="link-btn"
                  onClick={() => setStep(models.length > 0 ? 'source' : 'configure')}
                >
                  {t('onboarding.back')}
                </button>
                <span className="grow" />
                <button className="btn btn-primary btn-sm" disabled={!selectedAgentId} onClick={() => setStep('done')}>
                  {t('onboarding.next')}
                </button>
              </div>
            </div>
          )}

          {step === 'done' && (
            <div className="onboarding-done">
              <div className="welcome-mark">
                <Icon name="check" size={22} />
              </div>
              <h2>{t('onboarding.ready')}</h2>
              <p>
                {t('onboarding.defaultModel')}
                <strong>{selectedModel?.name ?? t('onboarding.followAgentModel')}</strong>
                {selectedAgent ? (
                  <>
                    {' '}
                    · {t('onboarding.defaultAgent')}
                    <strong>{selectedAgent.name}</strong>
                  </>
                ) : null}
              </p>
              <div className="onboarding-templates">
                <div className="onboarding-templates-title">{t('onboarding.tryTemplates')}</div>
                <div className="template-grid onboarding">
                  {TASK_TEMPLATES.slice(0, 4).map((item) => (
                    <button
                      key={item.id}
                      className="template-card"
                      onClick={() =>
                        onDone({ agentId: selectedAgentId, modelId: selectedModelId, prompt: t(item.promptKey) })
                      }
                    >
                      <span className="template-card-main">
                        <span className="template-card-title">{t(item.titleKey)}</span>
                        <span className="template-card-desc">{t(item.descriptionKey)}</span>
                      </span>
                      <Icon name="chevron" size={14} />
                    </button>
                  ))}
                </div>
              </div>
              <button
                className="btn btn-primary"
                onClick={() => onDone({ agentId: selectedAgentId, modelId: selectedModelId })}
              >
                {t('onboarding.start')}
              </button>
            </div>
          )}
        </div>

        <div className="onboarding-foot">
          <button className="link-btn" onClick={onSkip}>
            {t('onboarding.skip')}
          </button>
        </div>
      </div>
    </div>
  );
}
