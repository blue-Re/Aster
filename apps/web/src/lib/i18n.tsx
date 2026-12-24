import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { getPref, setPref } from '../state/prefs';

export type Lang = 'zh' | 'en';

/** [简体中文, English] —— 覆盖主框架 / 导航 / 对话首页 / 设置通用 / 引导 / 斜杠命令等核心界面文案 */
const DICT: Record<string, [string, string]> = {
  // 侧栏 / 导航
  'nav.newChat': ['新对话', 'New chat'],
  'nav.search': ['搜索对话与内容（⌘K）', 'Search chats and messages (⌘K)'],
  'nav.searchLabel': ['搜索对话', 'Search conversations'],
  'nav.clearSearch': ['清空搜索', 'Clear search'],
  'nav.today': ['今天', 'Today'],
  'nav.yesterday': ['昨天', 'Yesterday'],
  'nav.week': ['7 天内', 'Previous 7 days'],
  'nav.older': ['更早', 'Older'],
  'nav.pinned': ['已置顶', 'Pinned'],
  'nav.archived': ['已归档', 'Archived'],
  'nav.library': ['知识库', 'Knowledge'],
  'nav.knowledge': ['知识库', 'Knowledge'],
  'nav.memory': ['记忆', 'Memory'],
  'nav.evals': ['评测', 'Evals'],
  'nav.settings': ['设置', 'Settings'],
  'nav.loading': ['正在加载…', 'Loading…'],
  'nav.noConversations': ['还没有对话', 'No conversations yet'],
  'nav.searching': ['正在搜索…', 'Searching…'],
  'nav.noMatches': ['没有匹配的对话', 'No matching conversations'],

  // 对话首页 / 输入框
  'chat.newTitle': ['新对话', 'New conversation'],
  'chat.welcomeTitle': ['今天想做点什么？', 'What would you like to do today?'],
  'chat.welcomeSub': [
    '选一个模板开始，或直接在下方输入你的问题。本地模型与云端模型都可以用。',
    'Pick a template to get started, or just type below. Local and cloud models both work.',
  ],
  'chat.noModelTitle': ['先连接一个模型', 'Connect a model first'],
  'chat.noModelSub': [
    '可以用本机 Ollama，也可以用云端 API（DeepSeek、OpenAI、OpenRouter、硅基流动…）。',
    'Use a local Ollama model or a cloud API (DeepSeek, OpenAI, OpenRouter, SiliconFlow…).',
  ],
  'chat.goSettings': ['去设置模型', 'Open model settings'],
  'chat.placeholder': ['给 Glass Harness 发消息…', 'Message Glass Harness…'],
  'chat.placeholderRunning': ['正在回答…', 'Answering…'],
  'chat.inputLabel': ['输入消息', 'Message input'],
  'chat.hint': [
    'Enter 发送 · Shift + Enter 换行 · / 使用命令 · @ 引用文件 / 会话 / 知识库（@memory:关键词 引用记忆）· 计划模式只出方案不执行',
    'Enter to send · Shift + Enter for a new line · / for commands · @ to reference files / chats / knowledge · Plan mode only drafts a plan',
  ],
  'chat.plan': ['计划', 'Plan'],
  'chat.planHint': ['计划模式：只输出计划，不调用工具', 'Plan mode: only draft a plan, no tool calls'],
  'chat.send': ['发送', 'Send'],
  'chat.stop': ['停止生成', 'Stop generating'],
  'chat.templates': ['示例任务', 'Starter tasks'],
  'tpl.all': ['全部', 'All'],
  'tpl.writing': ['写作整理', 'Writing'],
  'tpl.coding': ['编程调试', 'Coding'],
  'tpl.analysis': ['分析调研', 'Analysis'],
  'tpl.automation': ['自动化', 'Automation'],

  // 设置
  'settings.title': ['设置', 'Settings'],
  'settings.desc': [
    '管理模型、助手、自动化与外观；自定义服务、规则、数据和排障放在高级设置。',
    'Manage models, assistants, automation and appearance; integrations, rules, data and diagnostics live under Advanced.',
  ],
  'settings.tab.models': ['模型', 'Models'],
  'settings.tab.agents': ['助手', 'Assistants'],
  'settings.tab.tools': ['工具', 'Tools'],
  'settings.tab.extensions': ['扩展', 'Extensions'],
  'settings.tab.automation': ['自动化', 'Automation'],
  'settings.tab.general': ['通用', 'General'],
  'settings.tab.data': ['数据与备份', 'Data & backup'],
  'settings.tab.advanced': ['高级', 'Advanced'],

  // 设置 → 通用
  'general.appearance': ['外观', 'Appearance'],
  'general.appearanceHint': ['选择主题；「跟随系统」会随 macOS / Windows 的深浅色自动切换。', 'Pick a theme; “System” follows macOS / Windows appearance.'],
  'general.theme.system': ['跟随系统', 'Follow system'],
  'general.theme.dark': ['深色', 'Dark'],
  'general.theme.light': ['浅色', 'Light'],
  'general.language': ['语言', 'Language'],
  'general.languageHint': ['界面语言（核心界面文案中 / 英；部分旧面板仍在补齐英文）。', 'Interface language (core UI is bilingual; some legacy panels are still being translated).'],
  'general.lang.zh': ['简体中文', '简体中文'],
  'general.lang.en': ['English', 'English'],
  'general.updates': ['版本与更新', 'Version & updates'],
  'general.updatesHint': [
    '桌面安装版支持自动检查更新：发现新版本后可下载并在重启时安装。',
    'The installed desktop app can check for updates: download a new version and install it on restart.',
  ],
  'general.currentVersion': ['当前版本', 'Current version'],
  'general.checkUpdate': ['检查更新', 'Check for updates'],
  'general.downloadUpdate': ['下载更新', 'Download update'],
  'general.installUpdate': ['重启并安装', 'Restart & install'],
  'general.releaseNotes': ['更新说明', 'Release notes'],
  'general.webUpdateNote': ['自动更新仅在桌面安装版可用；当前在浏览器中访问。', 'Auto-update is only available in the installed desktop app (you are in a browser).'],
  'general.diagnostics': ['诊断与反馈', 'Diagnostics & feedback'],
  'general.diagnosticsHint': [
    '诊断信息只保存在本机（启动耗时、运行错误），不会自动上传；开启后写入本地 diagnostics 目录，方便你反馈问题时附上。',
    'Diagnostics stay on this machine (startup time, runtime errors) and are never uploaded automatically. When enabled they are written to a local diagnostics folder you can attach to a bug report.',
  ],
  'general.telemetry': ['允许在本机记录诊断信息', 'Record diagnostics locally'],
  'general.telemetryUnavailable': ['（浏览器模式：无桌面诊断）', '(browser mode: desktop diagnostics unavailable)'],
  'general.startupTime': ['启动耗时', 'Startup time'],
  'general.copyDiagnostics': ['复制诊断信息', 'Copy diagnostics'],
  'general.copied': ['已复制', 'Copied'],
  'general.openLogs': ['打开日志目录', 'Open log folder'],
  'general.feedback': ['反馈问题', 'Send feedback'],
  'general.feedbackHint': ['点击复制诊断信息后，把它和问题描述一起发给我们。', 'Copy the diagnostics above and include them with your bug report.'],
  'general.ms': ['毫秒', 'ms'],

  // 评测
  'evals.title': ['评测', 'Evals'],
  'evals.desc': [
    '金标准用例 + 断言 + 可重复执行的回归报告；历史 run 可一键回放。',
    'Golden cases, assertions and repeatable regression reports; replay any past run.',
  ],

  // 斜杠命令
  'slash.new.desc': ['开始一个新对话', 'Start a new conversation'],
  'slash.new.hint': ['', ''],
  'slash.compact.desc': ['把当前对话历史压缩为摘要', 'Compact the current conversation into a summary'],
  'slash.compact.hint': ['', ''],
  'slash.plan.desc': ['切换计划模式；/plan <内容> 直接以计划模式发送', 'Toggle plan mode; /plan <text> sends in plan mode'],
  'slash.plan.hint': ['[内容]', '[text]'],
  'slash.model.desc': ['切换当前对话的模型：/model <模型名>', 'Switch the conversation model: /model <name>'],
  'slash.model.hint': ['<模型名>', '<model name>'],
  'slash.agent.desc': ['切换当前对话的助手：/agent <助手名>', 'Switch the conversation assistant: /agent <name>'],
  'slash.agent.hint': ['<助手名>', '<assistant name>'],
  'slash.clear.desc': ['清空当前对话的历史消息', 'Clear the history of the current conversation'],
  'slash.clear.hint': ['', ''],
  'slash.unknown': ['未知命令：/{name}。输入 / 查看可用命令', 'Unknown command: /{name}. Type / to see available commands'],

  // 首次引导 Onboarding 2.0
  'onboarding.title': ['欢迎使用 Glass Harness', 'Welcome to Glass Harness'],
  'onboarding.subtitle': ['一分钟接入一个模型，就可以开始了。', 'Connect a model in under a minute and get going.'],
  'onboarding.step.source': ['选择模型来源', 'Choose a source'],
  'onboarding.step.configure': ['配置模型', 'Configure model'],
  'onboarding.step.assistant': ['选择助手', 'Pick an assistant'],
  'onboarding.step.done': ['开始使用', 'Get started'],
  'onboarding.cloud.title': ['连接云端 API', 'Connect a cloud API'],
  'onboarding.cloud.sub': ['DeepSeek、OpenAI、OpenRouter、硅基流动… 填入 API Key 即可', 'DeepSeek, OpenAI, OpenRouter, SiliconFlow… just add an API key'],
  'onboarding.local.title': ['使用本机 Ollama', 'Use local Ollama'],
  'onboarding.local.subOn': ['已检测到本机 Ollama，自动发现已下载模型', 'Ollama detected — models will be discovered automatically'],
  'onboarding.local.subOff': ['自动发现本机 Ollama 里已下载的模型', 'Discover models already downloaded in local Ollama'],
  'onboarding.existing': ['已有模型，直接使用 →', 'I already have a model →'],
  'onboarding.skip': ['跳过，稍后设置', 'Skip for now'],
  'onboarding.back': ['← 返回', '← Back'],
  'onboarding.next': ['下一步', 'Next'],
  'onboarding.start': ['开始对话', 'Start chatting'],
  'onboarding.ready': ['准备好了', 'You are all set'],
  'onboarding.defaultModel': ['默认模型：', 'Default model: '],
  'onboarding.defaultAgent': ['默认助手：', 'Default assistant: '],
  'onboarding.followAgentModel': ['沿用助手默认模型', 'Use the assistant’s default model'],
  'onboarding.tryTemplates': ['或者，从一个示例任务开始：', 'Or start from a template:'],
  'onboarding.assistantTip': ['新对话默认使用哪个助手？', 'Which assistant should new chats use?'],
  'onboarding.assistantEmpty': ['还没有助手，稍后可在 设置 → 助手 中创建。', 'No assistants yet — create one later in Settings → Assistants.'],
};

type I18nValue = {
  lang: Lang;
  setLang: (lang: Lang) => void;
  t: (key: string, vars?: Record<string, string | number>) => string;
};

const I18nContext = createContext<I18nValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(() => (getPref('lang') === 'en' ? 'en' : 'zh'));

  const setLang = useCallback((next: Lang) => {
    setLangState(next);
    setPref('lang', next);
  }, []);

  useEffect(() => {
    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
  }, [lang]);

  const t = useCallback(
    (key: string, vars?: Record<string, string | number>) => {
      const entry = DICT[key];
      let text = entry ? (lang === 'en' ? entry[1] : entry[0]) : key;
      if (vars) {
        for (const [name, value] of Object.entries(vars)) {
          text = text.replaceAll(`{${name}}`, String(value));
        }
      }
      return text;
    },
    [lang],
  );

  const value = useMemo<I18nValue>(() => ({ lang, setLang, t }), [lang, setLang, t]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nValue {
  const context = useContext(I18nContext);
  if (context) return context;
  return {
    lang: 'zh',
    setLang: () => undefined,
    t: (key: string, vars?: Record<string, string | number>) => {
      let text = DICT[key]?.[0] ?? key;
      if (vars) for (const [name, value] of Object.entries(vars)) text = text.replaceAll(`{${name}}`, String(value));
      return text;
    },
  };
}

export function pickText<T extends { zh: string; en: string }>(value: T, lang: Lang): string {
  return lang === 'en' ? value.en : value.zh;
}
