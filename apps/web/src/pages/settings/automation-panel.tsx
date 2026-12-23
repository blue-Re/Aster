import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api';
import { Icon } from '../../components/icons';
import { Select } from '../../components/select';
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

function describeSchedule(item: Automation): string {
  if (item.scheduleKind === 'interval') return `每 ${item.intervalMinutes ?? '?'} 分钟`;
  if (item.scheduleKind === 'daily') return `每天 ${item.dailyTime ?? '??:??'}`;
  return '仅手动触发';
}

const STATUS_LABELS: Record<string, string> = {
  succeeded: '成功',
  failed: '失败',
  running: '运行中',
  cancelled: '已取消',
};

function formatTime(iso: string | null): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString([], { hour12: false });
}

export function AutomationPanel() {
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
      setError(reason?.message ?? '加载自动化任务失败');
    } finally {
      setLoading(false);
    }
  }, []);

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
      setError(reason?.message ?? '加载运行记录失败');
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
      setNotice(`已保存自动化任务：${saved.name}`);
    } catch (reason: any) {
      setError(reason?.message ?? '保存失败');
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
      setError(reason?.message ?? '执行失败');
    } finally {
      setRunningId('');
    }
  };

  const toggleEnabled = async (item: Automation) => {
    try {
      await api.updateAutomation(item.id, { enabled: !item.enabled });
      await load();
    } catch (reason: any) {
      setError(reason?.message ?? '更新失败');
    }
  };

  const remove = async (item: Automation) => {
    if (!window.confirm(`删除自动化任务「${item.name}」？`)) return;
    try {
      await api.deleteAutomation(item.id);
      await load();
      setNotice(`已删除：${item.name}`);
    } catch (reason: any) {
      setError(reason?.message ?? '删除失败');
    }
  };

  return (
    <div className="stack">
      <section className="panel-card">
        <div className="panel-head">
          <h2 className="panel-title">自动化任务</h2>
          <button
            className="btn btn-primary btn-sm"
            onClick={() => {
              setForm({ ...EMPTY_FORM });
              setNotice('');
              setError('');
            }}
          >
            <Icon name="plus" size={14} /> 新建任务
          </button>
        </div>
        <p className="panel-sub panel-sub-block">
          到点的任务会在后台新建一个独立会话并运行（标题为「任务名 · 时间」），运行记录保留在这里。无人值守，因此权限模式只能选「只读」或「自动」；调度器每 30 秒检查一次到期任务。也可以随时「立即运行」。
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
          <div className="empty-state compact">正在加载自动化任务…</div>
        ) : items.length === 0 ? (
          <div className="empty-state compact">
            还没有自动化任务。可以创建「每天早上总结未读邮件」「每小时检查一次服务状态」这类固定任务。
          </div>
        ) : (
          <div className="row-list">
            {items.map((item) => (
              <div className="row-card automation-row" key={item.id}>
                <div className="row-main">
                  <div className="row-title">
                    <span>{item.name}</span>
                    <span className="row-tag">{describeSchedule(item)}</span>
                    <span className="row-tag">{item.permissionMode === 'auto' ? '自动权限' : '只读权限'}</span>
                    {!item.enabled && <span className="row-tag">已停用</span>}
                    {item.lastStatus && (
                      <span className={`status-pill ${item.lastStatus === 'succeeded' ? 'connected' : item.lastStatus === 'failed' ? 'error' : 'unknown'}`}>
                        上次{STATUS_LABELS[item.lastStatus] ?? item.lastStatus}
                      </span>
                    )}
                  </div>
                  <div className="row-sub automation-prompt">{item.prompt}</div>
                  <div className="row-sub">
                    已运行 {item.runCount} 次
                    {item.lastRunAt ? ` · 最近 ${formatTime(item.lastRunAt)}` : ''}
                    {item.enabled && item.nextRunAt ? ` · 下次 ${formatTime(item.nextRunAt)}` : ''}
                    {item.lastError ? ` · 错误：${item.lastError}` : ''}
                  </div>
                  {runResult && runResult.automationId === item.id && (
                    <div className={`test-result ${runResult.ok ? 'ok' : 'err'}`}>
                      <div className="run-result-body">
                        <div>
                          <strong>{runResult.ok ? '运行成功' : `运行${STATUS_LABELS[runResult.status] ?? runResult.status}`}</strong>
                          {runResult.error ? `：${runResult.error}` : ''}
                        </div>
                        {runResult.output && <pre className="run-result-output">{runResult.output.slice(0, 1200)}</pre>}
                        {runResult.conversationId && (
                          <Link className="link-btn" to={`/chat/${runResult.conversationId}`}>
                            打开这次运行的会话 →
                          </Link>
                        )}
                      </div>
                    </div>
                  )}
                  {expandedId === item.id && (
                    <div className="automation-runs">
                      {(runsByAutomation[item.id] ?? []).length === 0 ? (
                        <div className="row-sub">还没有运行记录。</div>
                      ) : (
                        (runsByAutomation[item.id] ?? []).map((run) => (
                          <div className="automation-run-row" key={run.id}>
                            <span className={`tool-dot ${run.status === 'succeeded' ? 'ok' : run.status === 'running' ? 'pending' : 'failed'}`} />
                            <span>{formatTime(run.startedAt)}</span>
                            <span>{run.trigger === 'manual' ? '手动' : '定时'}</span>
                            <span>{STATUS_LABELS[run.status] ?? run.status}</span>
                            {run.conversationId ? (
                              <Link className="link-btn" to={`/chat/${run.conversationId}`}>
                                查看会话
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
                    {runningId === item.id ? '运行中…' : '立即运行'}
                  </button>
                  <button className="btn btn-ghost btn-sm" onClick={() => toggleRuns(item.id)}>
                    {expandedId === item.id ? '收起记录' : '运行记录'}
                  </button>
                  <button className="btn btn-ghost btn-sm" onClick={() => void toggleEnabled(item)}>
                    {item.enabled ? '停用' : '启用'}
                  </button>
                  <button
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      setForm(formFrom(item));
                      setNotice('');
                      setError('');
                    }}
                  >
                    编辑
                  </button>
                  <button className="btn btn-ghost btn-sm danger" onClick={() => void remove(item)}>
                    删除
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
            <h2 className="panel-title">{form.id ? '编辑自动化任务' : '新建自动化任务'}</h2>
            <button className="link-btn" onClick={() => setForm(null)}>
              取消
            </button>
          </div>
          <form className="form-grid" onSubmit={save}>
            <label className="field">
              <span>任务名称</span>
              <input
                value={form.name}
                onChange={(event) => setForm({ ...form, name: event.target.value })}
                placeholder="例如：每日站会纪要"
                required
              />
            </label>
            <label className="field">
              <span>要执行的指令（每次运行都会把它当作新对话的第一条消息）</span>
              <textarea
                rows={4}
                value={form.prompt}
                onChange={(event) => setForm({ ...form, prompt: event.target.value })}
                placeholder="例如：检查当前工作区的 git 状态与未提交改动，按优先级整理成一份简报。"
                required
              />
            </label>
            <div className="form-two">
              <label className="field">
                <span>助手</span>
                <Select
                  value={form.agentId}
                  options={[
                    { value: '', label: '默认（第一个启用的助手）' },
                    ...agents.map((agent) => ({ value: agent.id, label: agent.name })),
                  ]}
                  onChange={(value) => setForm({ ...form, agentId: value })}
                  variant="field"
                  ariaLabel="选择助手"
                />
              </label>
              <label className="field">
                <span>模型</span>
                <Select
                  value={form.modelId}
                  options={[
                    { value: '', label: '跟随助手' },
                    ...models.map((model) => ({ value: model.id, label: model.name })),
                  ]}
                  onChange={(value) => setForm({ ...form, modelId: value })}
                  variant="field"
                  ariaLabel="选择模型"
                />
              </label>
            </div>
            <div className="form-two">
              <label className="field">
                <span>调度方式</span>
                <Select
                  value={form.scheduleKind}
                  options={[
                    { value: 'manual', label: '仅手动触发' },
                    { value: 'interval', label: '固定间隔' },
                    { value: 'daily', label: '每天固定时间' },
                  ]}
                  onChange={(value) => setForm({ ...form, scheduleKind: value as AutomationScheduleKind })}
                  variant="field"
                  ariaLabel="调度方式"
                />
              </label>
              {form.scheduleKind === 'interval' && (
                <label className="field">
                  <span>间隔（分钟，1–10080）</span>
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
                  <span>每天执行时间（HH:MM，本地时间）</span>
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
                  <span>工作区（可选）</span>
                  <Select
                    value={form.workspaceId}
                    options={[
                      { value: '', label: '不绑定工作区' },
                      ...workspaces.map((workspace) => ({ value: workspace.id, label: workspace.name })),
                    ]}
                    onChange={(value) => setForm({ ...form, workspaceId: value })}
                    variant="field"
                    ariaLabel="选择工作区"
                  />
                </label>
              )}
            </div>
            {form.scheduleKind !== 'manual' && (
              <label className="field">
                <span>工作区（可选）</span>
                <Select
                  value={form.workspaceId}
                  options={[
                    { value: '', label: '不绑定工作区' },
                    ...workspaces.map((workspace) => ({ value: workspace.id, label: workspace.name })),
                  ]}
                  onChange={(value) => setForm({ ...form, workspaceId: value })}
                  variant="field"
                  ariaLabel="选择工作区"
                />
              </label>
            )}
            <div className="form-two">
              <label className="field">
                <span>权限模式（无人值守，不能逐次审批）</span>
                <Select
                  value={form.permissionMode}
                  options={[
                    { value: 'readonly', label: '只读（推荐）' },
                    { value: 'auto', label: '自动（可写文件 / 执行命令）' },
                  ]}
                  onChange={(value) => setForm({ ...form, permissionMode: value === 'auto' ? 'auto' : 'readonly' })}
                  variant="field"
                  ariaLabel="权限模式"
                />
              </label>
              <label className="checkbox-row checkbox-row-field">
                <input
                  type="checkbox"
                  checked={form.enabled}
                  onChange={(event) => setForm({ ...form, enabled: event.target.checked })}
                />
                <span>启用任务（到点自动运行）</span>
              </label>
            </div>
            <div className="form-actions">
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setForm(null)}>
                取消
              </button>
              <button type="submit" className="btn btn-primary btn-sm" disabled={saving}>
                {saving ? '保存中…' : '保存任务'}
              </button>
            </div>
          </form>
        </section>
      )}
    </div>
  );
}
