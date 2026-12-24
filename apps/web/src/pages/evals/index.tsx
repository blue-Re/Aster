import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api';
import { Icon } from '../../components/icons';
import { Select } from '../../components/select';
import { useI18n } from '../../lib/i18n';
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

const ASSERTION_LABELS: Record<EvalAssertionType, string> = {
  contains: '包含文本',
  not_contains: '不包含文本',
  regex: '匹配正则',
  tool_used: '调用了工具',
  tool_not_used: '未调用工具',
};

const ASSERTION_TYPES = Object.keys(ASSERTION_LABELS) as EvalAssertionType[];

const ASSERTION_PLACEHOLDERS: Record<EvalAssertionType, string> = {
  contains: '输出中必须出现的文本',
  not_contains: '输出中不能出现的文本',
  regex: '正则表达式（忽略大小写）',
  tool_used: '工具名，例如 calculator',
  tool_not_used: '工具名，例如 run_command',
};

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

function formatTime(iso: string | null): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString([], { hour12: false });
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
  return (
    <span className="assertion-chip">
      <span className="assertion-type">{ASSERTION_LABELS[assertion.type] ?? assertion.type}</span>
      <span className="mono">{assertion.value}</span>
    </span>
  );
}

function CaseResultCard({ result }: { result: EvalCaseResult }) {
  return (
    <div className={`eval-result ${result.passed ? 'passed' : 'failed'}`}>
      <div className="eval-result-head">
        <span className={`status-pill ${result.passed ? 'connected' : 'error'}`}>{result.passed ? '通过' : '未通过'}</span>
        <strong>{result.name}</strong>
        <span className="eval-result-meta">
          {result.status} · {result.durationMs} ms
          {result.tools.length > 0 ? ` · 工具：${result.tools.join('、')}` : ' · 未调用工具'}
        </span>
      </div>
      <div className="eval-result-input">
        <span className="muted-text">输入：</span>
        {result.input}
      </div>
      {result.checks.length > 0 && (
        <div className="eval-checks">
          {result.checks.map((check, index) => (
            <div className={`eval-check ${check.passed ? 'ok' : 'bad'}`} key={index}>
              <span>{check.passed ? '✓' : '✗'}</span>
              <span>
                {ASSERTION_LABELS[check.type as EvalAssertionType] ?? check.type}：<span className="mono">{check.value}</span>
              </span>
              {!check.passed && check.detail ? <span className="eval-check-detail">（{check.detail}）</span> : null}
            </div>
          ))}
        </div>
      )}
      {result.error && <div className="error-inline">{result.error}</div>}
      <details className="sub-details" open={!result.passed}>
        <summary>查看输出</summary>
        <pre className="template-preview">{result.output || '（无输出）'}</pre>
      </details>
      {result.conversationId && (
        <div className="eval-result-links">
          <Link className="link-btn" to={`/chat/${result.conversationId}`}>
            打开会话 →
          </Link>
          {result.runId && <span className="mono muted-text">{result.runId}</span>}
        </div>
      )}
    </div>
  );
}

export function EvalsPage() {
  const { t } = useI18n();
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
      setError(reason?.message ?? '加载评测套件失败');
    } finally {
      setLoading(false);
    }
  }, []);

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
      setError(reason?.message ?? '加载用例失败');
    }
  }, []);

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
      setNotice(`已创建评测套件：${created.name}`);
    } catch (reason: any) {
      setError(reason?.message ?? '创建套件失败');
    }
  };

  const removeSuite = async (suite: EvalSuite) => {
    if (!window.confirm(`删除评测套件「${suite.name}」及其全部用例与运行记录？`)) return;
    try {
      await api.deleteEvalSuite(suite.id);
      await loadSuites();
      setNotice(`已删除套件：${suite.name}`);
    } catch (reason: any) {
      setError(reason?.message ?? '删除套件失败');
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
      setNotice(caseForm.id ? '用例已更新' : '用例已创建');
    } catch (reason: any) {
      setError(reason?.message ?? '保存用例失败');
    } finally {
      setSavingCase(false);
    }
  };

  const removeCase = async (item: EvalCase) => {
    if (!window.confirm(`删除用例「${item.name}」？`)) return;
    try {
      await api.deleteEvalCase(item.id);
      await loadSuiteDetail(selectedId);
      await loadSuites();
    } catch (reason: any) {
      setError(reason?.message ?? '删除用例失败');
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
      setNotice(`评测完成：${run.passed}/${run.total} 通过`);
    } catch (reason: any) {
      setError(reason?.message ?? '运行评测失败');
    } finally {
      setRunning(false);
    }
  };

  const viewRun = async (id: string) => {
    try {
      setCurrentRun(await api.evalRun(id));
    } catch (reason: any) {
      setError(reason?.message ?? '加载评测结果失败');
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
      setError(reason?.message ?? '导出报告失败');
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
            <button onClick={() => setError('')} title="关闭">
              <Icon name="close" size={14} />
            </button>
          </div>
        )}
        {notice && (
          <div className="test-result ok chat-notice">
            <span>{notice}</span>
            <button onClick={() => setNotice('')} title="关闭">
              <Icon name="close" size={13} />
            </button>
          </div>
        )}

        <div className="stack">
          {diagnostics && (
            <section className="panel-card">
              <div className="panel-head">
                <h2 className="panel-title">Harness 运行体检</h2>
                <span className="panel-sub">最近 {diagnostics.quality.windowDays} 天 · 用同一组任务持续对比</span>
              </div>
              <p className="panel-note">
                这里只统计本机真实运行记录，不代表与其它产品的绝对排名。比较 Harness 时应固定同一模型、同一任务集和同一环境，再看任务完成率、延迟与失败恢复。
              </p>
              <div className="stat-grid diagnostics-stat-grid">
                <div className="stat">
                  <span>任务成功率</span>
                  <strong>
                    {diagnostics.quality.successRate === null
                      ? '—'
                      : `${Math.round(diagnostics.quality.successRate * 100)}%`}
                  </strong>
                  <small>
                    {diagnostics.quality.succeeded} 成功 / {diagnostics.quality.totalRuns} 次运行
                  </small>
                </div>
                <div className="stat">
                  <span>P50 响应</span>
                  <strong>{formatDurationMs(diagnostics.quality.p50DurationMs)}</strong>
                  <small>已完成运行的耗时中位数</small>
                </div>
                <div className="stat">
                  <span>P95 响应</span>
                  <strong>{formatDurationMs(diagnostics.quality.p95DurationMs)}</strong>
                  <small>用于观察长尾边界</small>
                </div>
                <div className="stat">
                  <span>平均工具步骤</span>
                  <strong>{diagnostics.quality.avgToolSteps}</strong>
                  <small>
                    失败 {diagnostics.quality.failed} · 取消 {diagnostics.quality.cancelled}
                  </small>
                </div>
              </div>
              <div className="diagnostic-capabilities">
                <span className="diagnostic-item">
                  <span className={`status-pill ${diagnostics.capabilities.models.enabled > 0 ? 'connected' : 'unknown'}`}>
                    模型 {diagnostics.capabilities.models.enabled}/{diagnostics.capabilities.models.total}
                  </span>
                  <small>{diagnostics.capabilities.models.toolCapable} 个支持工具调用</small>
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
                      ? '当前平台不支持'
                      : diagnostics.capabilities.computer.backend === 'windows'
                        ? diagnostics.capabilities.computer.powershellAvailable
                          ? 'Windows 适配器已就绪，待真机复验'
                          : 'PowerShell 不可用'
                        : diagnostics.capabilities.computer.accessibilityTrusted
                          ? 'macOS 权限已就绪'
                          : '需要系统权限'}
                  </small>
                </span>
                <span className="diagnostic-item">
                  <span className={`status-pill ${diagnostics.capabilities.ssh.available ? 'connected' : 'error'}`}>
                    SSH
                  </span>
                  <small>{diagnostics.capabilities.ssh.available ? '远程执行可用' : '未检测到 SSH 客户端'}</small>
                </span>
                <span className="diagnostic-item">
                  <span className="status-pill unknown">知识库</span>
                  <small>
                    {diagnostics.capabilities.knowledge.documents} 篇资料 · {diagnostics.capabilities.knowledge.chunks} 个片段
                    {diagnostics.capabilities.knowledge.failedDocuments > 0
                      ? ` · ${diagnostics.capabilities.knowledge.failedDocuments} 篇需重试`
                      : ''}
                  </small>
                </span>
                <span className="diagnostic-item">
                  <span className={`status-pill ${diagnostics.capabilities.rules.enabled ? 'connected' : 'disabled'}`}>
                    规则
                  </span>
                  <small>
                    {diagnostics.capabilities.rules.enabled
                      ? `${diagnostics.capabilities.rules.files} 个全局规则文件 · ${diagnostics.capabilities.rules.workspaceCount} 个工作区`
                      : '已关闭'}
                  </small>
                </span>
                <span className="diagnostic-item">
                  <span className="status-pill unknown">记忆</span>
                  <small>{diagnostics.capabilities.memory.active} 条有效记忆</small>
                </span>
              </div>
              {diagnostics.quality.errorBreakdown.length > 0 && (
                <div className="diagnostic-errors">
                  <span className="muted-text">失败分类：</span>
                  {diagnostics.quality.errorBreakdown.map((item) => (
                    <span className="assertion-chip" key={item.category}>
                      {item.label} × {item.count}
                    </span>
                  ))}
                </div>
              )}
            </section>
          )}

          <section className="panel-card">
            <div className="panel-head">
              <h2 className="panel-title">评测套件</h2>
              <button
                className="btn btn-primary btn-sm"
                onClick={() => {
                  setSuiteFormOpen((value) => !value);
                  setNotice('');
                }}
              >
                <Icon name="plus" size={14} /> 新建套件
              </button>
            </div>
            <p className="panel-sub panel-sub-block">
              每个用例会新建独立会话运行一次（权限模式固定为「自动」、不写记忆），检查输出与工具调用是否满足断言。断言类型：
              contains / not_contains / regex / tool_used / tool_not_used；没有断言时仅要求运行成功。评测结果会保留会话，可点开查看完整轨迹。
            </p>
            {suiteFormOpen && (
              <form className="form-grid section-form" onSubmit={createSuite}>
                <div className="form-two">
                  <label className="field">
                    <span>套件名称</span>
                    <input
                      value={suiteName}
                      onChange={(event) => setSuiteName(event.target.value)}
                      placeholder="例如：核心回归"
                      required
                    />
                  </label>
                  <label className="field">
                    <span>描述（可选）</span>
                    <input
                      value={suiteDesc}
                      onChange={(event) => setSuiteDesc(event.target.value)}
                      placeholder="这组用例覆盖什么能力"
                    />
                  </label>
                </div>
                <div className="form-actions">
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSuiteFormOpen(false)}>
                    取消
                  </button>
                  <button type="submit" className="btn btn-primary btn-sm">
                    创建套件
                  </button>
                </div>
              </form>
            )}
            {loading ? (
              <div className="empty-state compact">正在加载评测套件…</div>
            ) : suites.length === 0 ? (
              <div className="empty-state compact">
                还没有评测套件。点击「新建套件」，例如「核心回归」：把「计算 128×42 必须调用 calculator 且答案包含 5376」这类验收标准写成用例。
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
                        <span className="row-tag">{suite.caseCount} 个用例</span>
                      </div>
                      <div className="row-sub">
                        {suite.description || '（无描述）'} · 更新于 {formatTime(suite.updatedAt)}
                      </div>
                    </div>
                    <div className="row-actions">
                      {suite.id === selectedId ? <span className="row-tag">当前</span> : null}
                      <button className="btn btn-ghost btn-sm danger" onClick={() => void removeSuite(suite)}>
                        删除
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
                  <h2 className="panel-title">用例 · {selectedSuite.name}</h2>
                  <button
                    className="btn btn-primary btn-sm"
                    onClick={() => {
                      setCaseForm({ ...EMPTY_CASE_FORM, assertions: [{ type: 'contains', value: '' }] });
                      setNotice('');
                    }}
                  >
                    <Icon name="plus" size={14} /> 新建用例
                  </button>
                </div>
                {cases.length === 0 ? (
                  <div className="empty-state compact">这个套件还没有用例。</div>
                ) : (
                  <div className="row-list">
                    {cases.map((item) => (
                      <div className="row-card" key={item.id}>
                        <div className="row-main">
                          <div className="row-title">
                            <span>{item.name}</span>
                            {!item.enabled && <span className="row-tag">已停用</span>}
                            <span className="row-tag">
                              {item.agentId ? (agents.find((agent) => agent.id === item.agentId)?.name ?? '指定助手') : '默认助手'}
                            </span>
                            {item.modelId && (
                              <span className="row-tag">
                                {models.find((model) => model.id === item.modelId)?.name ?? '指定模型'}
                              </span>
                            )}
                          </div>
                          <div className="row-sub eval-case-input">{item.input}</div>
                          <div className="assertion-list">
                            {item.assertions.length === 0 ? (
                              <span className="assertion-chip">仅要求运行成功</span>
                            ) : (
                              item.assertions.map((assertion, index) => (
                                <AssertionBadge key={index} assertion={assertion} />
                              ))
                            )}
                          </div>
                        </div>
                        <div className="row-actions">
                          <button className="btn btn-ghost btn-sm" onClick={() => setCaseForm(formFromCase(item))}>
                            编辑
                          </button>
                          <button className="btn btn-ghost btn-sm danger" onClick={() => void removeCase(item)}>
                            删除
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
                        <span>用例名称</span>
                        <input
                          value={caseForm.name}
                          onChange={(event) => setCaseForm({ ...caseForm, name: event.target.value })}
                          placeholder="例如：计算题必须调用 calculator"
                          required
                        />
                      </label>
                      <label className="field">
                        <span>助手</span>
                        <Select
                          value={caseForm.agentId}
                          options={[
                            { value: '', label: '默认（第一个启用的助手）' },
                            ...agents.map((agent) => ({ value: agent.id, label: agent.name })),
                          ]}
                          onChange={(value) => setCaseForm({ ...caseForm, agentId: value })}
                          variant="field"
                          ariaLabel="用例助手"
                        />
                      </label>
                    </div>
                    <label className="field">
                      <span>输入（发送给助手的消息）</span>
                      <textarea
                        rows={3}
                        value={caseForm.input}
                        onChange={(event) => setCaseForm({ ...caseForm, input: event.target.value })}
                        placeholder="例如：请计算 128 * 42，并说明计算过程。"
                        required
                      />
                    </label>
                    <div className="form-two">
                      <label className="field">
                        <span>模型（可选，覆盖助手模型）</span>
                        <Select
                          value={caseForm.modelId}
                          options={[
                            { value: '', label: '跟随助手' },
                            ...models.map((model) => ({ value: model.id, label: model.name })),
                          ]}
                          onChange={(value) => setCaseForm({ ...caseForm, modelId: value })}
                          variant="field"
                          ariaLabel="用例模型"
                        />
                      </label>
                      <label className="field">
                        <span>工作区（可选）</span>
                        <Select
                          value={caseForm.workspaceId}
                          options={[
                            { value: '', label: '不绑定工作区' },
                            ...workspaces.map((workspace) => ({ value: workspace.id, label: workspace.name })),
                          ]}
                          onChange={(value) => setCaseForm({ ...caseForm, workspaceId: value })}
                          variant="field"
                          ariaLabel="用例工作区"
                        />
                      </label>
                    </div>
                    <div className="field">
                      <span>断言（全部满足才算通过）</span>
                      <div className="assertion-editor">
                        {caseForm.assertions.map((assertion, index) => (
                          <div className="assertion-row" key={index}>
                            <Select
                              value={assertion.type}
                              options={ASSERTION_TYPES.map((type) => ({ value: type, label: ASSERTION_LABELS[type] }))}
                              onChange={(value) => updateAssertion(index, { type: value as EvalAssertionType })}
                              ariaLabel="断言类型"
                            />
                            <input
                              value={assertion.value}
                              onChange={(event) => updateAssertion(index, { value: event.target.value })}
                              placeholder={ASSERTION_PLACEHOLDERS[assertion.type]}
                            />
                            <button
                              type="button"
                              className="icon-btn danger"
                              title="删除断言"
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
                          <Icon name="plus" size={13} /> 添加断言
                        </button>
                      </div>
                    </div>
                    <label className="checkbox-row">
                      <input
                        type="checkbox"
                        checked={caseForm.enabled}
                        onChange={(event) => setCaseForm({ ...caseForm, enabled: event.target.checked })}
                      />
                      <span>启用这个用例</span>
                    </label>
                    <div className="form-actions">
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setCaseForm(null)}>
                        取消
                      </button>
                      <button type="submit" className="btn btn-primary btn-sm" disabled={savingCase}>
                        {savingCase ? '保存中…' : caseForm.id ? '保存用例' : '创建用例'}
                      </button>
                    </div>
                  </form>
                )}
              </section>

              <section className="panel-card">
                <div className="panel-head">
                  <h2 className="panel-title">运行评测</h2>
                  <div className="eval-run-actions">
                    <Select
                      value={overrideModelId}
                      options={[
                        { value: '', label: '模型：跟随用例 / 助手' },
                        ...models.map((model) => ({ value: model.id, label: `模型：${model.name}` })),
                      ]}
                      onChange={setOverrideModelId}
                      ariaLabel="覆盖模型"
                      size="sm"
                    />
                    <button className="btn btn-primary btn-sm" onClick={() => void runSuite()} disabled={running || cases.length === 0}>
                      {running ? '评测运行中…' : `运行评测（${cases.filter((item) => item.enabled).length} 个用例）`}
                    </button>
                  </div>
                </div>
                <p className="panel-sub panel-sub-block">
                  也可以在终端重复执行：<span className="mono">pnpm eval -- --suite {selectedSuite.name}</span>
                  （加 <span className="mono">--out report.md</span> 写出报告；全部通过时退出码 0，否则 1）。
                </p>

                {currentRun && (
                  <div className="eval-current-run">
                    <div className="eval-run-summary">
                      <div>
                        <span className={`status-pill ${currentRun.passed === currentRun.total && currentRun.total > 0 ? 'connected' : 'error'}`}>
                          {currentRun.passed}/{currentRun.total} 通过
                        </span>
                        <span className="eval-run-id mono">{currentRun.id}</span>
                      </div>
                      <div className="row-actions">
                        <button className="btn btn-ghost btn-sm" onClick={() => void exportReport(currentRun.id, 'markdown')}>
                          导出报告 MD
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
                  <div className="sub-details-title">历史运行</div>
                  {runs.length === 0 ? (
                    <div className="row-sub">还没有运行记录。点击右上角「运行评测」开始。</div>
                  ) : (
                    <div className="row-list">
                      {runs.map((run) => (
                        <div className={`row-card eval-history-row ${currentRun?.id === run.id ? 'selected' : ''}`} key={run.id}>
                          <div className="row-main">
                            <div className="row-title">
                              <span className={`status-pill ${run.passed === run.total && run.total > 0 ? 'connected' : 'error'}`}>
                                {run.passed}/{run.total}
                              </span>
                              <span>{formatTime(run.startedAt)}</span>
                              <span className="mono muted-text">{run.id}</span>
                            </div>
                            <div className="row-sub">{run.summary ?? '—'}</div>
                          </div>
                          <div className="row-actions">
                            <button className="btn btn-ghost btn-sm" onClick={() => void viewRun(run.id)}>
                              查看结果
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
