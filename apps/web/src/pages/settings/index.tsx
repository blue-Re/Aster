import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../../api';
import { Icon } from '../../components/icons';
import { Select } from '../../components/select';
import { useI18n } from '../../lib/i18n';
import { PROVIDER_PRESETS } from '../../lib/providers';
import { deleteModelSecret, listModelSecretIds, saveModelSecret } from '../../lib/secrets';
import { useAppData } from '../../state/app';
import type { Agent, ComputerStatus, DiscoveredModel, Model } from '../../types';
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
            <label className="field">
              <span>协议</span>
              <Select
                value={form.providerType}
                options={[
                  { value: 'openai_compatible', label: 'OpenAI-compatible' },
                  { value: 'mock', label: '离线诊断（mock）' },
                ]}
                onChange={(value) => update({ providerType: value as ModelForm['providerType'] })}
                ariaLabel="协议"
                variant="field"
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
              <span>API Key（可选，保存到系统钥匙串；留空则使用下面的环境变量）</span>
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
            </label>
            <label className="field">
              <span>或：API Key 环境变量名</span>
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
                required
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
            </div>
            <label className="field span-2">
              <span>描述（可选）</span>
              <input
                value={form.description}
                onChange={(event) => update({ description: event.target.value })}
                placeholder="这个模型用来做什么"
              />
            </label>
            <div className="field-hint span-2">
              密钥优先读取系统钥匙串里保存的 API Key；没有保存时再读环境变量。数据库里只保存环境变量名，不保存明文 Key。
              开启「推理」后，对话输入栏可选推理强度并透传 <code>reasoning_effort</code>；关闭「工具调用」时，这个模型不会收到工具定义。
            </div>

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
          每个助手是一套「模型 + 系统提示词 + 工具 + 记忆范围」的运行配置。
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
                      {model?.name ?? '未关联模型'} · 最多 {agent.maxSteps} 步 · 记忆范围 {agent.memoryScope} ·
                      工具 {agent.toolNames.length ? agent.toolNames.join('、') : '无'}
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
              <span>记忆范围</span>
              <input
                value={form.memoryScope}
                onChange={(event) => setForm({ ...form, memoryScope: event.target.value })}
                placeholder="default"
              />
            </label>
            <div className="span-2">
              <div className="field-label">启用工具</div>
              <div className="check-grid">
                {tools.map((tool) => {
                  const checked = form.toolNames.includes(tool.name);
                  return (
                    <label key={tool.name} className={`check-card ${checked ? 'selected' : ''}`} title={tool.description}>
                      <input type="checkbox" checked={checked} onChange={() => toggleTool(tool.name)} />
                      <span className="check-card-main">
                        <strong>{tool.name}</strong>
                        <span>{tool.description}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
            <div className="span-2">
              <div className="field-label">挂载知识库（不选 = 全部；只影响知识召回范围）</div>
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

function ToolsPanel() {
  const { tools, ready } = useAppData();
  const [computerStatus, setComputerStatus] = useState<ComputerStatus | null>(null);
  const [computerStatusError, setComputerStatusError] = useState('');

  useEffect(() => {
    api
      .computerStatus()
      .then((status) => {
        setComputerStatus(status);
        setComputerStatusError('');
      })
      .catch((reason: any) => {
        setComputerStatus(null);
        setComputerStatusError(reason?.message ?? '无法读取 Computer Use 状态');
      });
  }, []);

  if (!ready) {
    return (
      <section className="panel-card">
        <div className="empty-state">正在加载工具…</div>
      </section>
    );
  }

  const computerStateLabel = !computerStatus
    ? computerStatusError
      ? '状态读取失败'
      : '检测中…'
    : !computerStatus.supported
      ? '当前平台暂不支持'
      : computerStatus.accessibilityTrusted === true
        ? '辅助功能已授权'
        : computerStatus.accessibilityTrusted === false
          ? '需要辅助功能权限'
          : '权限状态未知';

  return (
    <div className="stack">
      <section className="panel-card">
        <div className="panel-head">
          <h2 className="panel-title">可用工具</h2>
          <span className="panel-sub">{tools.length} 个 · 在「助手」里按需启用</span>
        </div>
        {tools.length === 0 ? (
          <div className="empty-state">还没有可用工具。</div>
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
      </section>

      <section className="panel-card">
        <div className="panel-head">
          <h2 className="panel-title">编码闭环</h2>
          <span className="panel-sub">先检查 → 再修改 → 跑验证 → 看 diff</span>
        </div>
        <p className="panel-note">
          内置的「编码工程师」助手（也可在助手页点击「编码助手预设」快速新建）会使用{' '}
          <span className="mono">inspect_project</span> 识别项目栈与脚本，再配合{' '}
          <span className="mono">glob / grep / read_file / apply_patch / run_command</span> 完成修改和验证，最后用{' '}
          <span className="mono">git_status / git_diff</span> 审阅改动。
        </p>
        <p className="panel-note">
          文件读写和终端命令需要在对话顶部选择工作区；只读模式可以查看项目和 Git 信息，每步询问模式会在写入 / 执行前确认，所有文件改动都可从对话里的变更条一键回滚。
        </p>
      </section>

      <section className="panel-card">
        <div className="panel-head">
          <h2 className="panel-title">Computer Use</h2>
          <span className="row-tag">{computerStateLabel}</span>
        </div>
        <p className="panel-note">
          在助手中启用 <span className="mono">computer</span> 后，模型可以先查看当前状态或截图，再通过对话执行打开应用 / 网址、点击、拖拽、滚动、输入文本和按键。需要视觉模型才能理解截图；当前支持 macOS。
        </p>
        {computerStatus && (
          <div className="kv-list">
            <div className="kv-row">
              <span className="kv-key">平台</span>
              <span className="kv-value">{computerStatus.platform === 'darwin' ? 'macOS' : computerStatus.platform}</span>
            </div>
            <div className="kv-row">
              <span className="kv-key">主屏幕</span>
              <span className="kv-value">
                {computerStatus.screen
                  ? `${computerStatus.screen.width}×${computerStatus.screen.height}（${computerStatus.screen.scale}x）`
                  : '—'}
              </span>
            </div>
            <div className="kv-row">
              <span className="kv-key">当前应用</span>
              <span className="kv-value">{computerStatus.activeApp || '—'}</span>
            </div>
            <div className="kv-row">
              <span className="kv-key">权限提示</span>
              <span className="kv-value">{computerStatus.hint}</span>
            </div>
          </div>
        )}
        {computerStatusError && <div className="field-hint danger-text">{computerStatusError}</div>}
        <p className="panel-note">
          只读模式禁止全部 Computer Use；每步询问模式对每次电脑操作单独确认，不提供永久放行；自动模式才直接执行。首次使用请按 macOS 提示授予「辅助功能」和「屏幕录制」权限。
        </p>
      </section>

      <section className="panel-card">
        <div className="panel-head">
          <h2 className="panel-title">扩展与子 agent</h2>
        </div>
        <p className="panel-note">
          四期已接入 <span className="mono">load_skill</span>（按需加载技能）与{' '}
          <span className="mono">run_subagent</span>（并行子 agent）；MCP 服务端的工具在「扩展 → MCP 服务」中配置，启用后自动加入工具列表。
        </p>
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
          <span className="panel-sub">v{health.version} · SQLite（WAL）</span>
        </div>
        <div className="kv-list">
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
      </section>

      <section className="panel-card">
        <div className="panel-head">
          <h2 className="panel-title">备份</h2>
          <button className="btn btn-primary btn-sm" onClick={() => void doBackup()} disabled={backupBusy}>
            {backupBusy ? '备份中…' : '立即备份'}
          </button>
        </div>
        <p className="panel-sub panel-sub-block">
          使用 SQLite VACUUM INTO 生成一致性快照，保存在数据目录的 backups/ 下。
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
          修改后需要重启应用才生效；旧目录里的数据不会自动迁移，请先做一次备份。设置保存在 {settingsFile || 'settings.json'}。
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

      <section className="panel-card">
        <details className="diag">
          <summary>诊断信息</summary>
          <div className="kv-list">
            <div className="kv-row">
              <span className="kv-key">版本</span>
              <span className="kv-value mono">v{health.version}</span>
            </div>
            <div className="kv-row">
              <span className="kv-key">Gateway</span>
              <span className="kv-value mono">{gatewayUrl}</span>
            </div>
            <div className="kv-row">
              <span className="kv-key">数据文件</span>
              <span className="kv-value mono">{health.storage.file}</span>
            </div>
            <div className="kv-row">
              <span className="kv-key">日志文件</span>
              <span className="kv-value mono">{health.logFile ?? '开发模式：输出到终端'}</span>
            </div>
            <div className="kv-row">
              <span className="kv-key">设置文件</span>
              <span className="kv-value mono">{settingsFile || '—'}</span>
            </div>
          </div>
        </details>
      </section>
    </div>
  );
}

/* ------------------------------------------------------------------ */

const TABS = [
  { id: 'models', labelKey: 'settings.tab.models' },
  { id: 'agents', labelKey: 'settings.tab.agents' },
  { id: 'tools', labelKey: 'settings.tab.tools' },
  { id: 'extensions', labelKey: 'settings.tab.extensions' },
  { id: 'automation', labelKey: 'settings.tab.automation' },
  { id: 'general', labelKey: 'settings.tab.general' },
  { id: 'data', labelKey: 'settings.tab.data' },
] as const;

export function SettingsPage() {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const raw = params.get('tab') ?? 'models';
  const tab = TABS.some((item) => item.id === raw) ? raw : 'models';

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
              onClick={() => setParams({ tab: item.id }, { replace: true })}
            >
              {t(item.labelKey)}
            </button>
          ))}
        </div>
        {tab === 'models' && <ModelsPanel />}
        {tab === 'agents' && <AgentsPanel />}
        {tab === 'tools' && <ToolsPanel />}
        {tab === 'extensions' && <ExtensionsPanel />}
        {tab === 'automation' && <AutomationPanel />}
        {tab === 'general' && <GeneralPanel />}
        {tab === 'data' && <DataPanel />}
      </div>
    </div>
  );
}
