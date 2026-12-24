import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api';
import { Icon } from '../../components/icons';
import { Select } from '../../components/select';
import { joinList, localeFor, useI18n, type TranslationKey } from '../../lib/i18n';
import { useAppData } from '../../state/app';
import type {
  DiagnosticsOverview,
  EvalAssertion,
  EvalAssertionType,
  EvalCase,
  EvalCaseResult,
  EvalRun,
  EvalSuite,
  Workspace,
} from '../../types';

const ASSERTION_LABEL_KEYS: Record<EvalAssertionType, TranslationKey> = {
  contains: 'evals.assertion.contains',
  not_contains: 'evals.assertion.not_contains',
  regex: 'evals.assertion.regex',
  tool_used: 'evals.assertion.tool_used',
  tool_not_used: 'evals.assertion.tool_not_used',
};

const ASSERTION_TYPES = Object.keys(ASSERTION_LABEL_KEYS) as EvalAssertionType[];

const ASSERTION_PLACEHOLDER_KEYS: Record<EvalAssertionType, TranslationKey> = {
  contains: 'evals.assertionPlaceholder.contains',
  not_contains: 'evals.assertionPlaceholder.not_contains',
  regex: 'evals.assertionPlaceholder.regex',
  tool_used: 'evals.assertionPlaceholder.tool_used',
  tool_not_used: 'evals.assertionPlaceholder.tool_not_used',
};

const EVAL_STATUS_KEYS: Record<string, TranslationKey> = {
  passed: 'evals.passed',
  failed: 'common.failed',
  completed: 'common.status.completed',
  succeeded: 'common.success',
  running: 'common.status.running',
  cancelled: 'common.status.cancelled',
};

const ERROR_CATEGORY_KEYS: Record<string, TranslationKey> = {
  auth: 'evals.diagnostics.error.auth',
  not_found: 'evals.diagnostics.error.not_found',
  rate_limit: 'evals.diagnostics.error.rate_limit',
  timeout: 'evals.diagnostics.error.timeout',
  network: 'evals.diagnostics.error.network',
  server: 'evals.diagnostics.error.server',
  invalid_request: 'evals.diagnostics.error.invalid_request',
  context_length: 'evals.diagnostics.error.context_length',
  protocol: 'evals.diagnostics.error.protocol',
  cancelled: 'evals.diagnostics.error.cancelled',
  other: 'evals.diagnostics.error.other',
};

type Translate = (key: TranslationKey, vars?: Record<string, string | number>) => string;

function assertionLabel(type: string, t: Translate): string {
  const key = ASSERTION_LABEL_KEYS[type as EvalAssertionType];
  return key ? t(key) : type;
}

function evalStatusLabel(status: string, t: Translate): string {
  const key = EVAL_STATUS_KEYS[status];
  return key ? t(key) : status;
}

type CaseForm = {
  id: string;
  name: string;
  input: string;
  agentId: string;
  modelId: string;
  workspaceId: string;
  assertions: EvalAssertion[];
  enabled: boolean;
};

const EMPTY_CASE_FORM: CaseForm = {
  id: '',
  name: '',
  input: '',
  agentId: '',
  modelId: '',
  workspaceId: '',
  assertions: [{ type: 'contains', value: '' }],
  enabled: true,
};

function formFromCase(item: EvalCase): CaseForm {
  return {
    id: item.id,
    name: item.name,
    input: item.input,
    agentId: item.agentId ?? '',
    modelId: item.modelId ?? '',
    workspaceId: item.workspaceId ?? '',
    assertions: item.assertions.length > 0 ? item.assertions : [{ type: 'contains', value: '' }],
    enabled: item.enabled,
  };
}

function formatTime(iso: string | null, locale: string): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(locale, { hour12: false });
}

function downloadText(filename: string, text: string, mime: string): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}


function formatDurationMs(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  if (value < 1000) return `${Math.round(value)} ms`;
  if (value < 60_000) return `${(value / 1000).toFixed(1)} s`;
  return `${(value / 60_000).toFixed(1)} min`;
}

function AssertionBadge({ assertion }: { assertion: EvalAssertion }) {
  const { t } = useI18n();
  return (
    <span className="assertion-chip">
      <span className="assertion-type">{assertionLabel(assertion.type, t)}</span>
      <span className="mono">{assertion.value}</span>
    </span>
  );
}

function CaseResultCard({ result }: { result: EvalCaseResult }) {
  const { t, lang } = useI18n();
  return (
    <div className={`eval-result ${result.passed ? 'passed' : 'failed'}`}>
      <div className="eval-result-head">
        <span className={`status-pill ${result.passed ? 'connected' : 'error'}`}>{result.passed ? t('evals.passed') : t('evals.failed')}</span>
        <strong>{result.name}</strong>
        <span className="eval-result-meta">
          {evalStatusLabel(result.status, t)} · {result.durationMs} ms
          {result.tools.length > 0
            ? ` · ${t('evals.toolsUsed', { tools: joinList(result.tools, lang) })}`
            : ` · ${t('evals.noTools')}`}
        </span>
      </div>
      <div className="eval-result-input">
        <span className="muted-text">{t('evals.inputLabel')}</span>
        {result.input}
      </div>
      {result.checks.length > 0 && (
        <div className="eval-checks">
          {result.checks.map((check, index) => (
            <div className={`eval-check ${check.passed ? 'ok' : 'bad'}`} key={index}>
              <span>{check.passed ? '✓' : '✗'}</span>
              <span>
                {t('evals.checkLabel', { label: assertionLabel(check.type, t) })}<span className="mono">{check.value}</span>
              </span>
              {!check.passed && check.detail ? <span className="eval-check-detail">{t('evals.checkDetail', { detail: check.detail })}</span> : null}
            </div>
          ))}
        </div>
      )}
      {result.error && <div className="error-inline">{result.error}</div>}
      <details className="sub-details" open={!result.passed}>
        <summary>{t('evals.viewOutput')}</summary>
        <pre className="template-preview">{result.output || t('common.noOutput')}</pre>
      </details>
      {result.conversationId && (
        <div className="eval-result-links">
          <Link className="link-btn" to={`/chat/${result.conversationId}`}>
            {t('evals.openConversation')}
          </Link>
          {result.runId && <span className="mono muted-text">{result.runId}</span>}
        </div>
      )}
    </div>
  );
}

export function EvalsPage() {
  const { t, lang } = useI18n();
  const { agents, models } = useAppData();
  const [suites, setSuites] = useState<EvalSuite[]>([]);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [cases, setCases] = useState<EvalCase[]>([]);
  const [runs, setRuns] = useState<EvalRun[]>([]);
  const [currentRun, setCurrentRun] = useState<EvalRun | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [suiteFormOpen, setSuiteFormOpen] = useState(false);
  const [suiteName, setSuiteName] = useState('');
  const [suiteDesc, setSuiteDesc] = useState('');
  const [caseForm, setCaseForm] = useState<CaseForm | null>(null);
  const [savingCase, setSavingCase] = useState(false);
  const [running, setRunning] = useState(false);
  const [overrideModelId, setOverrideModelId] = useState('');
  const [diagnostics, setDiagnostics] = useState<DiagnosticsOverview | null>(null);

  const loadSuites = useCallback(async () => {
    try {
      const items = await api.evalSuites();
      setSuites(items);
      setSelectedId((current) => (current && items.some((item) => item.id === current) ? current : items[0]?.id ?? ''));
      setError('');
    } catch (reason: any) {
      setError(reason?.message ?? t('evals.loadSuitesFailed'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void loadSuites();
    api
      .workspaces()
      .then(setWorkspaces)
      .catch(() => setWorkspaces([]));
    api
      .diagnosticsOverview()
      .then(setDiagnostics)
      .catch(() => setDiagnostics(null));
  }, [loadSuites]);

  const loadSuiteDetail = useCallback(async (suiteId: string) => {
    if (!suiteId) {
      setCases([]);
      setRuns([]);
      setCurrentRun(null);
      return;
    }
    try {
      const [caseItems, runItems] = await Promise.all([api.evalCases(suiteId), api.evalRuns(suiteId)]);
      setCases(caseItems);
      setRuns(runItems);
      setCurrentRun((current) => (current && current.suiteId === suiteId ? current : null));
    } catch (reason: any) {
      setError(reason?.message ?? t('evals.loadCasesFailed'));
    }
  }, [t]);

  useEffect(() => {
    setNotice('');
    setError('');
    setCaseForm(null);
    setCurrentRun(null);
    void loadSuiteDetail(selectedId);
  }, [selectedId, loadSuiteDetail]);

  const selectedSuite = suites.find((item) => item.id === selectedId) ?? null;

  const createSuite = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    try {
      const created = await api.createEvalSuite({ name: suiteName.trim(), description: suiteDesc.trim() });
      setSuiteName('');
      setSuiteDesc('');
      setSuiteFormOpen(false);
      await loadSuites();
      setSelectedId(created.id);
      setNotice(t('evals.suiteCreated', { name: created.name }));
    } catch (reason: any) {
      setError(reason?.message ?? t('evals.createSuiteFailed'));
    }
  };

  const removeSuite = async (suite: EvalSuite) => {
    if (!window.confirm(t('evals.deleteSuiteConfirm', { name: suite.name }))) return;
    try {
      await api.deleteEvalSuite(suite.id);
      await loadSuites();
      setNotice(t('evals.suiteDeleted', { name: suite.name }));
    } catch (reason: any) {
      setError(reason?.message ?? t('evals.deleteSuiteFailed'));
    }
  };

  const saveCase = async (event: FormEvent) => {
    event.preventDefault();
    if (!caseForm || !selectedId) return;
    setSavingCase(true);
    setError('');
    try {
      const assertions = caseForm.assertions
        .map((item) => ({ type: item.type, value: item.value.trim() }))
        .filter((item) => item.value.length > 0);
      const payload = {
        name: caseForm.name.trim(),
        input: caseForm.input.trim(),
        agentId: caseForm.agentId || null,
        modelId: caseForm.modelId || null,
        workspaceId: caseForm.workspaceId || null,
        assertions,
        enabled: caseForm.enabled,
      };
      if (caseForm.id) await api.updateEvalCase(caseForm.id, payload);
      else await api.createEvalCase(selectedId, payload);
      setCaseForm(null);
      await loadSuiteDetail(selectedId);
      await loadSuites();
      setNotice(caseForm.id ? t('evals.caseUpdated') : t('evals.caseCreated'));
    } catch (reason: any) {
      setError(reason?.message ?? t('evals.saveCaseFailed'));
    } finally {
      setSavingCase(false);
    }
  };

  const removeCase = async (item: EvalCase) => {
    if (!window.confirm(t('evals.deleteCaseConfirm', { name: item.name }))) return;
    try {
      await api.deleteEvalCase(item.id);
      await loadSuiteDetail(selectedId);
      await loadSuites();
    } catch (reason: any) {
      setError(reason?.message ?? t('evals.deleteCaseFailed'));
    }
  };

  const runSuite = async () => {
    if (!selectedId || running) return;
    setRunning(true);
    setError('');
    setNotice('');
    try {
      const run = await api.runEvalSuite(selectedId, { modelId: overrideModelId || null });
      setCurrentRun(run);
      await loadSuites();
      await loadSuiteDetail(selectedId);
      setCurrentRun(run);
      api.diagnosticsOverview().then(setDiagnostics).catch(() => undefined);
      setNotice(t('evals.runCompleted', { passed: run.passed, total: run.total }));
    } catch (reason: any) {
      setError(reason?.message ?? t('evals.runFailed'));
    } finally {
      setRunning(false);
    }
  };

  const viewRun = async (id: string) => {
    try {
      setCurrentRun(await api.evalRun(id));
    } catch (reason: any) {
      setError(reason?.message ?? t('evals.loadResultFailed'));
    }
  };

  const exportReport = async (runId: string, format: 'markdown' | 'json') => {
    try {
      const text = await api.evalReport(runId, format);
      downloadText(
        `eval-${runId}.${format === 'json' ? 'json' : 'md'}`,
        text,
        format === 'json' ? 'application/json;charset=utf-8' : 'text/markdown;charset=utf-8',
      );
    } catch (reason: any) {
      setError(reason?.message ?? t('evals.exportFailed'));
    }
  };

  const updateAssertion = (index: number, patch: Partial<EvalAssertion>) => {
    if (!caseForm) return;
    setCaseForm({
      ...caseForm,
      assertions: caseForm.assertions.map((item, i) => (i === index ? { ...item, ...patch } : item)),
    });
  };

  return (
    <div className="page">
      <div className="page-inner">
        <header className="page-header">
          <div>
            <h1 className="page-title">{t('evals.title')}</h1>
            <p className="page-desc">{t('evals.desc')}</p>
          </div>
        </header>

        {error && (
          <div className="error-banner">
            <span>{error}</span>
            <button onClick={() => setError('')} title={t('common.close')}>
              <Icon name="close" size={14} />
            </button>
          </div>
        )}
        {notice && (
          <div className="test-result ok chat-notice">
            <span>{notice}</span>
            <button onClick={() => setNotice('')} title={t('common.close')}>
              <Icon name="close" size={13} />
            </button>
          </div>
        )}

        <div className="stack">
          {diagnostics && (
            <section className="panel-card">
              <div className="panel-head">
                <h2 className="panel-title">{t('evals.diagnostics.title')}</h2>
                <span className="panel-sub">{t('evals.diagnostics.window', { days: diagnostics.quality.windowDays })}</span>
              </div>
              <p className="panel-note">
                {t('evals.diagnostics.note')}
              </p>
              <div className="stat-grid diagnostics-stat-grid">
                <div className="stat">
                  <span>{t('evals.diagnostics.successRate')}</span>
                  <strong>
                    {diagnostics.quality.successRate === null
                      ? '—'
                      : `${Math.round(diagnostics.quality.successRate * 100)}%`}
                  </strong>
                  <small>
                    {t('evals.diagnostics.successSummary', {
                      succeeded: diagnostics.quality.succeeded,
                      total: diagnostics.quality.totalRuns,
                    })}
                  </small>
                </div>
                <div className="stat">
                  <span>{t('evals.diagnostics.p50')}</span>
                  <strong>{formatDurationMs(diagnostics.quality.p50DurationMs)}</strong>
                  <small>{t('evals.diagnostics.p50Hint')}</small>
                </div>
                <div className="stat">
                  <span>{t('evals.diagnostics.p95')}</span>
                  <strong>{formatDurationMs(diagnostics.quality.p95DurationMs)}</strong>
                  <small>{t('evals.diagnostics.p95Hint')}</small>
                </div>
                <div className="stat">
                  <span>{t('evals.diagnostics.avgTools')}</span>
                  <strong>{diagnostics.quality.avgToolSteps}</strong>
                  <small>
                    {t('evals.diagnostics.failedCancelled', {
                      failed: diagnostics.quality.failed,
                      cancelled: diagnostics.quality.cancelled,
                    })}
                  </small>
                </div>
              </div>
              <div className="diagnostic-capabilities">
                <span className="diagnostic-item">
                  <span className={`status-pill ${diagnostics.capabilities.models.enabled > 0 ? 'connected' : 'unknown'}`}>
                    {t('evals.diagnostics.models', { enabled: diagnostics.capabilities.models.enabled, total: diagnostics.capabilities.models.total })}
                  </span>
                  <small>{t('evals.diagnostics.toolCapable', { count: diagnostics.capabilities.models.toolCapable })}</small>
                </span>
                <span className="diagnostic-item">
                  <span
                    className={`status-pill ${
                      diagnostics.capabilities.computer.supported &&
                      diagnostics.capabilities.computer.accessibilityTrusted !== false
                        ? 'connected'
                        : 'unknown'
                    }`}
                  >
                    Computer Use
                  </span>
                  <small>
                    {!diagnostics.capabilities.computer.supported
                      ? t('evals.diagnostics.unsupported')
                      : diagnostics.capabilities.computer.backend === 'windows'
                        ? diagnostics.capabilities.computer.powershellAvailable
                          ? t('evals.diagnostics.windowsPending')
                          : t('evals.diagnostics.powershellUnavailable')
                        : diagnostics.capabilities.computer.accessibilityTrusted
                          ? t('evals.diagnostics.macosReady')
                          : t('evals.diagnostics.needsPermission')}
                  </small>
                </span>
                <span className="diagnostic-item">
                  <span className={`status-pill ${diagnostics.capabilities.ssh.available ? 'connected' : 'error'}`}>
                    SSH
                  </span>
                  <small>{diagnostics.capabilities.ssh.available ? t('evals.diagnostics.sshAvailable') : t('evals.diagnostics.sshMissing')}</small>
                </span>
                <span className="diagnostic-item">
                  <span className="status-pill unknown">{t('evals.diagnostics.knowledge')}</span>
                  <small>
                    {t('evals.diagnostics.knowledgeSummary', {
                      documents: diagnostics.capabilities.knowledge.documents,
                      chunks: diagnostics.capabilities.knowledge.chunks,
                    })}
                    {diagnostics.capabilities.knowledge.failedDocuments > 0
                      ? t('evals.diagnostics.failedDocs', { count: diagnostics.capabilities.knowledge.failedDocuments })
                      : ''}
                  </small>
                </span>
                <span className="diagnostic-item">
                  <span className={`status-pill ${diagnostics.capabilities.rules.enabled ? 'connected' : 'disabled'}`}>
                    {t('evals.diagnostics.rules')}
                  </span>
                  <small>
                    {diagnostics.capabilities.rules.enabled
                      ? t('evals.diagnostics.rulesSummary', {
                          files: diagnostics.capabilities.rules.files,
                          workspaces: diagnostics.capabilities.rules.workspaceCount,
                        })
                      : t('evals.diagnostics.rulesDisabled')}
                  </small>
                </span>
                <span className="diagnostic-item">
                  <span className="status-pill unknown">{t('evals.diagnostics.memory')}</span>
                  <small>{t('evals.diagnostics.memoryActive', { count: diagnostics.capabilities.memory.active })}</small>
                </span>
              </div>
              {diagnostics.quality.errorBreakdown.length > 0 && (
                <div className="diagnostic-errors">
                  <span className="muted-text">{t('evals.diagnostics.errorBreakdown')}</span>
                  {diagnostics.quality.errorBreakdown.map((item) => (
                    <span className="assertion-chip" key={item.category}>
                      {t(ERROR_CATEGORY_KEYS[item.category] ?? 'evals.diagnostics.error.other')} × {item.count}
                    </span>
                  ))}
                </div>
              )}
            </section>
          )}

          <section className="panel-card">
            <div className="panel-head">
              <h2 className="panel-title">{t('evals.suites.title')}</h2>
              <button
                className="btn btn-primary btn-sm"
                onClick={() => {
                  setSuiteFormOpen((value) => !value);
                  setNotice('');
                }}
              >
                <Icon name="plus" size={14} /> {t('evals.newSuite')}
              </button>
            </div>
            <p className="panel-sub panel-sub-block">
              {t('evals.suites.description')}
            </p>
            {suiteFormOpen && (
              <form className="form-grid section-form" onSubmit={createSuite}>
                <div className="form-two">
                  <label className="field">
                    <span>{t('evals.suiteName')}</span>
                    <input
                      value={suiteName}
                      onChange={(event) => setSuiteName(event.target.value)}
                      placeholder={t('evals.suiteNamePlaceholder')}
                      required
                    />
                  </label>
                  <label className="field">
                    <span>{t('evals.suiteDesc')}</span>
                    <input
                      value={suiteDesc}
                      onChange={(event) => setSuiteDesc(event.target.value)}
                      placeholder={t('evals.suiteDescPlaceholder')}
                    />
                  </label>
                </div>
                <div className="form-actions">
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSuiteFormOpen(false)}>
                    {t('common.cancel')}
                  </button>
                  <button type="submit" className="btn btn-primary btn-sm">
                    {t('evals.createSuite')}
                  </button>
                </div>
              </form>
            )}
            {loading ? (
              <div className="empty-state compact">{t('evals.loadingSuites')}</div>
            ) : suites.length === 0 ? (
              <div className="empty-state compact">
                {t('evals.emptySuites')}
              </div>
            ) : (
              <div className="row-list">
                {suites.map((suite) => (
                  <div className={`row-card eval-suite-row ${suite.id === selectedId ? 'selected' : ''}`} key={suite.id}>
                    <div className="row-main">
                      <div className="row-title">
                        <button className="link-btn eval-suite-name" onClick={() => setSelectedId(suite.id)}>
                          {suite.name}
                        </button>
                        <span className="row-tag">{t('evals.caseCount', { count: suite.caseCount })}</span>
                      </div>
                      <div className="row-sub">
                        {suite.description || t('common.noDescription')} · {t('evals.updatedAt', { time: formatTime(suite.updatedAt, localeFor(lang)) })}
                      </div>
                    </div>
                    <div className="row-actions">
                      {suite.id === selectedId ? <span className="row-tag">{t('evals.current')}</span> : null}
                      <button className="btn btn-ghost btn-sm danger" onClick={() => void removeSuite(suite)}>
                        {t('common.delete')}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {selectedSuite && (
            <>
              <section className="panel-card">
                <div className="panel-head">
                  <h2 className="panel-title">{t('evals.casesTitle', { name: selectedSuite.name })}</h2>
                  <button
                    className="btn btn-primary btn-sm"
                    onClick={() => {
                      setCaseForm({ ...EMPTY_CASE_FORM, assertions: [{ type: 'contains', value: '' }] });
                      setNotice('');
                    }}
                  >
                    <Icon name="plus" size={14} /> {t('evals.newCase')}
                  </button>
                </div>
                {cases.length === 0 ? (
                  <div className="empty-state compact">{t('evals.emptyCases')}</div>
                ) : (
                  <div className="row-list">
                    {cases.map((item) => (
                      <div className="row-card" key={item.id}>
                        <div className="row-main">
                          <div className="row-title">
                            <span>{item.name}</span>
                            {!item.enabled && <span className="row-tag">{t('common.disabled')}</span>}
                            <span className="row-tag">
                              {item.agentId ? (agents.find((agent) => agent.id === item.agentId)?.name ?? t('evals.specifiedAssistant')) : t('evals.defaultAssistant')}
                            </span>
                            {item.modelId && (
                              <span className="row-tag">
                                {models.find((model) => model.id === item.modelId)?.name ?? t('evals.specifiedModel')}
                              </span>
                            )}
                          </div>
                          <div className="row-sub eval-case-input">{item.input}</div>
                          <div className="assertion-list">
                            {item.assertions.length === 0 ? (
                              <span className="assertion-chip">{t('evals.assertionSuccessOnly')}</span>
                            ) : (
                              item.assertions.map((assertion, index) => (
                                <AssertionBadge key={index} assertion={assertion} />
                              ))
                            )}
                          </div>
                        </div>
                        <div className="row-actions">
                          <button className="btn btn-ghost btn-sm" onClick={() => setCaseForm(formFromCase(item))}>
                            {t('common.edit')}
                          </button>
                          <button className="btn btn-ghost btn-sm danger" onClick={() => void removeCase(item)}>
                            {t('common.delete')}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {caseForm && (
                  <form className="form-grid section-form" onSubmit={saveCase}>
                    <div className="form-two">
                      <label className="field">
                        <span>{t('evals.caseName')}</span>
                        <input
                          value={caseForm.name}
                          onChange={(event) => setCaseForm({ ...caseForm, name: event.target.value })}
                          placeholder={t('evals.caseNamePlaceholder')}
                          required
                        />
                      </label>
                      <label className="field">
                        <span>{t('evals.caseAgent')}</span>
                        <Select
                          value={caseForm.agentId}
                          options={[
                            { value: '', label: t('automation.defaultAgent') },
                            ...agents.map((agent) => ({ value: agent.id, label: agent.name })),
                          ]}
                          onChange={(value) => setCaseForm({ ...caseForm, agentId: value })}
                          variant="field"
                          ariaLabel={t('evals.caseAgentLabel')}
                        />
                      </label>
                    </div>
                    <label className="field">
                      <span>{t('evals.caseInputLabel')}</span>
                      <textarea
                        rows={3}
                        value={caseForm.input}
                        onChange={(event) => setCaseForm({ ...caseForm, input: event.target.value })}
                        placeholder={t('evals.caseInputPlaceholder')}
                        required
                      />
                    </label>
                    <div className="form-two">
                      <label className="field">
                        <span>{t('evals.caseModelLabel')}</span>
                        <Select
                          value={caseForm.modelId}
                          options={[
                            { value: '', label: t('automation.followAssistant') },
                            ...models.map((model) => ({ value: model.id, label: model.name })),
                          ]}
                          onChange={(value) => setCaseForm({ ...caseForm, modelId: value })}
                          variant="field"
                          ariaLabel={t('evals.caseModelAria')}
                        />
                      </label>
                      <label className="field">
                        <span>{t('evals.caseWorkspace')}</span>
                        <Select
                          value={caseForm.workspaceId}
                          options={[
                            { value: '', label: t('automation.noWorkspace') },
                            ...workspaces.map((workspace) => ({ value: workspace.id, label: workspace.name })),
                          ]}
                          onChange={(value) => setCaseForm({ ...caseForm, workspaceId: value })}
                          variant="field"
                          ariaLabel={t('evals.caseWorkspaceAria')}
                        />
                      </label>
                    </div>
                    <div className="field">
                      <span>{t('evals.assertionsLabel')}</span>
                      <div className="assertion-editor">
                        {caseForm.assertions.map((assertion, index) => (
                          <div className="assertion-row" key={index}>
                            <Select
                              value={assertion.type}
                              options={ASSERTION_TYPES.map((type) => ({ value: type, label: t(ASSERTION_LABEL_KEYS[type]) }))}
                              onChange={(value) => updateAssertion(index, { type: value as EvalAssertionType })}
                              ariaLabel={t('evals.assertionType')}
                            />
                            <input
                              value={assertion.value}
                              onChange={(event) => updateAssertion(index, { value: event.target.value })}
                              placeholder={t(ASSERTION_PLACEHOLDER_KEYS[assertion.type])}
                            />
                            <button
                              type="button"
                              className="icon-btn danger"
                              title={t('evals.deleteAssertion')}
                              onClick={() =>
                                setCaseForm({
                                  ...caseForm,
                                  assertions: caseForm.assertions.filter((_item, i) => i !== index),
                                })
                              }
                            >
                              <Icon name="close" size={13} />
                            </button>
                          </div>
                        ))}
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() =>
                            setCaseForm({
                              ...caseForm,
                              assertions: [...caseForm.assertions, { type: 'contains', value: '' }],
                            })
                          }
                        >
                          <Icon name="plus" size={13} /> {t('evals.addAssertion')}
                        </button>
                      </div>
                    </div>
                    <label className="checkbox-row">
                      <input
                        type="checkbox"
                        checked={caseForm.enabled}
                        onChange={(event) => setCaseForm({ ...caseForm, enabled: event.target.checked })}
                      />
                      <span>{t('evals.enableCase')}</span>
                    </label>
                    <div className="form-actions">
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setCaseForm(null)}>
                        {t('common.cancel')}
                      </button>
                      <button type="submit" className="btn btn-primary btn-sm" disabled={savingCase}>
                        {savingCase ? t('common.saving') : caseForm.id ? t('evals.saveCase') : t('evals.createCase')}
                      </button>
                    </div>
                  </form>
                )}
              </section>

              <section className="panel-card">
                <div className="panel-head">
                  <h2 className="panel-title">{t('evals.run.title')}</h2>
                  <div className="eval-run-actions">
                    <Select
                      value={overrideModelId}
                      options={[
                        { value: '', label: t('evals.run.modelFollow') },
                        ...models.map((model) => ({ value: model.id, label: t('evals.run.modelOverride', { name: model.name }) })),
                      ]}
                      onChange={setOverrideModelId}
                      ariaLabel={t('evals.run.modelAria')}
                      size="sm"
                    />
                    <button className="btn btn-primary btn-sm" onClick={() => void runSuite()} disabled={running || cases.length === 0}>
                      {running ? t('evals.run.running') : t('evals.run.button', { count: cases.filter((item) => item.enabled).length })}
                    </button>
                  </div>
                </div>
                <p className="panel-sub panel-sub-block">
                  {t('evals.run.terminalHintPrefix')}<span className="mono">pnpm eval -- --suite {selectedSuite.name}</span>
                  {t('evals.run.terminalHintSuffix', { out: '--out report.md' })}
                </p>

                {currentRun && (
                  <div className="eval-current-run">
                    <div className="eval-run-summary">
                      <div>
                        <span className={`status-pill ${currentRun.passed === currentRun.total && currentRun.total > 0 ? 'connected' : 'error'}`}>
                          {t('evals.run.passedCount', { passed: currentRun.passed, total: currentRun.total })}
                        </span>
                        <span className="eval-run-id mono">{currentRun.id}</span>
                      </div>
                      <div className="row-actions">
                        <button className="btn btn-ghost btn-sm" onClick={() => void exportReport(currentRun.id, 'markdown')}>
                          {t('evals.run.exportMd')}
                        </button>
                        <button className="btn btn-ghost btn-sm" onClick={() => void exportReport(currentRun.id, 'json')}>
                          JSON
                        </button>
                      </div>
                    </div>
                    {currentRun.summary && <div className="row-sub">{currentRun.summary}</div>}
                    <div className="eval-results">
                      {currentRun.results.map((result) => (
                        <CaseResultCard key={result.caseId} result={result} />
                      ))}
                    </div>
                  </div>
                )}

                <div className="eval-history">
                  <div className="sub-details-title">{t('evals.run.history')}</div>
                  {runs.length === 0 ? (
                    <div className="row-sub">{t('evals.run.emptyHistory')}</div>
                  ) : (
                    <div className="row-list">
                      {runs.map((run) => (
                        <div className={`row-card eval-history-row ${currentRun?.id === run.id ? 'selected' : ''}`} key={run.id}>
                          <div className="row-main">
                            <div className="row-title">
                              <span className={`status-pill ${run.passed === run.total && run.total > 0 ? 'connected' : 'error'}`}>
                                {run.passed}/{run.total}
                              </span>
                              <span>{formatTime(run.startedAt, localeFor(lang))}</span>
                              <span className="mono muted-text">{run.id}</span>
                            </div>
                            <div className="row-sub">{run.summary ?? '—'}</div>
                          </div>
                          <div className="row-actions">
                            <button className="btn btn-ghost btn-sm" onClick={() => void viewRun(run.id)}>
                              {t('evals.run.viewResult')}
                            </button>
                            <button className="btn btn-ghost btn-sm" onClick={() => void exportReport(run.id, 'markdown')}>
                              MD
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
