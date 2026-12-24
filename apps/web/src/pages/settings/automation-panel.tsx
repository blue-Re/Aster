import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api';
import { Icon } from '../../components/icons';
import { Select } from '../../components/select';
import { localeFor, useI18n, type TranslationKey } from '../../lib/i18n';
import { useAppData } from '../../state/app';
import type { Automation, AutomationRun, AutomationScheduleKind, Workspace } from '../../types';

type AutomationForm = {
  id: string;
  name: string;
  prompt: string;
  agentId: string;
  modelId: string;
  workspaceId: string;
  scheduleKind: AutomationScheduleKind;
  intervalMinutes: string;
  dailyTime: string;
  permissionMode: 'readonly' | 'auto';
  enabled: boolean;
};

const EMPTY_FORM: AutomationForm = {
  id: '',
  name: '',
  prompt: '',
  agentId: '',
  modelId: '',
  workspaceId: '',
  scheduleKind: 'manual',
  intervalMinutes: '60',
  dailyTime: '09:00',
  permissionMode: 'readonly',
  enabled: true,
};

function formFrom(item: Automation): AutomationForm {
  return {
    id: item.id,
    name: item.name,
    prompt: item.prompt,
    agentId: item.agentId ?? '',
    modelId: item.modelId ?? '',
    workspaceId: item.workspaceId ?? '',
    scheduleKind: item.scheduleKind,
    intervalMinutes: item.intervalMinutes ? String(item.intervalMinutes) : '60',
    dailyTime: item.dailyTime ?? '09:00',
    permissionMode: item.permissionMode,
    enabled: item.enabled,
  };
}

function describeSchedule(item: Automation, t: (key: TranslationKey, vars?: Record<string, string | number>) => string): string {
  if (item.scheduleKind === 'interval') return t('automation.schedule.interval', { minutes: item.intervalMinutes ?? '?' });
  if (item.scheduleKind === 'daily') return t('automation.schedule.daily', { time: item.dailyTime ?? '??:??' });
  return t('automation.schedule.manual');
}

const STATUS_LABEL_KEYS: Record<string, TranslationKey> = {
  succeeded: 'common.success',
  failed: 'common.failed',
  running: 'common.status.running',
  cancelled: 'common.status.cancelled',
};

function statusLabel(status: string, t: (key: TranslationKey) => string): string {
  const key = STATUS_LABEL_KEYS[status];
  return key ? t(key) : status;
}

function formatTime(iso: string | null, locale: string): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(locale, { hour12: false });
}

export function AutomationPanel() {
  const { t, lang } = useI18n();
  const { agents, models } = useAppData();
  const [items, setItems] = useState<Automation[]>([]);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [form, setForm] = useState<AutomationForm | null>(null);
  const [saving, setSaving] = useState(false);
  const [runningId, setRunningId] = useState('');
  const [expandedId, setExpandedId] = useState('');
  const [runsByAutomation, setRunsByAutomation] = useState<Record<string, AutomationRun[]>>({});
  const [runResult, setRunResult] = useState<{
    automationId: string;
    ok: boolean;
    status: string;
    output: string;
    error: string | null;
    conversationId: string | null;
  } | null>(null);

  const load = useCallback(async () => {
    try {
      setItems(await api.automations());
      setError('');
    } catch (reason: any) {
      setError(reason?.message ?? t('automation.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load();
    api
      .workspaces()
      .then(setWorkspaces)
      .catch(() => setWorkspaces([]));
  }, [load]);

  const loadRuns = async (id: string) => {
    try {
      const runs = await api.automationRuns(id);
      setRunsByAutomation((prev) => ({ ...prev, [id]: runs }));
    } catch (reason: any) {
      setError(reason?.message ?? t('automation.runsLoadFailed'));
    }
  };

  const toggleRuns = (id: string) => {
    if (expandedId === id) {
      setExpandedId('');
      return;
    }
    setExpandedId(id);
    void loadRuns(id);
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!form) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const payload = {
        name: form.name.trim(),
        prompt: form.prompt.trim(),
        agentId: form.agentId || null,
        modelId: form.modelId || null,
        workspaceId: form.workspaceId || null,
        scheduleKind: form.scheduleKind,
        intervalMinutes: form.scheduleKind === 'interval' ? Number(form.intervalMinutes) || 0 : null,
        dailyTime: form.scheduleKind === 'daily' ? form.dailyTime : null,
        permissionMode: form.permissionMode,
        enabled: form.enabled,
      };
      const saved = form.id ? await api.updateAutomation(form.id, payload) : await api.createAutomation(payload);
      setForm(null);
      await load();
      setNotice(t('automation.saved', { name: saved.name }));
    } catch (reason: any) {
      setError(reason?.message ?? t('automation.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const runNow = async (item: Automation) => {
    setRunningId(item.id);
    setError('');
    setNotice('');
    setRunResult(null);
    try {
      const result = await api.runAutomation(item.id);
      setRunResult({
        automationId: item.id,
        ok: result.ok,
        status: result.status,
        output: result.output,
        error: result.error,
        conversationId: result.conversationId,
      });
      await load();
      if (expandedId === item.id) await loadRuns(item.id);
    } catch (reason: any) {
      setError(reason?.message ?? t('automation.runFailed'));
    } finally {
      setRunningId('');
    }
  };

  const toggleEnabled = async (item: Automation) => {
    try {
      await api.updateAutomation(item.id, { enabled: !item.enabled });
      await load();
    } catch (reason: any) {
      setError(reason?.message ?? t('automation.updateFailed'));
    }
  };

  const remove = async (item: Automation) => {
    if (!window.confirm(t('automation.deleteConfirm', { name: item.name }))) return;
    try {
      await api.deleteAutomation(item.id);
      await load();
      setNotice(t('automation.deleted', { name: item.name }));
    } catch (reason: any) {
      setError(reason?.message ?? t('automation.deleteFailed'));
    }
  };

  return (
    <div className="stack">
      <section className="panel-card">
        <div className="panel-head">
          <h2 className="panel-title">{t('automation.title')}</h2>
          <button
            className="btn btn-primary btn-sm"
            onClick={() => {
              setForm({ ...EMPTY_FORM });
              setNotice('');
              setError('');
            }}
          >
            <Icon name="plus" size={14} /> {t('automation.newTask')}
          </button>
        </div>
        <p className="panel-sub panel-sub-block">
          {t('automation.description')}
        </p>
        {error && (
          <div className="test-result err">
            <span>{error}</span>
          </div>
        )}
        {notice && (
          <div className="test-result ok">
            <span>{notice}</span>
          </div>
        )}
        {loading ? (
          <div className="empty-state compact">{t('automation.loading')}</div>
        ) : items.length === 0 ? (
          <div className="empty-state compact">
            {t('automation.empty')}
          </div>
        ) : (
          <div className="row-list">
            {items.map((item) => (
              <div className="row-card automation-row" key={item.id}>
                <div className="row-main">
                  <div className="row-title">
                    <span>{item.name}</span>
                    <span className="row-tag">{describeSchedule(item, t)}</span>
                    <span className="row-tag">{item.permissionMode === 'auto' ? t('automation.permission.auto') : t('automation.permission.readonly')}</span>
                    {!item.enabled && <span className="row-tag">{t('common.disabled')}</span>}
                    {item.lastStatus && (
                      <span className={`status-pill ${item.lastStatus === 'succeeded' ? 'connected' : item.lastStatus === 'failed' ? 'error' : 'unknown'}`}>
                        {t('automation.lastStatus', { status: statusLabel(item.lastStatus, t) })}
                      </span>
                    )}
                  </div>
                  <div className="row-sub automation-prompt">{item.prompt}</div>
                  <div className="row-sub">
                    {t('automation.runCount', { count: item.runCount })}
                    {item.lastRunAt ? ` · ${t('automation.lastRunAt', { time: formatTime(item.lastRunAt, localeFor(lang)) })}` : ''}
                    {item.enabled && item.nextRunAt ? ` · ${t('automation.nextRunAt', { time: formatTime(item.nextRunAt, localeFor(lang)) })}` : ''}
                    {item.lastError ? ` · ${t('automation.lastError', { error: item.lastError })}` : ''}
                  </div>
                  {runResult && runResult.automationId === item.id && (
                    <div className={`test-result ${runResult.ok ? 'ok' : 'err'}`}>
                      <div className="run-result-body">
                        <div>
                          <strong>{runResult.ok ? t('automation.runSuccess') : t('automation.runStatus', { status: statusLabel(runResult.status, t) })}</strong>
                          {runResult.error ? `：${runResult.error}` : ''}
                        </div>
                        {runResult.output && <pre className="run-result-output">{runResult.output.slice(0, 1200)}</pre>}
                        {runResult.conversationId && (
                          <Link className="link-btn" to={`/chat/${runResult.conversationId}`}>
                            {t('automation.openRunConversation')}
                          </Link>
                        )}
                      </div>
                    </div>
                  )}
                  {expandedId === item.id && (
                    <div className="automation-runs">
                      {(runsByAutomation[item.id] ?? []).length === 0 ? (
                        <div className="row-sub">{t('automation.noRuns')}</div>
                      ) : (
                        (runsByAutomation[item.id] ?? []).map((run) => (
                          <div className="automation-run-row" key={run.id}>
                            <span className={`tool-dot ${run.status === 'succeeded' ? 'ok' : run.status === 'running' ? 'pending' : 'failed'}`} />
                            <span>{formatTime(run.startedAt, localeFor(lang))}</span>
                            <span>{run.trigger === 'manual' ? t('automation.trigger.manual') : t('automation.trigger.scheduled')}</span>
                            <span>{statusLabel(run.status, t)}</span>
                            {run.conversationId ? (
                              <Link className="link-btn" to={`/chat/${run.conversationId}`}>
                                {t('automation.viewConversation')}
                              </Link>
                            ) : null}
                            {run.error ? <span className="danger-text">{run.error.slice(0, 160)}</span> : null}
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>
                <div className="row-actions">
                  <button className="btn btn-primary btn-sm" onClick={() => void runNow(item)} disabled={runningId === item.id}>
                    {runningId === item.id ? t('common.running') : t('automation.runNow')}
                  </button>
                  <button className="btn btn-ghost btn-sm" onClick={() => toggleRuns(item.id)}>
                    {expandedId === item.id ? t('automation.collapseRuns') : t('automation.runHistory')}
                  </button>
                  <button className="btn btn-ghost btn-sm" onClick={() => void toggleEnabled(item)}>
                    {item.enabled ? t('common.disable') : t('common.enable')}
                  </button>
                  <button
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      setForm(formFrom(item));
                      setNotice('');
                      setError('');
                    }}
                  >
                    {t('common.edit')}
                  </button>
                  <button className="btn btn-ghost btn-sm danger" onClick={() => void remove(item)}>
                    {t('common.delete')}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {form && (
        <section className="panel-card">
          <div className="panel-head">
            <h2 className="panel-title">{form.id ? t('automation.editTask') : t('automation.createTask')}</h2>
            <button className="link-btn" onClick={() => setForm(null)}>
              {t('common.cancel')}
            </button>
          </div>
          <form className="form-grid" onSubmit={save}>
            <label className="field">
              <span>{t('automation.nameLabel')}</span>
              <input
                value={form.name}
                onChange={(event) => setForm({ ...form, name: event.target.value })}
                placeholder={t('automation.namePlaceholder')}
                required
              />
            </label>
            <label className="field">
              <span>{t('automation.instructionLabel')}</span>
              <textarea
                rows={4}
                value={form.prompt}
                onChange={(event) => setForm({ ...form, prompt: event.target.value })}
                placeholder={t('automation.instructionPlaceholder')}
                required
              />
            </label>
            <div className="form-two">
              <label className="field">
                <span>{t('automation.agent')}</span>
                <Select
                  value={form.agentId}
                  options={[
                    { value: '', label: t('automation.defaultAgent') },
                    ...agents.map((agent) => ({ value: agent.id, label: agent.name })),
                  ]}
                  onChange={(value) => setForm({ ...form, agentId: value })}
                  variant="field"
                  ariaLabel={t('automation.selectAgent')}
                />
              </label>
              <label className="field">
                <span>{t('automation.model')}</span>
                <Select
                  value={form.modelId}
                  options={[
                    { value: '', label: t('automation.followAssistant') },
                    ...models.map((model) => ({ value: model.id, label: model.name })),
                  ]}
                  onChange={(value) => setForm({ ...form, modelId: value })}
                  variant="field"
                  ariaLabel={t('automation.selectModel')}
                />
              </label>
            </div>
            <div className="form-two">
              <label className="field">
                <span>{t('automation.schedule')}</span>
                <Select
                  value={form.scheduleKind}
                  options={[
                    { value: 'manual', label: t('automation.schedule.manual') },
                    { value: 'interval', label: t('automation.schedule.fixedInterval') },
                    { value: 'daily', label: t('automation.schedule.dailyTime') },
                  ]}
                  onChange={(value) => setForm({ ...form, scheduleKind: value as AutomationScheduleKind })}
                  variant="field"
                  ariaLabel={t('automation.scheduleLabel')}
                />
              </label>
              {form.scheduleKind === 'interval' && (
                <label className="field">
                  <span>{t('automation.intervalLabel')}</span>
                  <input
                    type="number"
                    min={1}
                    max={10080}
                    value={form.intervalMinutes}
                    onChange={(event) => setForm({ ...form, intervalMinutes: event.target.value })}
                    required
                  />
                </label>
              )}
              {form.scheduleKind === 'daily' && (
                <label className="field">
                  <span>{t('automation.dailyTimeLabel')}</span>
                  <input
                    type="time"
                    value={form.dailyTime}
                    onChange={(event) => setForm({ ...form, dailyTime: event.target.value })}
                    required
                  />
                </label>
              )}
              {form.scheduleKind === 'manual' && (
                <label className="field">
                  <span>{t('automation.workspace')}</span>
                  <Select
                    value={form.workspaceId}
                    options={[
                      { value: '', label: t('automation.noWorkspace') },
                      ...workspaces.map((workspace) => ({ value: workspace.id, label: workspace.name })),
                    ]}
                    onChange={(value) => setForm({ ...form, workspaceId: value })}
                    variant="field"
                    ariaLabel={t('automation.selectWorkspace')}
                  />
                </label>
              )}
            </div>
            {form.scheduleKind !== 'manual' && (
              <label className="field">
                <span>{t('automation.workspace')}</span>
                <Select
                  value={form.workspaceId}
                  options={[
                    { value: '', label: t('automation.noWorkspace') },
                    ...workspaces.map((workspace) => ({ value: workspace.id, label: workspace.name })),
                  ]}
                  onChange={(value) => setForm({ ...form, workspaceId: value })}
                  variant="field"
                  ariaLabel={t('automation.selectWorkspace')}
                />
              </label>
            )}
            <div className="form-two">
              <label className="field">
                <span>{t('automation.permissionMode')}</span>
                <Select
                  value={form.permissionMode}
                  options={[
                    { value: 'readonly', label: t('automation.option.readonly') },
                    { value: 'auto', label: t('automation.option.auto') },
                  ]}
                  onChange={(value) => setForm({ ...form, permissionMode: value === 'auto' ? 'auto' : 'readonly' })}
                  variant="field"
                  ariaLabel={t('automation.permissionModeLabel')}
                />
              </label>
              <label className="checkbox-row checkbox-row-field">
                <input
                  type="checkbox"
                  checked={form.enabled}
                  onChange={(event) => setForm({ ...form, enabled: event.target.checked })}
                />
                <span>{t('automation.enabledLabel')}</span>
              </label>
            </div>
            <div className="form-actions">
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setForm(null)}>
                {t('common.cancel')}
              </button>
              <button type="submit" className="btn btn-primary btn-sm" disabled={saving}>
                {saving ? t('common.saving') : t('automation.saveTask')}
              </button>
            </div>
          </form>
        </section>
      )}
    </div>
  );
}
