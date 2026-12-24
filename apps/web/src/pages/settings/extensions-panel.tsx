import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { api } from '../../api';
import { Icon } from '../../components/icons';
import { Select } from '../../components/select';
import { joinList, localeFor, useI18n, type TranslationKey } from '../../lib/i18n';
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

const SECTIONS: Array<{ id: Section; labelKey: TranslationKey }> = [
  { id: 'mcp', labelKey: 'extensions.tab.mcp' },
  { id: 'skills', labelKey: 'extensions.tab.skills' },
  { id: 'commands', labelKey: 'extensions.tab.commands' },
  { id: 'rules', labelKey: 'extensions.tab.rules' },
  { id: 'plugins', labelKey: 'extensions.tab.plugins' },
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

function formatTime(iso: string | null, locale: string): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(locale, { hour12: false });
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

const MCP_STATUS_KEYS: Record<string, TranslationKey> = {
  connected: 'extensions.mcp.status.connected',
  error: 'extensions.mcp.status.error',
  disabled: 'extensions.mcp.status.disabled',
  unknown: 'extensions.mcp.status.unknown',
};

type Translate = (key: TranslationKey, vars?: Record<string, string | number>) => string;

function mcpStatusLabel(status: string, t: Translate): string {
  const key = MCP_STATUS_KEYS[status];
  return key ? t(key) : status;
}

function McpSection() {
  const { t, lang } = useI18n();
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
      setError(reason?.message ?? t('extensions.mcp.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const refreshOne = async (id: string) => {
    setBusyId(id);
    setResourceError('');
    try {
      const result = await api.refreshMcpServer(id);
      await load();
      if (result.ok) {
        setNotice(
          t('extensions.mcp.refreshed', {
            name: result.server?.name ?? '',
            count: result.server?.tools.length ?? 0,
          }),
        );
      } else setError(result.error ?? t('extensions.mcp.refreshFailed'));
    } catch (reason: any) {
      setError(reason?.message ?? t('extensions.mcp.refreshFailed'));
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
      setError(reason?.message ?? t('extensions.mcp.updateFailed'));
    } finally {
      setBusyId('');
    }
  };

  const removeOne = async (server: McpServer) => {
    if (!window.confirm(t('extensions.mcp.deleteConfirm', { name: server.name }))) return;
    setBusyId(server.id);
    try {
      await api.deleteMcpServer(server.id);
      await load();
      setNotice(t('extensions.mcp.deleted', { name: server.name }));
    } catch (reason: any) {
      setError(reason?.message ?? t('extensions.mcp.deleteFailed'));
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
      if (saved.status === 'connected') {
        setNotice(t('extensions.mcp.savedConnected', { name: saved.name, count: saved.tools.length }));
      } else if (saved.status === 'error') {
        setError(t('extensions.mcp.savedConnectFailed', { error: saved.lastError ?? t('common.unknownError') }));
      } else setNotice(t('extensions.mcp.saved', { name: saved.name }));
    } catch (reason: any) {
      setError(reason?.message ?? t('extensions.mcp.saveFailed'));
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
      setTestResult({ ok: false, error: reason?.message ?? t('extensions.mcp.testFailed') });
    } finally {
      setTesting(false);
    }
  };

  const readResource = async (server: McpServer, uri: string) => {
    setResourceError('');
    try {
      const result = await api.readMcpResource(server.id, uri);
      const text = result.contents
        .map((item) => item.text ?? t('extensions.mcp.binaryContent', { mime: item.mimeType ?? '', count: item.blob?.length ?? 0 }))
        .join('\n\n');
      setResourceView({ server: server.name, uri, text: text.slice(0, 20_000) });
    } catch (reason: any) {
      setResourceError(reason?.message ?? t('extensions.mcp.readResourceFailed'));
    }
  };

  return (
    <div className="stack">
      <section className="panel-card">
        <div className="panel-head">
          <h2 className="panel-title">{t('extensions.mcp.title')}</h2>
          <button className="btn btn-primary btn-sm" onClick={openCreate}>
            <Icon name="plus" size={14} /> {t('extensions.mcp.addService')}
          </button>
        </div>
        <p className="panel-sub panel-sub-block">{t('extensions.mcp.intro')}</p>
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
          <div className="empty-state compact">{t('extensions.mcp.loading')}</div>
        ) : servers.length === 0 && !form ? (
          <div className="empty-state compact">{t('extensions.mcp.empty')}</div>
        ) : (
          <div className="row-list">
            {servers.map((server) => (
              <div className="row-card mcp-row" key={server.id}>
                <div className="row-main">
                  <div className="row-title">
                    <span>{server.name}</span>
                    <span className={`status-pill ${server.status}`}>{mcpStatusLabel(server.status, t)}</span>
                    <span className="row-tag">{server.transport === 'stdio' ? 'stdio' : 'HTTP'}</span>
                    {!server.enabled && <span className="row-tag">{t('common.disabled')}</span>}
                  </div>
                  <div className="row-sub">
                    {server.transport === 'stdio'
                      ? [server.command, ...server.args].filter(Boolean).join(' ')
                      : server.url}{' '}
                    · {t('extensions.mcp.toolsResources', { tools: server.tools.length, resources: server.resources.length })}
                    {server.lastConnectedAt
                      ? t('extensions.mcp.lastConnected', { time: formatTime(server.lastConnectedAt, localeFor(lang)) })
                      : ''}
                  </div>
                  {server.lastError && <div className="row-sub danger-text">{t('extensions.mcp.errorPrefix', { error: server.lastError })}</div>}
                  {(server.tools.length > 0 || server.resources.length > 0) && (
                    <details className="sub-details">
                      <summary>
                        {t('extensions.mcp.viewToolsResources', {
                          tools: server.tools.length,
                          resources: server.resources.length,
                        })}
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
                          <div className="sub-details-title">{t('extensions.mcp.resources')}</div>
                          <ul className="plain-list">
                            {server.resources.map((resource) => (
                              <li key={resource.uri}>
                                <button
                                  className="link-btn"
                                  type="button"
                                  onClick={() => void readResource(server, resource.uri)}
                                  title={t('extensions.mcp.readResourceTitle')}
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
                          {t('extensions.mcp.collapse')}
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
                    title={t('extensions.mcp.reconnectTitle')}
                  >
                    {busyId === server.id ? t('extensions.mcp.processing') : t('common.refresh')}
                  </button>
                  <button className="btn btn-ghost btn-sm" onClick={() => void toggleOne(server)} disabled={busyId === server.id}>
                    {server.enabled ? t('common.disable') : t('common.enable')}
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
                    {t('common.edit')}
                  </button>
                  <button className="btn btn-ghost btn-sm danger" onClick={() => void removeOne(server)} disabled={busyId === server.id}>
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
            <h2 className="panel-title">{form.id ? t('extensions.mcp.editTitle') : t('extensions.mcp.createTitle')}</h2>
            <button className="link-btn" onClick={() => setForm(null)}>
              {t('common.cancel')}
            </button>
          </div>
          <form className="form-grid" onSubmit={save}>
            <label className="field">
              <span>{t('extensions.mcp.name')}</span>
              <input
                value={form.name}
                onChange={(event) => setForm({ ...form, name: event.target.value })}
                placeholder={t('extensions.mcp.namePlaceholder')}
                required
              />
              <small className="field-hint">{t('extensions.mcp.nameHint')}</small>
            </label>
            <label className="field">
              <span>{t('extensions.mcp.transport')}</span>
              <Select
                value={form.transport}
                options={[
                  { value: 'stdio', label: t('extensions.mcp.transportStdio') },
                  { value: 'http', label: t('extensions.mcp.transportHttp') },
                ]}
                onChange={(value) => setForm({ ...form, transport: value === 'http' ? 'http' : 'stdio' })}
                variant="field"
                ariaLabel={t('extensions.mcp.transportAria')}
              />
            </label>
            {form.transport === 'stdio' ? (
              <>
                <label className="field">
                  <span>{t('extensions.mcp.command')}</span>
                  <input
                    value={form.command}
                    onChange={(event) => setForm({ ...form, command: event.target.value })}
                    placeholder={t('extensions.mcp.commandPlaceholder')}
                    required
                  />
                </label>
                <label className="field">
                  <span>{t('extensions.mcp.args')}</span>
                  <textarea
                    rows={3}
                    value={form.argsText}
                    onChange={(event) => setForm({ ...form, argsText: event.target.value })}
                    placeholder={'-y\n@modelcontextprotocol/server-filesystem\n/Users/me/project'}
                  />
                </label>
                <label className="field">
                  <span>{t('extensions.mcp.env')}</span>
                  <textarea
                    rows={2}
                    value={form.envText}
                    onChange={(event) => setForm({ ...form, envText: event.target.value })}
                    placeholder="API_KEY=..."
                  />
                </label>
                <label className="field">
                  <span>{t('extensions.mcp.cwd')}</span>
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
                  <span>{t('extensions.mcp.serviceUrl')}</span>
                  <input
                    value={form.url}
                    onChange={(event) => setForm({ ...form, url: event.target.value })}
                    placeholder="https://example.com/mcp"
                    required
                  />
                </label>
                <label className="field">
                  <span>{t('extensions.mcp.headers')}</span>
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
              <span>{t('extensions.mcp.enableAfterSave')}</span>
            </label>
            {testResult && (
              <div className={`test-result ${testResult.ok ? 'ok' : 'err'}`}>
                {testResult.ok ? (
                  <span>
                    {t('extensions.mcp.connectSuccess', {
                      name: testResult.serverInfo?.name ?? t('extensions.mcp.title'),
                      version: testResult.serverInfo?.version ?? '',
                      tools: testResult.tools?.length ?? 0,
                      resources: testResult.resources?.length ?? 0,
                      duration: testResult.durationMs ?? 0,
                    })}
                    {testResult.tools && testResult.tools.length > 0
                      ? t('extensions.mcp.toolList', { tools: joinList(testResult.tools.map((tool) => tool.name), lang) })
                      : ''}
                  </span>
                ) : (
                  <span>{t('extensions.mcp.connectFailed', { error: testResult.error ?? t('common.unknownError') })}</span>
                )}
              </div>
            )}
            <div className="form-actions">
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void test()} disabled={testing}>
                {testing ? t('common.testing') : t('extensions.mcp.testConnection')}
              </button>
              <button type="submit" className="btn btn-primary btn-sm" disabled={saving}>
                {saving ? t('common.saving') : t('common.save')}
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
  const { t, lang } = useI18n();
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
      setError(reason?.message ?? t('extensions.skills.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [workspaceId, t]);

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
      setError(reason?.message ?? t('extensions.skills.toggleFailed'));
    } finally {
      setBusyId('');
    }
  };

  const remove = async (skill: SkillInfo) => {
    if (!window.confirm(t('extensions.skills.deleteConfirm', { name: skill.name, dir: skill.dir }))) return;
    setBusyId(skill.id);
    try {
      await api.deleteSkill(skill.id);
      await load();
      setNotice(t('extensions.skills.deleted', { name: skill.name }));
    } catch (reason: any) {
      setError(reason?.message ?? t('extensions.skills.deleteFailed'));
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
      setNotice(t('extensions.skills.created', { name: created.name }));
    } catch (reason: any) {
      setError(reason?.message ?? t('extensions.skills.createFailed'));
    }
  };

  return (
    <section className="panel-card">
      <div className="panel-head">
        <h2 className="panel-title">{t('extensions.skills.title')}</h2>
        <button className="btn btn-primary btn-sm" onClick={() => setFormOpen((value) => !value)}>
          <Icon name="plus" size={14} /> {t('extensions.skills.new')}
        </button>
      </div>
      <p className="panel-sub panel-sub-block">
        {t('extensions.skills.intro', { userDir: userDir || '<dataDir>/skills' })}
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
        <div className="empty-state compact">{t('extensions.skills.loading')}</div>
      ) : skills.length === 0 ? (
        <div className="empty-state compact">
          {t('extensions.skills.empty', { userDir: userDir || '<dataDir>/skills' })}
        </div>
      ) : (
        <div className="row-list">
          {skills.map((skill) => (
            <div className="row-card" key={skill.id}>
              <div className="row-main">
                <div className="row-title">
                  <span>{skill.name}</span>
                  <span className="row-tag">{skill.scope === 'user' ? t('extensions.scope.user') : t('extensions.scope.project')}</span>
                  {skill.source === 'claude' && <span className="row-tag">.claude</span>}
                  {!skill.enabled && <span className="row-tag">{t('common.disabled')}</span>}
                </div>
                <div className="row-sub">
                  {skill.description || t('common.noDescription')} · {t('extensions.charsUpdated', { chars: skill.chars, time: formatTime(skill.updatedAt, localeFor(lang)) })}
                </div>
                <div className="row-sub mono muted-text">{skill.path}</div>
              </div>
              <div className="row-actions">
                <button
                  className={`btn btn-sm ${skill.enabled ? 'btn-ghost' : 'btn-primary'}`}
                  onClick={() => void toggle(skill)}
                  disabled={busyId === skill.id}
                >
                  {skill.enabled ? t('common.disable') : t('common.enable')}
                </button>
                {skill.scope === 'user' && skill.source === 'agent-harness' && (
                  <button
                    className="btn btn-ghost btn-sm danger"
                    onClick={() => void remove(skill)}
                    disabled={busyId === skill.id}
                  >
                    {t('common.delete')}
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
            <span>{t('extensions.skills.nameLabel')}</span>
            <input value={name} onChange={(event) => setName(event.target.value)} placeholder="code-review" required />
          </label>
          <label className="field">
            <span>{t('extensions.skills.descLabel')}</span>
            <input
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder={t('extensions.skills.descPlaceholder')}
            />
          </label>
          <label className="field">
            <span>{t('extensions.skills.contentLabel')}</span>
            <textarea
              rows={6}
              value={content}
              onChange={(event) => setContent(event.target.value)}
              placeholder={t('extensions.skills.contentPlaceholder')}
              required
            />
          </label>
          <div className="form-actions">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setFormOpen(false)}>
              {t('common.cancel')}
            </button>
            <button type="submit" className="btn btn-primary btn-sm">
              {t('extensions.skills.create')}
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

const BUILTIN_COMMAND_HINTS: TranslationKey[] = [
  'extensions.commands.hint.new',
  'extensions.commands.hint.compact',
  'extensions.commands.hint.plan',
  'extensions.commands.hint.model',
  'extensions.commands.hint.agent',
  'extensions.commands.hint.clear',
];

function CommandsSection({ workspaceId }: { workspaceId: string }) {
  const { t, lang } = useI18n();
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
      setError(reason?.message ?? t('extensions.commands.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [workspaceId, t]);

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
      setNotice(t('extensions.commands.saved', { name: saved.name }));
    } catch (reason: any) {
      setError(reason?.message ?? t('extensions.commands.saveFailed'));
    }
  };

  const remove = async (command: CommandInfo) => {
    if (!window.confirm(t('extensions.commands.deleteConfirm', { name: command.name }))) return;
    try {
      await api.deleteCommand(command.name);
      await load();
      setNotice(t('extensions.commands.deleted', { name: command.name }));
    } catch (reason: any) {
      setError(reason?.message ?? t('extensions.commands.deleteFailed'));
    }
  };

  return (
    <section className="panel-card">
      <div className="panel-head">
        <h2 className="panel-title">{t('extensions.commands.title')}</h2>
        <button className="btn btn-primary btn-sm" onClick={() => setFormOpen((value) => !value)}>
          <Icon name="plus" size={14} /> {t('extensions.commands.new')}
        </button>
      </div>
      <p className="panel-sub panel-sub-block">
        {t('extensions.commands.intro', {
          builtins: joinList(BUILTIN_COMMAND_HINTS.map((key) => t(key)), lang),
        })}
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
        <div className="empty-state compact">{t('extensions.commands.loading')}</div>
      ) : commands.length === 0 ? (
        <div className="empty-state compact">{t('extensions.commands.empty')}</div>
      ) : (
        <div className="row-list">
          {commands.map((command) => (
            <div className="row-card" key={`${command.scope}:${command.name}`}>
              <div className="row-main">
                <div className="row-title">
                  <span className="mono">/{command.name}</span>
                  {command.argumentHint && <span className="row-desc"> {command.argumentHint}</span>}
                  <span className="row-tag">{command.scope === 'project' ? t('extensions.scope.project') : t('extensions.scope.user')}</span>
                </div>
                <div className="row-sub">{command.description || t('common.noDescription')}</div>
                <details className="sub-details">
                  <summary>{t('extensions.commands.viewTemplate')}</summary>
                  <pre className="template-preview">{command.template}</pre>
                </details>
              </div>
              <div className="row-actions">
                {command.scope === 'user' && (
                  <button className="btn btn-ghost btn-sm danger" onClick={() => void remove(command)}>
                    {t('common.delete')}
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
            <span>{t('extensions.commands.nameLabel')}</span>
            <input value={name} onChange={(event) => setName(event.target.value)} placeholder="review" required />
          </label>
          <label className="field">
            <span>{t('extensions.commands.descriptionLabel')}</span>
            <input
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder={t('extensions.commands.descPlaceholder')}
            />
          </label>
          <label className="field">
            <span>{t('extensions.commands.argumentHintLabel')}</span>
            <input
              value={argumentHint}
              onChange={(event) => setArgumentHint(event.target.value)}
              placeholder={t('extensions.commands.argumentHintPlaceholder')}
            />
          </label>
          <label className="field">
            <span>{t('extensions.commands.templateLabel')}</span>
            <textarea
              rows={6}
              value={template}
              onChange={(event) => setTemplate(event.target.value)}
              placeholder={t('extensions.commands.templatePlaceholder')}
              required
            />
          </label>
          <div className="form-actions">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setFormOpen(false)}>
              {t('common.cancel')}
            </button>
            <button type="submit" className="btn btn-primary btn-sm">
              {t('extensions.commands.save')}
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
  const { t, lang } = useI18n();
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
      setError(reason?.message ?? t('extensions.rules.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [workspaceId, t]);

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
      setNotice(next ? t('extensions.rules.enabledNotice') : t('extensions.rules.disabledNotice'));
    } catch (reason: any) {
      setError(reason?.message ?? t('extensions.rules.toggleFailed'));
    }
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    setNotice('');
    try {
      await api.saveUserRules(content);
      await load();
      setNotice(t('extensions.rules.savedNotice'));
    } catch (reason: any) {
      setError(reason?.message ?? t('extensions.rules.saveFailed'));
    }
  };

  return (
    <section className="panel-card">
      <div className="panel-head">
        <h2 className="panel-title">{t('extensions.rules.title')}</h2>
        <button className={`btn btn-sm ${enabled ? 'btn-ghost' : 'btn-primary'}`} onClick={() => void toggle()}>
          {enabled ? t('extensions.rules.disableAuto') : t('extensions.rules.enableAuto')}
        </button>
      </div>
      <p className="panel-sub panel-sub-block">
        {t('extensions.rules.intro', {
          userPath: userPath || '<dataDir>/AGENTS.md',
          status: enabled ? t('common.enabled') : t('common.disabled'),
          stats: enabled ? t('extensions.rules.hitStats', { files: items.length, chars: totalChars }) : '',
        })}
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
        <div className="empty-state compact">{t('extensions.rules.loading')}</div>
      ) : items.length === 0 ? (
        <div className="empty-state compact">{t('extensions.rules.empty')}</div>
      ) : (
        <div className="row-list">
          {items.map((item) => (
            <div className="row-card" key={item.id}>
              <div className="row-main">
                <div className="row-title">
                  <span>{item.name}</span>
                  <span className="row-tag">{item.scope === 'user' ? t('extensions.scope.user') : t('extensions.scope.project')}</span>
                  {item.truncated && <span className="row-tag">{t('extensions.rules.truncated')}</span>}
                </div>
                <div className="row-sub">
                  {t('extensions.charsUpdated', { chars: item.chars, time: formatTime(item.updatedAt, localeFor(lang)) })} · <span className="mono">{item.path}</span>
                </div>
                <details className="sub-details">
                  <summary>{t('extensions.rules.viewContent')}</summary>
                  <pre className="template-preview">{item.content}</pre>
                </details>
              </div>
            </div>
          ))}
        </div>
      )}
      <form className="form-grid section-form" onSubmit={save}>
        <label className="field">
          <span>{t('extensions.rules.userRuleLabel', { path: userPath || 'AGENTS.md' })}</span>
          <textarea
            rows={7}
            value={content}
            onChange={(event) => setContent(event.target.value)}
            placeholder={t('extensions.rules.placeholder')}
          />
          <small className="field-hint">{t('extensions.rules.hint')}</small>
        </label>
        <div className="form-actions">
          {template && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                if (!content.trim() || window.confirm(t('extensions.rules.replaceConfirm'))) setContent(template);
              }}
            >
              {t('extensions.rules.insertTemplate')}
            </button>
          )}
          <button type="submit" className="btn btn-primary btn-sm">
            {t('extensions.rules.save')}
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
  const { t, lang } = useI18n();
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
      setError(reason?.message ?? t('extensions.plugins.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [t]);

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
      const skills = result.installed.skills.length
        ? joinList(result.installed.skills, lang)
        : t('common.none');
      const commands = result.installed.commands.length
        ? joinList(result.installed.commands.map((name) => `/${name}`), lang)
        : t('common.none');
      setNotice(t('extensions.plugins.installed', { name: result.pluginName, skills, commands }));
    } catch (reason: any) {
      setError(reason?.message ?? t('extensions.plugins.installFailed'));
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
      setNotice(t('extensions.plugins.exported'));
    } catch (reason: any) {
      setError(reason?.message ?? t('extensions.plugins.exportFailed'));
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
        throw new Error(t('extensions.plugins.invalidJson'));
      }
      const result = await api.importPluginBundle(parsed);
      await load();
      const skills = result.installed.skills.length
        ? `${result.installed.skills.length} (${joinList(result.installed.skills, lang)})`
        : t('common.none');
      const commands = result.installed.commands.length
        ? `${result.installed.commands.length} (${joinList(result.installed.commands.map((name) => `/${name}`), lang)})`
        : t('common.none');
      setNotice(t('extensions.plugins.imported', { name: result.name, skills, commands }));
    } catch (reason: any) {
      setError(reason?.message ?? t('extensions.plugins.importFailed'));
    } finally {
      setImporting(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  return (
    <div className="stack">
      <section className="panel-card">
        <div className="panel-head">
          <h2 className="panel-title">{t('extensions.plugins.title')}</h2>
          <span className="panel-sub">{t('extensions.plugins.installedSummary', { skills: installed.skills, commands: installed.commands })}</span>
        </div>
        <p className="panel-sub panel-sub-block">{t('extensions.plugins.intro')}</p>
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
          <div className="empty-state compact">{t('extensions.plugins.loading')}</div>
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
                  {t('extensions.plugins.skillsCommandsAuthor', {
                    skills: plugin.skills.length ? joinList(plugin.skills, lang) : t('common.none'),
                    commands: plugin.commands.length
                      ? joinList(plugin.commands.map((name) => `/${name}`), lang)
                      : t('common.none'),
                    author: plugin.author,
                  })}
                </div>
                <div className="plugin-card-actions">
                  <button className="btn btn-primary btn-sm" onClick={() => void install(plugin)} disabled={busyId === plugin.id}>
                    {busyId === plugin.id ? t('extensions.plugins.installing') : t('extensions.plugins.installButton')}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="panel-card">
        <div className="panel-head">
          <h2 className="panel-title">{t('extensions.plugins.ioTitle')}</h2>
        </div>
        <p className="panel-sub panel-sub-block">{t('extensions.plugins.ioIntro')}</p>
        <div className="plugin-io-actions">
          <button className="btn btn-ghost btn-sm" onClick={() => void exportBundle()}>
            {t('extensions.plugins.exportBundle')}
          </button>
          <label className="btn btn-ghost btn-sm upload-btn">
            <Icon name="plus" size={14} /> {importing ? t('extensions.plugins.importing') : t('extensions.plugins.importBundle')}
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
  const { t } = useI18n();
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
      { value: '', label: t('extensions.noProject') },
      ...workspaces.map((workspace) => ({ value: workspace.id, label: workspace.name })),
    ],
    [workspaces, t],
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
            {t(item.labelKey)}
          </button>
        ))}
        {section !== 'mcp' && section !== 'plugins' && workspaces.length > 0 && (
          <div className="sub-tabs-right">
            <span className="muted-text">{t('extensions.projectScan')}</span>
            <Select
              value={workspaceId}
              options={workspaceOptions}
              onChange={setWorkspaceId}
              ariaLabel={t('extensions.selectProjectWorkspace')}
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
