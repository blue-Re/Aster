import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../../api';
import { Icon } from '../../components/icons';
import { Select } from '../../components/select';
import { useI18n } from '../../lib/i18n';
import { PROVIDER_PRESETS } from '../../lib/providers';
import { deleteModelSecret, listModelSecretIds, saveModelSecret } from '../../lib/secrets';
import { useAppData } from '../../state/app';
import type { Agent, DiagnosticsOverview, DiscoveredModel, Model } from '../../types';
import { AutomationPanel } from './automation-panel';
import { ExtensionsPanel } from './extensions-panel';
import { GeneralPanel } from './general-panel';

/* ------------------------------------------------------------------ */
/* 模型                                                                */
/* ------------------------------------------------------------------ */

type Capability = 'tools' | 'vision' | 'reasoning' | 'embedding';

const CAPABILITY_LABELS: Record<Capability, string> = {
  tools: '工具调用',
  vision: '视觉',
  reasoning: '推理',
  embedding: '向量（Embedding）',
};

const CAPABILITIES: Capability[] = ['tools', 'vision', 'reasoning', 'embedding'];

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
  };
}

function formatBytes(size: number): string {
  if (size >= 1024 * 1024) return `${(size / 1024 / 1024).toFixed(1)} MB`;
  if (size >= 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${size} B`;
}

function ModelsPanel() {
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
      name: 'DeepSeek',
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
        current.name.trim() && current.name !== preset.label
          ? current.name
          : next.label === '自定义（OpenAI-compatible）'
            ? ''
            : next.label,
      baseUrl: next.baseUrl,
      apiKeyEnv: next.apiKeyEnv,
    }));
  };

  const pickDiscovered = (item: DiscoveredModel) => {
    setEditingId('');
    setPresetId('ollama');
    setTestResult(null);
    setForm({
      ...EMPTY_MODEL_FORM,
      name: `Ollama · ${item.id}`,
      modelName: item.id,
      baseUrl: 'http://127.0.0.1:11434/v1',
      apiKeyEnv: '',
      apiKey: '',
      contextWindow: item.contextWindow ? String(item.contextWindow) : EMPTY_MODEL_FORM.contextWindow,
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
    }));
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
      setTestResult({ ok: false, message: reason?.message ?? '测试失败' });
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
      setNotice({ ok: result.ok, message: `${model.name}：${result.message}` });
    } catch (reason: any) {
      setNotice({ ok: false, message: reason?.message ?? '测试失败' });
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
        if (result.items.length === 0) setRemoteMessage('服务商没有返回可用模型，请手动填写模型名称');
      } else {
        setRemoteMessage(result.message ?? '无法获取模型列表，请手动填写');
      }
    } catch (reason: any) {
      setRemoteMessage(reason?.message ?? '无法获取模型列表');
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
      setError(reason?.message ?? '保存失败');
    }
  };

  const remove = async (model: Model) => {
    if (!window.confirm(`删除模型「${model.name}」？`)) return;
    setError('');
    try {
      await api.deleteModel(model.id);
      await reloadSecrets();
      await refreshModels();
    } catch (reason: any) {
      setError(reason?.message ?? '删除失败');
    }
  };

  const clearSecret = async (model: Model) => {
    if (!window.confirm(`清除模型「${model.name}」保存的 API Key？`)) return;
    try {
      await deleteModelSecret(model.id);
      await reloadSecrets();
    } catch (reason: any) {
      setError(reason?.message ?? '清除密钥失败');
    }
  };

  if (!ready) {
    return (
      <section className="panel-card">
        <div className="empty-state">正在加载模型…</div>
      </section>
    );
  }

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
      {notice && (
        <div className={`test-result ${notice.ok ? 'ok' : 'fail'}`}>
          <span>{notice.message}</span>
          <button onClick={() => setNotice(null)} title="关闭">
            <Icon name="close" size={13} />
          </button>
        </div>
      )}

      <section className="panel-card">
        <div className="panel-head">
          <h2 className="panel-title">已配置模型</h2>
          <button className="btn btn-primary btn-sm" onClick={openCreate}>
            <Icon name="plus" size={14} /> 添加模型
          </button>
        </div>
        {models.length === 0 ? (
          <div className="empty-state">还没有模型。添加一个云端 API，或连接本机 Ollama。</div>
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
                          {CAPABILITY_LABELS[capability as Capability] ?? capability}
                        </span>
                      ))}
                    </div>
                    <div className="row-sub">
                      {model.baseUrl ?? '内置'} · 上下文 {model.contextWindow} · 输出 {model.maxOutputTokens}
                      {' · '}
                      {hasSecret ? '密钥：已保存到本机' : model.apiKeyEnv ? `密钥：环境变量 ${model.apiKeyEnv}` : '密钥：未设置'}
                    </div>
                  </div>
                  <div className="row-actions">
                    <button className="btn btn-ghost btn-sm" onClick={() => void testSaved(model)}>
                      测试
                    </button>
                    <button className="btn btn-ghost btn-sm" onClick={() => openEdit(model)}>
                      编辑
                    </button>
                    <button className="btn btn-ghost btn-sm danger" onClick={() => void remove(model)}>
                      删除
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
            <h2 className="panel-title">{editingId ? '编辑模型' : '添加模型'}</h2>
            <button className="link-btn" onClick={() => setFormOpen(false)}>
              取消
            </button>
          </div>
          <form className="form-grid" onSubmit={save}>
            <label className="field">
              <span>服务商预设</span>
              <Select
                value={presetId}
                options={PROVIDER_PRESETS.map((item) => ({ value: item.id, label: item.label }))}
                onChange={choosePreset}
                ariaLabel="服务商预设"
                variant="field"
              />
            </label>
            <label className="field">
              <span>显示名称</span>
              <input
                value={form.name}
                onChange={(event) => update({ name: event.target.value })}
                placeholder="例如 DeepSeek V3"
                required
              />
            </label>
            <label className="field">
              <span>模型名称</span>
              <input
                value={form.modelName}
                onChange={(event) => update({ modelName: event.target.value })}
                placeholder={preset.modelHint}
                required
              />
            </label>
            <label className="field span-2">
              <span>Base URL</span>
              <input
                value={form.baseUrl}
                onChange={(event) => update({ baseUrl: event.target.value })}
                placeholder="https://api.deepseek.com/v1"
              />
            </label>
            <label className="field span-2">
              <span>API Key（可选，保存到系统钥匙串）</span>
              <input
                type="password"
                value={form.apiKey}
                onChange={(event) => update({ apiKey: event.target.value })}
                placeholder={
                  editingId && secretIds.includes(editingId)
                    ? '已保存密钥，留空保持不变'
                    : 'sk-…'
                }
                autoComplete="off"
              />
              <small className="field-hint">没有在这里保存时，也可以展开高级设置，改用环境变量。</small>
            </label>
            <div className="field span-2">
              <span>模型能力</span>
              <div className="cap-row" role="group" aria-label="模型能力">
                {CAPABILITIES.map((capability) => {
                  const checked = form.capabilities.includes(capability);
                  const hint =
                    capability === 'tools'
                      ? '支持工具调用 / function calling，关闭后模型不会收到工具定义'
                      : capability === 'vision'
                        ? '支持图片输入，可用于 read_image 与 Computer Use 截图'
                        : capability === 'reasoning'
                          ? '支持 reasoning_effort 推理强度透传'
                          : '用于知识库向量检索的 Embedding 模型';
                  return (
                    <label
                      key={capability}
                      className={`cap-option ${checked ? 'selected' : ''}`}
                      title={hint}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        aria-label={CAPABILITY_LABELS[capability]}
                        onChange={() => toggleCapability(capability)}
                      />
                      <span className="cap-option-check" aria-hidden="true">
                        <Icon name="check" size={12} />
                      </span>
                      <span className="cap-option-label">{CAPABILITY_LABELS[capability]}</span>
                    </label>
                  );
                })}
              </div>
              <small className="field-hint">
                不确定时保持默认。模型是否支持工具、视觉或推理，决定助手能获得哪些上下文能力。
              </small>
            </div>

            <details className="advanced-panel span-2 model-advanced-panel">
              <summary>高级设置（协议、上下文窗口与生成参数）</summary>
              <div className="form-grid advanced-form-grid">
                <label className="field">
                  <span>协议</span>
                  <Select
                    value={form.providerType}
                    options={[
                      { value: 'openai_compatible', label: 'OpenAI-compatible' },
                      { value: 'mock', label: '离线诊断（仅排障）' },
                    ]}
                    onChange={(value) => update({ providerType: value as ModelForm['providerType'] })}
                    ariaLabel="协议"
                    variant="field"
                  />
                </label>
                <label className="field">
                  <span>API Key 环境变量名（可选）</span>
                  <input
                    value={form.apiKeyEnv}
                    onChange={(event) => update({ apiKeyEnv: event.target.value })}
                    placeholder="例如 DEEPSEEK_API_KEY"
                  />
                </label>
                <label className="field">
                  <span>上下文窗口（tokens）</span>
                  <input
                    type="number"
                    min={1024}
                    value={form.contextWindow}
                    onChange={(event) => update({ contextWindow: event.target.value })}
                  />
                </label>
                <label className="field">
                  <span>最大输出（tokens）</span>
                  <input
                    type="number"
                    min={128}
                    value={form.maxOutputTokens}
                    onChange={(event) => update({ maxOutputTokens: event.target.value })}
                  />
                </label>
                <label className="field">
                  <span>温度</span>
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
                  <span>描述（可选）</span>
                  <input
                    value={form.description}
                    onChange={(event) => update({ description: event.target.value })}
                    placeholder="这个模型用来做什么"
                  />
                </label>
                <div className="field-hint span-2">
                  密钥优先读取系统钥匙串里保存的 API Key；没有保存时再读环境变量。数据库只保存环境变量名，不保存明文 Key。
                  开启「推理」后，对话输入栏可选择推理强度；关闭「工具调用」时，模型不会收到工具定义。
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
                {discoveringRemote ? '拉取中…' : '拉取模型列表'}
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void runTest()} disabled={testing}>
                {testing ? '测试中…' : '测试连接'}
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
                  清除已存密钥
                </button>
              )}
              <span className="grow" />
              <button type="button" className="btn btn-ghost" onClick={() => setFormOpen(false)}>
                取消
              </button>
              <button className="btn btn-primary" type="submit">
                {editingId ? '保存修改' : '保存模型'}
              </button>
            </div>
          </form>
        </section>
      )}

      <section className="panel-card">
        <div className="panel-head">
          <h2 className="panel-title">本机 Ollama</h2>
          <span className="panel-sub">
            {discoverReachable === null
              ? '探测中…'
              : discoverReachable
                ? `${discovered.length} 个已下载模型`
                : '未检测到 Ollama'}
          </span>
        </div>
        {discovered.length === 0 ? (
          <div className="empty-state compact">
            {discoverReachable === false
              ? '启动本机 Ollama 后刷新，即可自动发现已下载模型。'
              : discoverReachable
                ? 'Ollama 在线，但没有已下载的模型。'
                : '正在探测…'}
          </div>
        ) : (
          <div className="discovered-list">
            {discovered.map((item) => (
              <button
                className="discovered-item"
                key={item.id}
                onClick={() => pickDiscovered(item)}
                title="点击填入表单"
              >
                <span className="discovered-name">{item.id}</span>
                <span className="discovered-meta">
                  {item.size ? `${(item.size / 1024 / 1024 / 1024).toFixed(1)} GB` : '本地'}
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

const DEFAULT_PROMPT = '你是一个专业、简洁、善于使用工具与上下文的助手。';
const CODING_AGENT_PROMPT = [
  '你是「编码工程师」，在 Glass Harness 里负责把工作区中的代码任务真正完成。',
  '工作准则：',
  '1. 动手前先用 inspect_project 了解项目栈、脚本和 Git 状态，再用 glob / grep / read_file 定位相关实现，不要凭空猜。',
  '2. 修改前先说明准备改什么；优先用 edit_file / apply_patch 做最小、聚焦的多文件改动，所有文件操作留在当前工作区。',
  '3. 修改后必须运行最相关的测试、类型检查或构建，读取结果并修复失败；不能把没有执行的检查说成通过。',
  '4. 收尾用 git_status / git_diff 检查最终改动，简要报告改了什么、执行了哪些验证、还有什么风险。',
  '5. 复杂任务用 todo_write 维护步骤；需要用户决定时用 ask_user_question。',
].join('\n');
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
  label: string;
  description: string;
  tools: string[];
};

const CAPABILITY_GROUPS: CapabilityGroup[] = [
  {
    id: 'basic',
    label: '基础信息',
    description: '计算与读取当前时间',
    tools: ['calculator', 'current_time'],
  },
  {
    id: 'workspace',
    label: '工作区与编码',
    description: '读取和修改项目文件、运行命令、查看 Git 改动并支持回滚',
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
    label: '联网检索',
    description: '搜索公开网页并读取页面内容',
    tools: ['web_search', 'web_fetch'],
  },
  {
    id: 'computer',
    label: '电脑操控',
    description: '查看屏幕并控制鼠标、键盘和应用',
    tools: ['computer'],
  },
  {
    id: 'remote',
    label: '远程服务器',
    description: '通过系统 SSH 在服务器上执行命令',
    tools: ['ssh_exec'],
  },
  {
    id: 'collaboration',
    label: '任务与扩展',
    description: '向用户提问、维护待办、加载技能和委派只读子任务',
    tools: ['ask_user_question', 'todo_write', 'load_skill', 'run_subagent'],
  },
];

const KNOWN_CAPABILITY_TOOLS = new Set(CAPABILITY_GROUPS.flatMap((group) => group.tools));

function summarizeCapabilities(toolNames: string[]): string {
  const labels = CAPABILITY_GROUPS.filter((group) =>
    group.tools.some((name) => toolNames.includes(name)),
  ).map((group) => group.label);
  if (toolNames.some((name) => !KNOWN_CAPABILITY_TOOLS.has(name))) labels.push('其他能力');
  return labels.length > 0 ? labels.join('、') : '未启用工具';
}

function emptyAgentForm(modelId: string): AgentForm {
  return {
    name: '',
    description: '',
    modelId,
    systemPrompt: DEFAULT_PROMPT,
    maxSteps: '8',
    memoryScope: 'default',
    toolNames: [],
    knowledgeBaseIds: [],
  };
}

function AgentsPanel() {
  const { agents, models, tools, ready, refreshAgents, refreshConversations } = useAppData();
  const navigate = useNavigate();
  const [error, setError] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState('');
  const [form, setForm] = useState<AgentForm>(emptyAgentForm(''));
  const [knowledgeBases, setKnowledgeBases] = useState<Array<{ id: string; name: string }>>([]);

  useEffect(() => {
    api
      .knowledgeBases()
      .then((items) => setKnowledgeBases(items.map((item) => ({ id: item.id, name: item.name }))))
      .catch(() => setKnowledgeBases([]));
  }, []);

  const openCreate = () => {
    setEditingId('');
    setForm(emptyAgentForm(models[0]?.id ?? ''));
    setFormOpen(true);
  };

  const openCodingPreset = () => {
    setEditingId('');
    setForm({
      ...emptyAgentForm(models[0]?.id ?? ''),
      name: '编码工程师',
      description: '先检查项目，再读代码、改文件、运行测试并输出 diff',
      systemPrompt: CODING_AGENT_PROMPT,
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
      setError(reason?.message ?? '保存失败');
    }
  };

  const remove = async (agent: Agent) => {
    if (!window.confirm(`删除助手「${agent.name}」？它的所有对话也会被删除。`)) return;
    try {
      await api.deleteAgent(agent.id);
      await refreshAgents();
      await refreshConversations();
    } catch (reason: any) {
      setError(reason?.message ?? '删除失败');
    }
  };

  const startChat = async (agent: Agent) => {
    try {
      const conversation = await api.createConversation(agent.id);
      await refreshConversations();
      navigate(`/chat/${conversation.id}`);
    } catch (reason: any) {
      setError(reason?.message ?? '创建对话失败');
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
        <div className="empty-state">正在加载助手…</div>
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
      label: '其他能力',
      description: '其他可用工具',
      tools: otherTools.map((tool) => tool.name),
      availableTools: otherTools.map((tool) => tool.name),
    });
  }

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
          <h2 className="panel-title">助手</h2>
          <div className="row-actions">
            <button
              className="btn btn-ghost btn-sm"
              onClick={openCodingPreset}
              disabled={models.length === 0 || tools.length === 0}
            >
              编码助手预设
            </button>
            <button className="btn btn-primary btn-sm" onClick={openCreate} disabled={models.length === 0}>
              <Icon name="plus" size={14} /> 新建助手
            </button>
          </div>
        </div>
        <p className="panel-sub panel-sub-block">
          助手决定使用哪个模型、具备哪些能力、可以访问哪些知识库。提示词和执行步数可在高级设置中调整。
        </p>
        {agents.length === 0 ? (
          <div className="empty-state">还没有助手。先创建一个。</div>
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
                      {model?.name ?? '未关联模型'} · {summarizeCapabilities(agent.toolNames)}
                      {agent.knowledgeBaseIds && agent.knowledgeBaseIds.length > 0
                        ? ` · ${agent.knowledgeBaseIds.length} 个知识库`
                        : ' · 可访问全部知识库'}
                    </div>
                  </div>
                  <div className="row-actions">
                    <button className="btn btn-ghost btn-sm" onClick={() => void startChat(agent)}>
                      对话
                    </button>
                    <button className="btn btn-ghost btn-sm" onClick={() => openEdit(agent)}>
                      编辑
                    </button>
                    <button className="btn btn-ghost btn-sm danger" onClick={() => void remove(agent)}>
                      删除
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
            <h2 className="panel-title">{editingId ? '编辑助手' : '新建助手'}</h2>
            <button className="link-btn" onClick={() => setFormOpen(false)}>
              取消
            </button>
          </div>
          <form className="form-grid" onSubmit={save}>
            <label className="field">
              <span>名称</span>
              <input
                value={form.name}
                onChange={(event) => setForm({ ...form, name: event.target.value })}
                placeholder="例如：研究助手"
                required
              />
            </label>
            <label className="field">
              <span>默认模型</span>
              <Select
                value={form.modelId}
                options={models.map((model) => ({
                  value: model.id,
                  label: model.name,
                  hint: model.modelName,
                }))}
                onChange={(value) => setForm({ ...form, modelId: value })}
                ariaLabel="默认模型"
                variant="field"
              />
            </label>
            <label className="field span-2">
              <span>描述（可选）</span>
              <input
                value={form.description}
                onChange={(event) => setForm({ ...form, description: event.target.value })}
                placeholder="这个助手负责什么"
              />
            </label>

            <div className="span-2">
              <div className="field-label">能力与工具</div>
              <p className="panel-note">
                按任务选择能力组即可，不需要了解每个函数名。灰色或未勾选的能力不会被这个助手调用。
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
                          aria-label={`启用${group.label}`}
                        />
                        <span className="check-card-main">
                          <strong>{group.label}</strong>
                          <span>{group.description}</span>
                        </span>
                        <span className="row-tag">
                          {selectedCount}/{group.availableTools.length}
                        </span>
                      </label>
                      <details className="tool-group-details">
                        <summary>查看单个工具</summary>
                        <div className="check-grid">
                          {group.availableTools.map((name) => {
                            const tool = tools.find((item) => item.name === name);
                            const checked = form.toolNames.includes(name);
                            return (
                              <label key={name} className={`check-card ${checked ? 'selected' : ''}`} title={tool?.description}>
                                <input type="checkbox" checked={checked} onChange={() => toggleTool(name)} />
                                <span className="check-card-main">
                                  <strong>{name}</strong>
                                  <span>{tool?.description ?? '内置工具'}</span>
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
              <div className="field-label">可访问的知识库</div>
              <p className="panel-note">不选择表示可以使用全部知识库；选择后只召回这些知识库中的资料。</p>
              <div className="check-grid">
                {knowledgeBases.length === 0 && <span className="field-hint">还没有知识库</span>}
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
              <summary>高级设置（系统提示词、执行步数与记忆范围）</summary>
              <div className="form-grid advanced-form-grid">
                <label className="field span-2">
                  <span>系统提示词</span>
                  <textarea
                    value={form.systemPrompt}
                    onChange={(event) => setForm({ ...form, systemPrompt: event.target.value })}
                    rows={5}
                  />
                </label>
                <label className="field">
                  <span>最多执行步数</span>
                  <input
                    type="number"
                    min={1}
                    max={50}
                    value={form.maxSteps}
                    onChange={(event) => setForm({ ...form, maxSteps: event.target.value })}
                  />
                </label>
                <label className="field">
                  <span>记忆范围标识</span>
                  <input
                    value={form.memoryScope}
                    onChange={(event) => setForm({ ...form, memoryScope: event.target.value })}
                    placeholder="default"
                  />
                  <small className="field-hint">用于隔离或共享长期记忆，一般保持 default。</small>
                </label>
              </div>
            </details>

            <div className="form-actions span-2">
              <button type="button" className="btn btn-ghost" onClick={() => setFormOpen(false)}>
                取消
              </button>
              <button className="btn btn-primary" type="submit">
                {editingId ? '保存修改' : '创建助手'}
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
        setStatusError(reason?.message ?? '无法读取能力状态');
      });
  }, []);

  const computerStatus = diagnostics?.capabilities.computer ?? null;
  const sshStatus = diagnostics?.capabilities.ssh ?? null;

  if (!ready) {
    return (
      <section className="panel-card">
        <div className="empty-state">正在加载能力状态…</div>
      </section>
    );
  }

  const computerReady =
    Boolean(computerStatus?.supported) &&
    computerStatus?.accessibilityTrusted !== false &&
    computerStatus?.powershellAvailable !== false;
  const computerStateLabel = !computerStatus
    ? statusError
      ? '状态读取失败'
      : '检测中…'
    : !computerStatus.supported
      ? '当前平台不支持'
      : computerStatus.backend === 'windows'
        ? computerStatus.powershellAvailable === false
          ? 'PowerShell 不可用'
          : '已就绪 · 待真机复验'
        : computerStatus.accessibilityTrusted === true
          ? '已就绪'
          : computerStatus.accessibilityTrusted === false
            ? '需要系统权限'
            : '权限状态未知';

  return (
    <div className="stack">
      <section className="panel-card">
        <div className="panel-head">
          <h2 className="panel-title">能力与权限</h2>
          <span className="panel-sub">只展示用户需要知道的准备条件与限制</span>
        </div>
        <p className="panel-note">
          工具函数名属于实现细节，不需要在这里逐项管理。助手能做什么由「助手 → 能力与工具」决定，高风险动作统一受当前权限模式控制。
        </p>
        <div className="capability-status-grid">
          <article className="capability-status-card">
            <div className="capability-status-head">
              <strong>工作区与编码</strong>
              <span className={`status-pill ${tools.length > 0 ? 'connected' : 'error'}`}>
                {tools.length > 0 ? '可用' : '不可用'}
              </span>
            </div>
            <p>读取项目、修改文件、运行测试、查看 Git 改动，并支持从对话回滚文件变更。</p>
            <small>需要先在对话顶部选择工作区；写入和执行命令会按当前权限模式请求确认。</small>
          </article>

          <article className="capability-status-card">
            <div className="capability-status-head">
              <strong>远程服务器</strong>
              <span
                className={`status-pill ${
                  !sshStatus ? 'unknown' : sshStatus.available ? 'connected' : 'error'
                }`}
              >
                {!sshStatus ? '检测中…' : sshStatus.available ? '已就绪' : '未检测到'}
              </span>
            </div>
            <p>通过系统 SSH 在远程服务器执行命令，复用 ~/.ssh/config、密钥文件和 ssh-agent。</p>
            <small>
              {sshStatus?.hint ?? '正在检测系统 OpenSSH；不会在对话中索取或保存密码。'}
            </small>
          </article>

          <article className="capability-status-card">
            <div className="capability-status-head">
              <strong>电脑操控</strong>
              <span className={`status-pill ${computerReady ? 'connected' : 'unknown'}`}>
                {computerStateLabel}
              </span>
            </div>
            <p>查看屏幕、打开应用、点击、拖拽、滚动、输入文本和按键。</p>
            <small>
              {computerStatus?.hint ?? '正在检测当前系统的桌面控制能力。'}
              {computerStatus?.screen
                ? ` 主屏幕 ${computerStatus.screen.width}×${computerStatus.screen.height}。`
                : ''}
            </small>
          </article>

          <article className="capability-status-card">
            <div className="capability-status-head">
              <strong>扩展与协作</strong>
              <span className="status-pill unknown">按需启用</span>
            </div>
            <p>联网检索、技能、子任务和 MCP 服务由助手能力组或扩展设置单独控制。</p>
            <small>未启用的能力不会出现在模型上下文中；需要接入外部服务时可到「扩展与规则」配置。</small>
          </article>
        </div>
        {statusError && <div className="field-hint danger-text">{statusError}</div>}
      </section>

      <section className="panel-card">
        <details className="advanced-panel developer-details">
          <summary>开发者详情：内置工具清单（{tools.length}）</summary>
          <p className="panel-note">
            这里是实现层调试信息。普通使用只需要管理助手的能力组；遇到权限、兼容或排障问题时可展开核对。
          </p>
          {tools.length === 0 ? (
            <div className="empty-state compact">还没有可用工具。</div>
          ) : (
            <div className="row-list">
              {tools.map((tool) => (
                <div className="row-card" key={tool.name}>
                  <div className="row-main">
                    <div className="row-title">
                      <span className="mono">{tool.name}</span>
                      {tool.kind && <span className="row-tag">{tool.kind}</span>}
                      {tool.requiresWorkspace && <span className="row-tag">需要工作区</span>}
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
      setBackupMessage(`已备份：${result.file}（${formatBytes(result.size)}）`);
      setBackups(await api.backups());
    } catch (reason: any) {
      setError(reason?.message ?? '备份失败');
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
      setDirMessage('已保存。重启 Glass Harness 后生效（旧数据不会自动迁移）。');
    } catch (reason: any) {
      setError(reason?.message ?? '保存数据目录失败');
    } finally {
      setDirBusy(false);
    }
  };

  const resetAll = async () => {
    const first = window.prompt('这会清空全部对话、记忆、知识库、助手与模型配置（不可恢复）。\n请输入 RESET 确认：');
    if (first !== 'RESET') return;
    if (!window.confirm('确定要重置所有数据吗？此操作不可撤销。')) return;
    setResetBusy(true);
    setError('');
    try {
      await api.resetAll();
      await Promise.all([refreshHealth(), refreshModels(), refreshAgents(), refreshConversations()]);
      navigate('/chat');
    } catch (reason: any) {
      setError(reason?.message ?? '重置失败');
    } finally {
      setResetBusy(false);
    }
  };

  if (!health) {
    return (
      <section className="panel-card">
        <div className="empty-state">正在读取运行状态…</div>
      </section>
    );
  }

  const gatewayUrl = window.desktopRuntime?.apiBaseUrl ?? 'http://127.0.0.1:4000/api';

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
          <h2 className="panel-title">本地数据</h2>
          <span className="panel-sub">默认仅保存在这台电脑</span>
        </div>
        <p className="panel-note">
          对话、记忆、知识库、助手与模型配置都保存在本机。更换设备或迁移前建议先创建一个备份。
        </p>
        <details className="advanced-panel">
          <summary>运行详情（开发者）</summary>
          <div className="kv-list">
            <div className="kv-row">
              <span className="kv-key">版本 / 存储</span>
              <span className="kv-value mono">v{health.version} · SQLite（WAL）</span>
            </div>
            <div className="kv-row">
              <span className="kv-key">数据文件</span>
              <span className="kv-value mono">{health.storage.file}</span>
            </div>
            <div className="kv-row">
              <span className="kv-key">本机 Ollama</span>
              <span className="kv-value">
                {health.ollama.reachable ? '在线' : '未检测到'} · {health.ollama.baseUrl}
              </span>
            </div>
            <div className="kv-row">
              <span className="kv-key">设置文件</span>
              <span className="kv-value mono">{settingsFile || '—'}</span>
            </div>
            <div className="kv-row">
              <span className="kv-key">日志文件</span>
              <span className="kv-value mono">{health.logFile ?? '开发模式：输出到终端'}</span>
            </div>
            <div className="kv-row">
              <span className="kv-key">Gateway</span>
              <span className="kv-value mono">{gatewayUrl}</span>
            </div>
            <div className="kv-row">
              <span className="kv-key">运行时长</span>
              <span className="kv-value">{Math.floor(health.uptimeSeconds / 60)} 分钟</span>
            </div>
          </div>
          <div className="stat-grid stat-grid-inline">
            <div className="stat"><span>助手</span><strong>{health.counts.agents}</strong></div>
            <div className="stat"><span>模型</span><strong>{health.counts.models}</strong></div>
            <div className="stat"><span>对话</span><strong>{health.counts.conversations}</strong></div>
            <div className="stat"><span>运行记录</span><strong>{health.counts.runs}</strong></div>
            <div className="stat"><span>记忆</span><strong>{health.counts.memories}</strong></div>
            <div className="stat"><span>知识库</span><strong>{health.counts.knowledgeBases}</strong></div>
          </div>
        </details>
      </section>

      <section className="panel-card">
        <div className="panel-head">
          <h2 className="panel-title">备份</h2>
          <button className="btn btn-primary btn-sm" onClick={() => void doBackup()} disabled={backupBusy}>
            {backupBusy ? '备份中…' : '立即备份'}
          </button>
        </div>
        <p className="panel-sub panel-sub-block">
          生成一份可恢复的本地快照，保存在数据目录的 backups/ 下。建议在重置或迁移前先备份。
        </p>
        {backupMessage && <div className="test-result ok">{backupMessage}</div>}
        {backups.length === 0 ? (
          <div className="empty-state compact">还没有备份。</div>
        ) : (
          <div className="row-list">
            {backups.slice(0, 8).map((item) => (
              <div className="row-card" key={item.name}>
                <div className="row-main">
                  <div className="row-title mono">{item.name}</div>
                  <div className="row-sub">
                    {formatBytes(item.size)} · {new Date(item.createdAt).toLocaleString([], { hour12: false })}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="panel-card">
        <div className="panel-head">
          <h2 className="panel-title">数据目录</h2>
          <span className="panel-sub">当前：{dataDir || health.storage.file}</span>
        </div>
        <div className="inline-form data-dir-form">
          <input value={dirInput} onChange={(event) => setDirInput(event.target.value)} aria-label="数据目录" />
          <button className="btn btn-ghost btn-sm" onClick={() => void saveDataDir()} disabled={dirBusy || !dirInput.trim()}>
            {dirBusy ? '保存中…' : '保存'}
          </button>
        </div>
        <p className="panel-note">
          修改后需要重启应用才生效；旧目录里的数据不会自动迁移，请先做一次备份。
        </p>
        {dirMessage && <div className="test-result ok">{dirMessage}</div>}
      </section>

      <section className="panel-card">
        <div className="panel-head">
          <h2 className="panel-title">重置数据</h2>
        </div>
        <p className="panel-note">
          清空全部对话、运行记录、记忆、知识库、助手与模型，并恢复初始种子数据。操作不可恢复，建议先备份。
        </p>
        <div className="form-actions reset-actions">
          <button className="btn btn-ghost btn-sm danger" onClick={() => void resetAll()} disabled={resetBusy}>
            {resetBusy ? '重置中…' : '重置所有数据'}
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

const ADVANCED_SECTIONS: Array<{ id: AdvancedSection; label: string; description: string }> = [
  { id: 'capabilities', label: '能力状态', description: '查看平台能力、权限条件与限制' },
  { id: 'extensions', label: '扩展与规则', description: 'MCP、技能、命令、规则与插件' },
  { id: 'data', label: '数据与备份', description: '本地数据、备份与重置' },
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
  return (
    <div className="stack">
      <div className="settings-advanced-note">
        <strong>高级设置</strong>
        <span>普通使用不需要改这里。仅在接入自定义服务、配置扩展、备份数据或排障时使用。</span>
      </div>
      <div className="sub-tabs" role="tablist" aria-label="高级设置分区">
        {ADVANCED_SECTIONS.map((item) => (
          <button
            key={item.id}
            className={`sub-tab ${section === item.id ? 'active' : ''}`}
            role="tab"
            aria-selected={section === item.id}
            title={item.description}
            onClick={() => onSectionChange(item.id)}
          >
            {item.label}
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
