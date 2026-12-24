import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { api } from '../../api';
import { Icon } from '../../components/icons';
import { Select } from '../../components/select';
import type {
  CommandInfo,
  McpServer,
  McpTestResult,
  PluginCatalogSummary,
  RuleItem,
  SkillInfo,
  Workspace,
} from '../../types';

type Section = 'mcp' | 'skills' | 'commands' | 'rules' | 'plugins';

const SECTIONS: Array<{ id: Section; label: string }> = [
  { id: 'mcp', label: 'MCP 服务' },
  { id: 'skills', label: '技能' },
  { id: 'commands', label: '命令' },
  { id: 'rules', label: '规则' },
  { id: 'plugins', label: '插件' },
];

function downloadJsonFile(filename: string, text: string): void {
  const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function parseLines(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function parseKeyValue(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of parseLines(raw)) {
    const index = line.indexOf('=');
    if (index <= 0) continue;
    out[line.slice(0, index).trim()] = line.slice(index + 1).trim();
  }
  return out;
}

function parseHeaders(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of parseLines(raw)) {
    const index = line.indexOf(':');
    if (index <= 0) continue;
    out[line.slice(0, index).trim()] = line.slice(index + 1).trim();
  }
  return out;
}

function formatKeyValue(record: Record<string, string>): string {
  return Object.entries(record)
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
}

function formatHeaders(record: Record<string, string>): string {
  return Object.entries(record)
    .map(([key, value]) => `${key}: ${value}`)
    .join('\n');
}

function formatTime(iso: string | null): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString([], { hour12: false });
}

/* ------------------------------------------------------------------ */
/* MCP 服务                                                            */
/* ------------------------------------------------------------------ */

type McpForm = {
  id: string;
  name: string;
  description: string;
  transport: 'stdio' | 'http';
  command: string;
  argsText: string;
  envText: string;
  cwd: string;
  url: string;
  headersText: string;
  enabled: boolean;
};

const EMPTY_MCP_FORM: McpForm = {
  id: '',
  name: '',
  description: '',
  transport: 'stdio',
  command: '',
  argsText: '',
  envText: '',
  cwd: '',
  url: '',
  headersText: '',
  enabled: true,
};

function mcpFormFrom(server: McpServer): McpForm {
  return {
    id: server.id,
    name: server.name,
    description: server.description,
    transport: server.transport,
    command: server.command ?? '',
    argsText: server.args.join('\n'),
    envText: formatKeyValue(server.env),
    cwd: server.cwd ?? '',
    url: server.url ?? '',
    headersText: formatHeaders(server.headers),
    enabled: server.enabled,
  };
}

function mcpTransportPayload(form: McpForm) {
  return {
    transport: form.transport,
    command: form.transport === 'stdio' ? form.command.trim() || null : null,
    args: form.transport === 'stdio' ? parseLines(form.argsText) : [],
    env: form.transport === 'stdio' ? parseKeyValue(form.envText) : {},
    cwd: form.transport === 'stdio' && form.cwd.trim() ? form.cwd.trim() : null,
    url: form.transport === 'http' ? form.url.trim() : null,
    headers: form.transport === 'http' ? parseHeaders(form.headersText) : {},
  };
}

const MCP_STATUS_LABEL: Record<string, string> = {
  connected: '已连接',
  error: '连接失败',
  disabled: '已停用',
  unknown: '未连接',
};

function McpSection() {
  const [servers, setServers] = useState<McpServer[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [form, setForm] = useState<McpForm | null>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<McpTestResult | null>(null);
  const [busyId, setBusyId] = useState('');
  const [resourceView, setResourceView] = useState<{ server: string; uri: string; text: string } | null>(null);
  const [resourceError, setResourceError] = useState('');

  const load = useCallback(async () => {
    try {
      setServers(await api.mcpServers());
      setError('');
    } catch (reason: any) {
      setError(reason?.message ?? '加载 MCP 服务失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const refreshOne = async (id: string) => {
    setBusyId(id);
    setResourceError('');
    try {
      const result = await api.refreshMcpServer(id);
      await load();
      if (result.ok) setNotice(`已刷新：${result.server?.name ?? ''}（${result.server?.tools.length ?? 0} 个工具）`);
      else setError(result.error ?? '刷新失败');
    } catch (reason: any) {
      setError(reason?.message ?? '刷新失败');
    } finally {
      setBusyId('');
    }
  };

  const toggleOne = async (server: McpServer) => {
    setBusyId(server.id);
    setError('');
    try {
      await api.updateMcpServer(server.id, { enabled: !server.enabled });
      await load();
    } catch (reason: any) {
      setError(reason?.message ?? '更新失败');
    } finally {
      setBusyId('');
    }
  };

  const removeOne = async (server: McpServer) => {
    if (!window.confirm(`删除 MCP 服务「${server.name}」？`)) return;
    setBusyId(server.id);
    try {
      await api.deleteMcpServer(server.id);
      await load();
      setNotice(`已删除：${server.name}`);
    } catch (reason: any) {
      setError(reason?.message ?? '删除失败');
    } finally {
      setBusyId('');
    }
  };

  const openCreate = () => {
    setForm({ ...EMPTY_MCP_FORM });
    setTestResult(null);
    setError('');
    setNotice('');
  };

  const save = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!form) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const payload = { name: form.name.trim(), description: form.description.trim(), ...mcpTransportPayload(form), enabled: form.enabled };
      const saved = form.id ? await api.updateMcpServer(form.id, payload) : await api.createMcpServer(payload);
      setForm(null);
      await load();
      if (saved.status === 'connected') setNotice(`已保存并连接：${saved.name}（${saved.tools.length} 个工具）`);
      else if (saved.status === 'error') setError(`已保存，但连接失败：${saved.lastError ?? '未知错误'}`);
      else setNotice(`已保存：${saved.name}`);
    } catch (reason: any) {
      setError(reason?.message ?? '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const test = async () => {
    if (!form) return;
    setTesting(true);
    setTestResult(null);
    try {
      const result = await api.testMcpServer(mcpTransportPayload(form));
      setTestResult(result);
    } catch (reason: any) {
      setTestResult({ ok: false, error: reason?.message ?? '测试失败' });
    } finally {
      setTesting(false);
    }
  };

  const readResource = async (server: McpServer, uri: string) => {
    setResourceError('');
    try {
      const result = await api.readMcpResource(server.id, uri);
      const text = result.contents
        .map((item) => item.text ?? `[二进制内容 ${item.mimeType ?? ''}，${item.blob?.length ?? 0} base64 字符]`)
        .join('\n\n');
      setResourceView({ server: server.name, uri, text: text.slice(0, 20_000) });
    } catch (reason: any) {
      setResourceError(reason?.message ?? '读取资源失败');
    }
  };

  return (
    <div className="stack">
      <section className="panel-card">
        <div className="panel-head">
          <h2 className="panel-title">MCP 服务</h2>
          <button className="btn btn-primary btn-sm" onClick={openCreate}>
            <Icon name="plus" size={14} /> 新增服务
          </button>
        </div>
        <p className="panel-sub panel-sub-block">
          接入 MCP（Model Context Protocol）服务端，stdio 子进程与 Streamable HTTP 都支持。启用后服务端工具会自动进入所有助手的工具列表（
          <span className="mono">mcp__服务名__工具名</span>
          ）；调用遵循当前对话的权限模式：只读 → 拒绝，每步询问 → 逐次审批，自动 → 直接放行。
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
          <div className="empty-state compact">正在加载 MCP 服务…</div>
        ) : servers.length === 0 && !form ? (
          <div className="empty-state compact">
            还没有 MCP 服务。点击「新增服务」，例如用 <span className="mono">npx -y @modelcontextprotocol/server-filesystem /path</span> 启动官方文件系统服务。
          </div>
        ) : (
          <div className="row-list">
            {servers.map((server) => (
              <div className="row-card mcp-row" key={server.id}>
                <div className="row-main">
                  <div className="row-title">
                    <span>{server.name}</span>
                    <span className={`status-pill ${server.status}`}>{MCP_STATUS_LABEL[server.status] ?? server.status}</span>
                    <span className="row-tag">{server.transport === 'stdio' ? 'stdio' : 'HTTP'}</span>
                    {!server.enabled && <span className="row-tag">已停用</span>}
                  </div>
                  <div className="row-sub">
                    {server.transport === 'stdio'
                      ? [server.command, ...server.args].filter(Boolean).join(' ')
                      : server.url}{' '}
                    · {server.tools.length} 个工具 · {server.resources.length} 个资源
                    {server.lastConnectedAt ? ` · 最近连接 ${formatTime(server.lastConnectedAt)}` : ''}
                  </div>
                  {server.lastError && <div className="row-sub danger-text">错误：{server.lastError}</div>}
                  {(server.tools.length > 0 || server.resources.length > 0) && (
                    <details className="sub-details">
                      <summary>
                        查看 {server.tools.length} 个工具 / {server.resources.length} 个资源
                      </summary>
                      {server.tools.length > 0 && (
                        <ul className="plain-list">
                          {server.tools.map((tool) => (
                            <li key={tool.name}>
                              <span className="mono">{tool.name}</span>
                              {tool.description ? ` — ${tool.description}` : ''}
                            </li>
                          ))}
                        </ul>
                      )}
                      {server.resources.length > 0 && (
                        <>
                          <div className="sub-details-title">资源</div>
                          <ul className="plain-list">
                            {server.resources.map((resource) => (
                              <li key={resource.uri}>
                                <button
                                  className="link-btn"
                                  type="button"
                                  onClick={() => void readResource(server, resource.uri)}
                                  title="读取资源内容"
                                >
                                  {resource.name || resource.uri}
                                </button>{' '}
                                <span className="mono muted-text">{resource.uri}</span>
                                {resource.mimeType ? ` · ${resource.mimeType}` : ''}
                              </li>
                            ))}
                          </ul>
                        </>
                      )}
                    </details>
                  )}
                  {resourceError && <div className="row-sub danger-text">{resourceError}</div>}
                  {resourceView && resourceView.server === server.name && (
                    <div className="resource-view">
                      <div className="resource-view-head">
                        <span className="mono">{resourceView.uri}</span>
                        <button className="link-btn" onClick={() => setResourceView(null)}>
                          收起
                        </button>
                      </div>
                      <pre>{resourceView.text}</pre>
                    </div>
                  )}
                </div>
                <div className="row-actions">
                  <button
                    className="btn btn-ghost btn-sm"
                    onClick={() => void refreshOne(server.id)}
                    disabled={busyId === server.id || !server.enabled}
                    title="重新连接并刷新工具 / 资源缓存"
                  >
                    {busyId === server.id ? '处理中…' : '刷新'}
                  </button>
                  <button className="btn btn-ghost btn-sm" onClick={() => void toggleOne(server)} disabled={busyId === server.id}>
                    {server.enabled ? '停用' : '启用'}
                  </button>
                  <button
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      setForm(mcpFormFrom(server));
                      setTestResult(null);
                      setError('');
                      setNotice('');
                    }}
                  >
                    编辑
                  </button>
                  <button className="btn btn-ghost btn-sm danger" onClick={() => void removeOne(server)} disabled={busyId === server.id}>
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
            <h2 className="panel-title">{form.id ? '编辑 MCP 服务' : '新增 MCP 服务'}</h2>
            <button className="link-btn" onClick={() => setForm(null)}>
              取消
            </button>
          </div>
          <form className="form-grid" onSubmit={save}>
            <label className="field">
              <span>名称</span>
              <input
                value={form.name}
                onChange={(event) => setForm({ ...form, name: event.target.value })}
                placeholder="例如：filesystem"
                required
              />
              <small className="field-hint">工具名会带上这个名称（mcp__filesystem__read_file 这种形式）</small>
            </label>
            <label className="field">
              <span>传输方式</span>
              <Select
                value={form.transport}
                options={[
                  { value: 'stdio', label: 'stdio（本地子进程）' },
                  { value: 'http', label: 'HTTP（Streamable HTTP）' },
                ]}
                onChange={(value) => setForm({ ...form, transport: value === 'http' ? 'http' : 'stdio' })}
                variant="field"
                ariaLabel="MCP 传输方式"
              />
            </label>
            {form.transport === 'stdio' ? (
              <>
                <label className="field">
                  <span>启动命令</span>
                  <input
                    value={form.command}
                    onChange={(event) => setForm({ ...form, command: event.target.value })}
                    placeholder="例如：npx"
                    required
                  />
                </label>
                <label className="field">
                  <span>参数（每行一个）</span>
                  <textarea
                    rows={3}
                    value={form.argsText}
                    onChange={(event) => setForm({ ...form, argsText: event.target.value })}
                    placeholder={'-y\n@modelcontextprotocol/server-filesystem\n/Users/me/project'}
                  />
                </label>
                <label className="field">
                  <span>环境变量（每行 KEY=VALUE，可选）</span>
                  <textarea
                    rows={2}
                    value={form.envText}
                    onChange={(event) => setForm({ ...form, envText: event.target.value })}
                    placeholder="API_KEY=..."
                  />
                </label>
                <label className="field">
                  <span>工作目录（可选）</span>
                  <input
                    value={form.cwd}
                    onChange={(event) => setForm({ ...form, cwd: event.target.value })}
                    placeholder="/path/to/project"
                  />
                </label>
              </>
            ) : (
              <>
                <label className="field">
                  <span>服务 URL</span>
                  <input
                    value={form.url}
                    onChange={(event) => setForm({ ...form, url: event.target.value })}
                    placeholder="https://example.com/mcp"
                    required
                  />
                </label>
                <label className="field">
                  <span>请求头（每行 Key: Value，可选）</span>
                  <textarea
                    rows={2}
                    value={form.headersText}
                    onChange={(event) => setForm({ ...form, headersText: event.target.value })}
                    placeholder="Authorization: Bearer ..."
                  />
                </label>
              </>
            )}
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={form.enabled}
                onChange={(event) => setForm({ ...form, enabled: event.target.checked })}
              />
              <span>保存后立即启用并连接</span>
            </label>
            {testResult && (
              <div className={`test-result ${testResult.ok ? 'ok' : 'err'}`}>
                {testResult.ok ? (
                  <span>
                    连接成功：{testResult.serverInfo?.name ?? 'MCP 服务'} {testResult.serverInfo?.version ?? ''} ·{' '}
                    {testResult.tools?.length ?? 0} 个工具 · {testResult.resources?.length ?? 0} 个资源 ·{' '}
                    {testResult.durationMs ?? 0} ms
                    {testResult.tools && testResult.tools.length > 0
                      ? `（${testResult.tools.map((tool) => tool.name).join('、')}）`
                      : ''}
                  </span>
                ) : (
                  <span>连接失败：{testResult.error ?? '未知错误'}</span>
                )}
              </div>
            )}
            <div className="form-actions">
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void test()} disabled={testing}>
                {testing ? '测试中…' : '测试连接'}
              </button>
              <button type="submit" className="btn btn-primary btn-sm" disabled={saving}>
                {saving ? '保存中…' : '保存'}
              </button>
            </div>
          </form>
        </section>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 技能                                                                */
/* ------------------------------------------------------------------ */

function SkillsSection({ workspaceId }: { workspaceId: string }) {
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [userDir, setUserDir] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busyId, setBusyId] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [content, setContent] = useState('');

  const load = useCallback(async () => {
    try {
      const result = await api.skills(workspaceId || undefined);
      setSkills(result.items);
      setUserDir(result.userDir);
      setError('');
    } catch (reason: any) {
      setError(reason?.message ?? '加载技能失败');
    } finally {
      setLoading(false);
    }
  }, [workspaceId]);

  useEffect(() => {
    setLoading(true);
    void load();
  }, [load]);

  const toggle = async (skill: SkillInfo) => {
    setBusyId(skill.id);
    try {
      await api.toggleSkill(skill.id, !skill.enabled);
      await load();
    } catch (reason: any) {
      setError(reason?.message ?? '切换技能失败');
    } finally {
      setBusyId('');
    }
  };

  const remove = async (skill: SkillInfo) => {
    if (!window.confirm(`删除技能「${skill.name}」？会删除目录 ${skill.dir}`)) return;
    setBusyId(skill.id);
    try {
      await api.deleteSkill(skill.id);
      await load();
      setNotice(`已删除技能：${skill.name}`);
    } catch (reason: any) {
      setError(reason?.message ?? '删除技能失败');
    } finally {
      setBusyId('');
    }
  };

  const create = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    setNotice('');
    try {
      const created = await api.createSkill({
        name: name.trim(),
        description: description.trim(),
        content: content.trim(),
      });
      setFormOpen(false);
      setName('');
      setDescription('');
      setContent('');
      await load();
      setNotice(`已创建技能：${created.name}`);
    } catch (reason: any) {
      setError(reason?.message ?? '创建技能失败');
    }
  };

  return (
    <section className="panel-card">
      <div className="panel-head">
        <h2 className="panel-title">技能（SKILL.md）</h2>
        <button className="btn btn-primary btn-sm" onClick={() => setFormOpen((value) => !value)}>
          <Icon name="plus" size={14} /> 新建技能
        </button>
      </div>
      <p className="panel-sub panel-sub-block">
        扫描用户级目录 <span className="mono">{userDir || '<dataDir>/skills'}</span> 与项目级目录{' '}
        <span className="mono">&lt;工作区&gt;/.agent-harness/skills</span>、
        <span className="mono">&lt;工作区&gt;/.claude/skills</span> 下的 <span className="mono">&lt;name&gt;/SKILL.md</span>
        （YAML frontmatter 里的 name / description 会被读取）。系统提示只注入启用技能的目录，模型匹配后调用{' '}
        <span className="mono">load_skill</span> 按需加载正文。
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
        <div className="empty-state compact">正在扫描技能…</div>
      ) : skills.length === 0 ? (
        <div className="empty-state compact">
          还没有技能。可以在 <span className="mono">{userDir || '<dataDir>/skills'}</span> 下创建{' '}
          <span className="mono">&lt;name&gt;/SKILL.md</span>，或用上面的「新建技能」。
        </div>
      ) : (
        <div className="row-list">
          {skills.map((skill) => (
            <div className="row-card" key={skill.id}>
              <div className="row-main">
                <div className="row-title">
                  <span>{skill.name}</span>
                  <span className="row-tag">{skill.scope === 'user' ? '用户级' : '项目级'}</span>
                  {skill.source === 'claude' && <span className="row-tag">.claude</span>}
                  {!skill.enabled && <span className="row-tag">已停用</span>}
                </div>
                <div className="row-sub">
                  {skill.description || '（无描述）'} · {skill.chars} 字符 · 更新于 {formatTime(skill.updatedAt)}
                </div>
                <div className="row-sub mono muted-text">{skill.path}</div>
              </div>
              <div className="row-actions">
                <button
                  className={`btn btn-sm ${skill.enabled ? 'btn-ghost' : 'btn-primary'}`}
                  onClick={() => void toggle(skill)}
                  disabled={busyId === skill.id}
                >
                  {skill.enabled ? '停用' : '启用'}
                </button>
                {skill.scope === 'user' && skill.source === 'agent-harness' && (
                  <button
                    className="btn btn-ghost btn-sm danger"
                    onClick={() => void remove(skill)}
                    disabled={busyId === skill.id}
                  >
                    删除
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {formOpen && (
        <form className="form-grid section-form" onSubmit={create}>
          <label className="field">
            <span>技能名（目录名，只能包含字母数字 . _ -）</span>
            <input value={name} onChange={(event) => setName(event.target.value)} placeholder="code-review" required />
          </label>
          <label className="field">
            <span>描述（模型靠它判断何时加载）</span>
            <input
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="例如：按团队规范做代码审查"
            />
          </label>
          <label className="field">
            <span>技能指令（SKILL.md 正文）</span>
            <textarea
              rows={6}
              value={content}
              onChange={(event) => setContent(event.target.value)}
              placeholder={'# 代码审查\n1. 先列出高风险问题…\n2. 给出修复建议…'}
              required
            />
          </label>
          <div className="form-actions">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setFormOpen(false)}>
              取消
            </button>
            <button type="submit" className="btn btn-primary btn-sm">
              创建技能
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* 自定义命令                                                          */
/* ------------------------------------------------------------------ */

const BUILTIN_COMMAND_HINTS: Array<[string, string]> = [
  ['/new', '开始新对话'],
  ['/compact', '压缩当前对话上下文'],
  ['/plan [内容]', '切换计划模式，或直接以计划模式发送'],
  ['/model <模型名>', '切换当前对话模型'],
  ['/agent <助手名>', '切换当前对话助手'],
  ['/clear', '清空当前对话历史'],
];

function CommandsSection({ workspaceId }: { workspaceId: string }) {
  const [commands, setCommands] = useState<CommandInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [argumentHint, setArgumentHint] = useState('');
  const [template, setTemplate] = useState('');

  const load = useCallback(async () => {
    try {
      setCommands(await api.commands(workspaceId || undefined));
      setError('');
    } catch (reason: any) {
      setError(reason?.message ?? '加载命令失败');
    } finally {
      setLoading(false);
    }
  }, [workspaceId]);

  useEffect(() => {
    setLoading(true);
    void load();
  }, [load]);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    setNotice('');
    try {
      const saved = await api.saveCommand({
        name: name.trim(),
        description: description.trim(),
        argumentHint: argumentHint.trim(),
        template: template.trim(),
      });
      setFormOpen(false);
      setName('');
      setDescription('');
      setArgumentHint('');
      setTemplate('');
      await load();
      setNotice(`已保存命令：/${saved.name}`);
    } catch (reason: any) {
      setError(reason?.message ?? '保存命令失败');
    }
  };

  const remove = async (command: CommandInfo) => {
    if (!window.confirm(`删除命令 /${command.name}？`)) return;
    try {
      await api.deleteCommand(command.name);
      await load();
      setNotice(`已删除命令：/${command.name}`);
    } catch (reason: any) {
      setError(reason?.message ?? '删除命令失败');
    }
  };

  return (
    <section className="panel-card">
      <div className="panel-head">
        <h2 className="panel-title">斜杠命令</h2>
        <button className="btn btn-primary btn-sm" onClick={() => setFormOpen((value) => !value)}>
          <Icon name="plus" size={14} /> 新建命令
        </button>
      </div>
      <p className="panel-sub panel-sub-block">
        在输入框键入 <span className="mono">/</span> 弹出命令列表。内置命令：
        {BUILTIN_COMMAND_HINTS.map(([usage, text], index) => (
          <span key={usage}>
            {index > 0 ? '；' : ''}
            <span className="mono">{usage}</span> {text}
          </span>
        ))}
        。自定义命令是 Markdown 文件：放在 <span className="mono">&lt;dataDir&gt;/commands/</span> 或{' '}
        <span className="mono">&lt;工作区&gt;/.agent-harness/commands/</span>，正文支持{' '}
        <span className="mono">$ARGUMENTS</span> 与 <span className="mono">$1…$9</span> 占位符。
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
        <div className="empty-state compact">正在加载自定义命令…</div>
      ) : commands.length === 0 ? (
        <div className="empty-state compact">还没有自定义命令。点击「新建命令」创建一个，比如 /review 或 /weekly。</div>
      ) : (
        <div className="row-list">
          {commands.map((command) => (
            <div className="row-card" key={`${command.scope}:${command.name}`}>
              <div className="row-main">
                <div className="row-title">
                  <span className="mono">/{command.name}</span>
                  {command.argumentHint && <span className="row-desc"> {command.argumentHint}</span>}
                  <span className="row-tag">{command.scope === 'project' ? '项目级' : '用户级'}</span>
                </div>
                <div className="row-sub">{command.description || '（无描述）'}</div>
                <details className="sub-details">
                  <summary>查看模板</summary>
                  <pre className="template-preview">{command.template}</pre>
                </details>
              </div>
              <div className="row-actions">
                {command.scope === 'user' && (
                  <button className="btn btn-ghost btn-sm danger" onClick={() => void remove(command)}>
                    删除
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      {formOpen && (
        <form className="form-grid section-form" onSubmit={save}>
          <label className="field">
            <span>命令名（输入 /名字 触发）</span>
            <input value={name} onChange={(event) => setName(event.target.value)} placeholder="review" required />
          </label>
          <label className="field">
            <span>描述</span>
            <input
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="例如：按清单审查当前改动"
            />
          </label>
          <label className="field">
            <span>参数提示（可选）</span>
            <input
              value={argumentHint}
              onChange={(event) => setArgumentHint(event.target.value)}
              placeholder="<文件或目录>"
            />
          </label>
          <label className="field">
            <span>模板正文（$ARGUMENTS 为全部参数，$1…$9 为位置参数）</span>
            <textarea
              rows={6}
              value={template}
              onChange={(event) => setTemplate(event.target.value)}
              placeholder={'请审查 $ARGUMENTS 的改动：\n1. 先列出风险点\n2. 再给出修复建议'}
              required
            />
          </label>
          <div className="form-actions">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setFormOpen(false)}>
              取消
            </button>
            <button type="submit" className="btn btn-primary btn-sm">
              保存命令
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* 规则                                                                */
/* ------------------------------------------------------------------ */

function RulesSection({ workspaceId }: { workspaceId: string }) {
  const [enabled, setEnabled] = useState(true);
  const [items, setItems] = useState<RuleItem[]>([]);
  const [userPath, setUserPath] = useState('');
  const [totalChars, setTotalChars] = useState(0);
  const [template, setTemplate] = useState('');
  const [content, setContent] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    try {
      const result = await api.rules(workspaceId || undefined);
      setEnabled(result.enabled);
      setItems(result.items);
      setUserPath(result.userPath);
      setTotalChars(result.totalChars);
      setTemplate(result.template ?? '');
      const userRule = result.items.find((item) => item.id === 'user:AGENTS.md');
      setContent(userRule?.content ?? '');
      setError('');
    } catch (reason: any) {
      setError(reason?.message ?? '加载规则失败');
    } finally {
      setLoading(false);
    }
  }, [workspaceId]);

  useEffect(() => {
    setLoading(true);
    void load();
  }, [load]);

  const toggle = async () => {
    try {
      const next = !enabled;
      await api.setRulesEnabled(next);
      setEnabled(next);
      await load();
      setNotice(next ? '已开启规则自动注入' : '已关闭规则自动注入');
    } catch (reason: any) {
      setError(reason?.message ?? '切换失败');
    }
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    setNotice('');
    try {
      await api.saveUserRules(content);
      await load();
      setNotice('用户规则已保存，将在下一次对话生效');
    } catch (reason: any) {
      setError(reason?.message ?? '保存规则失败');
    }
  };

  return (
    <section className="panel-card">
      <div className="panel-head">
        <h2 className="panel-title">规则（AGENTS.md）</h2>
        <button className={`btn btn-sm ${enabled ? 'btn-ghost' : 'btn-primary'}`} onClick={() => void toggle()}>
          {enabled ? '关闭自动注入' : '开启自动注入'}
        </button>
      </div>
      <p className="panel-sub panel-sub-block">
        编码任务会优先遵守项目级规则；每次运行前自动把用户级规则（<span className="mono">{userPath || '<dataDir>/AGENTS.md'}</span> 与{' '}
        <span className="mono">&lt;dataDir&gt;/rules/*.md</span>）和项目级规则（
        <span className="mono">&lt;工作区&gt;/AGENTS.md</span> 与{' '}
        <span className="mono">&lt;工作区&gt;/.agent-harness/rules/*.md</span>）注入系统提示。当前状态：
        {enabled ? '已开启' : '已关闭'}
        {enabled ? ` · 命中 ${items.length} 个文件，共 ${totalChars} 字符` : ''}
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
        <div className="empty-state compact">正在加载规则…</div>
      ) : items.length === 0 ? (
        <div className="empty-state compact">当前没有生效的规则文件。可以在下面编辑用户规则，或在工作区根目录放一个 AGENTS.md。</div>
      ) : (
        <div className="row-list">
          {items.map((item) => (
            <div className="row-card" key={item.id}>
              <div className="row-main">
                <div className="row-title">
                  <span>{item.name}</span>
                  <span className="row-tag">{item.scope === 'user' ? '用户级' : '项目级'}</span>
                  {item.truncated && <span className="row-tag">已截断</span>}
                </div>
                <div className="row-sub">
                  {item.chars} 字符 · 更新于 {formatTime(item.updatedAt)} · <span className="mono">{item.path}</span>
                </div>
                <details className="sub-details">
                  <summary>查看内容</summary>
                  <pre className="template-preview">{item.content}</pre>
                </details>
              </div>
            </div>
          ))}
        </div>
      )}
      <form className="form-grid section-form" onSubmit={save}>
        <label className="field">
          <span>用户级规则（{userPath || 'AGENTS.md'}）</span>
          <textarea
            rows={7}
            value={content}
            onChange={(event) => setContent(event.target.value)}
            placeholder={'例如：\n- 回答用中文，先给结论再给依据\n- 修改代码后必须运行测试\n- 不要臆造不存在的文件或 API'}
          />
          <small className="field-hint">保存后写入用户数据目录，对所有工作区的对话生效（项目级规则请在仓库里放 AGENTS.md）</small>
        </label>
        <div className="form-actions">
          {template && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                if (!content.trim() || window.confirm('用工程规范模板替换当前编辑器内容？')) setContent(template);
              }}
            >
              插入工程规范模板
            </button>
          )}
          <button type="submit" className="btn btn-primary btn-sm">
            保存用户规则
          </button>
        </div>
      </form>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* 插件（导入 / 导出 / 内置精选目录）                                   */
/* ------------------------------------------------------------------ */

function PluginsSection() {
  const [catalog, setCatalog] = useState<PluginCatalogSummary[]>([]);
  const [installed, setInstalled] = useState({ skills: 0, commands: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busyId, setBusyId] = useState('');
  const [importing, setImporting] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const result = await api.plugins();
      setCatalog(result.catalog);
      setInstalled(result.installed);
      setError('');
    } catch (reason: any) {
      setError(reason?.message ?? '加载插件目录失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const install = async (plugin: PluginCatalogSummary) => {
    setBusyId(plugin.id);
    setError('');
    setNotice('');
    try {
      const result = await api.installCatalogPlugin(plugin.id);
      await load();
      setNotice(
        `已安装「${result.pluginName}」：技能 ${result.installed.skills.join('、') || '无'}；命令 ${
          result.installed.commands.map((name) => `/${name}`).join('、') || '无'
        }`,
      );
    } catch (reason: any) {
      setError(reason?.message ?? '安装插件失败');
    } finally {
      setBusyId('');
    }
  };

  const exportBundle = async () => {
    setError('');
    setNotice('');
    try {
      const text = await api.exportPluginBundle();
      downloadJsonFile('glass-harness-plugin.json', text);
      setNotice('已导出插件包（包含你的全部用户级技能与自定义命令）');
    } catch (reason: any) {
      setError(reason?.message ?? '导出失败');
    }
  };

  const importFile = async (file: File) => {
    setImporting(true);
    setError('');
    setNotice('');
    try {
      const text = await file.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error('文件不是合法的 JSON');
      }
      const result = await api.importPluginBundle(parsed);
      await load();
      setNotice(
        `已导入「${result.name}」：技能 ${result.installed.skills.length} 个${
          result.installed.skills.length ? `（${result.installed.skills.join('、')}）` : ''
        }，命令 ${result.installed.commands.length} 个${
          result.installed.commands.length ? `（${result.installed.commands.map((name) => `/${name}`).join('、')}）` : ''
        }`,
      );
    } catch (reason: any) {
      setError(reason?.message ?? '导入插件包失败');
    } finally {
      setImporting(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  return (
    <div className="stack">
      <section className="panel-card">
        <div className="panel-head">
          <h2 className="panel-title">插件市场 · 内置精选</h2>
          <span className="panel-sub">已安装用户级技能 {installed.skills} 个 · 自定义命令 {installed.commands} 个</span>
        </div>
        <p className="panel-sub panel-sub-block">
          插件是「技能（SKILL.md）+ 自定义命令」的打包：安装后会写入用户级技能目录与命令目录，立即在对话里生效（输入 / 可看到新命令，模型可
          load_skill 加载新技能）。离线可用；社区插件可以通过下面的「导出 / 导入插件包」交换。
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
          <div className="empty-state compact">正在加载插件目录…</div>
        ) : (
          <div className="plugin-grid">
            {catalog.map((plugin) => (
              <div className="plugin-card" key={plugin.id}>
                <div className="plugin-card-head">
                  <strong>{plugin.name}</strong>
                  <span className="row-tag">v{plugin.version}</span>
                </div>
                <p className="plugin-card-desc">{plugin.description}</p>
                <div className="plugin-card-meta">
                  {plugin.tags.map((tag) => (
                    <span className="assertion-chip" key={tag}>
                      {tag}
                    </span>
                  ))}
                </div>
                <div className="row-sub">
                  技能：{plugin.skills.join('、') || '无'} · 命令：{plugin.commands.map((name) => `/${name}`).join('、') || '无'} ·{' '}
                  {plugin.author}
                </div>
                <div className="plugin-card-actions">
                  <button className="btn btn-primary btn-sm" onClick={() => void install(plugin)} disabled={busyId === plugin.id}>
                    {busyId === plugin.id ? '安装中…' : '安装到我的扩展'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="panel-card">
        <div className="panel-head">
          <h2 className="panel-title">导入 / 导出插件包</h2>
        </div>
        <p className="panel-sub panel-sub-block">
          插件包是 JSON 文件（<span className="mono">format: glass-harness-plugin</span>），包含若干技能与命令。导出会把当前全部用户级技能与自定义命令打成一个包；导入时同名技能
          / 命令会被覆盖，写错的条目会在写入前整体校验并拒绝。
        </p>
        <div className="plugin-io-actions">
          <button className="btn btn-ghost btn-sm" onClick={() => void exportBundle()}>
            导出我的插件包（.json）
          </button>
          <label className="btn btn-ghost btn-sm upload-btn">
            <Icon name="plus" size={14} /> {importing ? '导入中…' : '导入插件包…'}
            <input
              ref={fileRef}
              type="file"
              accept=".json,application/json"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void importFile(file);
              }}
            />
          </label>
        </div>
      </section>
    </div>
  );
}

/* ------------------------------------------------------------------ */

export function ExtensionsPanel() {
  const [section, setSection] = useState<Section>('mcp');
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [workspaceId, setWorkspaceId] = useState('');

  useEffect(() => {
    api
      .workspaces()
      .then((items) => {
        setWorkspaces(items);
        setWorkspaceId((current) => current || items[0]?.id || '');
      })
      .catch(() => setWorkspaces([]));
  }, []);

  const workspaceOptions = useMemo(
    () => [
      { value: '', label: '不指定项目' },
      ...workspaces.map((workspace) => ({ value: workspace.id, label: workspace.name })),
    ],
    [workspaces],
  );

  return (
    <div className="stack">
      <div className="sub-tabs" role="tablist">
        {SECTIONS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={section === item.id}
            className={`sub-tab ${section === item.id ? 'active' : ''}`}
            onClick={() => setSection(item.id)}
          >
            {item.label}
          </button>
        ))}
        {section !== 'mcp' && section !== 'plugins' && workspaces.length > 0 && (
          <div className="sub-tabs-right">
            <span className="muted-text">项目级扫描：</span>
            <Select
              value={workspaceId}
              options={workspaceOptions}
              onChange={setWorkspaceId}
              ariaLabel="选择项目工作区"
              size="sm"
            />
          </div>
        )}
      </div>
      {section === 'mcp' && <McpSection />}
      {section === 'skills' && <SkillsSection workspaceId={workspaceId} />}
      {section === 'commands' && <CommandsSection workspaceId={workspaceId} />}
      {section === 'rules' && <RulesSection workspaceId={workspaceId} />}
      {section === 'plugins' && <PluginsSection />}
    </div>
  );
}
