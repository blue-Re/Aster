import i18next from 'i18next';

const zh = {
  'desktop.secret.empty': '模型与密钥不能为空',
  'desktop.path.empty': '路径不能为空',
  'desktop.openExternal.invalid': '只支持 http(s) URL',
  'desktop.update.checking': '正在检查更新…',
  'desktop.update.available': '发现新版本 v{version}',
  'desktop.update.upToDate': '当前已是最新版本',
  'desktop.update.downloading': '正在下载更新… {percent}%',
  'desktop.update.downloaded': '更新已下载，重启应用即可安装',
  'desktop.update.checkFailed': '检查更新失败：{error}',
  'desktop.update.downloadFailed': '下载更新失败：{error}',
  'desktop.update.devUnsupported': '当前是开发模式（未打包），自动更新不可用；打包安装版才支持检查更新。',
  'desktop.update.installUnsupported': '当前版本不支持自动安装更新',
  'desktop.update.notDownloaded': '还没有下载完成的更新',
  'desktop.startup.failedTitle': 'Glass Harness 启动失败',
  'desktop.gateway.entryNotFound': '找不到 Gateway 入口（查找过：\n{candidates}）',
  'desktop.gateway.startFailed': 'Gateway 启动失败或超时。日志：{log}',
  'desktop.web.distNotFound': '找不到前端构建产物：{path}\n先执行 pnpm build',
};

const en = {
  'desktop.secret.empty': 'Model and API key cannot be empty',
  'desktop.path.empty': 'Path cannot be empty',
  'desktop.openExternal.invalid': 'Only http(s) URLs are supported',
  'desktop.update.checking': 'Checking for updates…',
  'desktop.update.available': 'Version v{version} is available',
  'desktop.update.upToDate': 'You are up to date',
  'desktop.update.downloading': 'Downloading update… {percent}%',
  'desktop.update.downloaded': 'Update downloaded; restart the app to install',
  'desktop.update.checkFailed': 'Failed to check for updates: {error}',
  'desktop.update.downloadFailed': 'Failed to download update: {error}',
  'desktop.update.devUnsupported': 'Auto-update is unavailable in development mode (unpacked); only packaged installs support update checks.',
  'desktop.update.installUnsupported': 'This version does not support automatic update installation',
  'desktop.update.notDownloaded': 'No downloaded update is ready to install',
  'desktop.startup.failedTitle': 'Glass Harness failed to start',
  'desktop.gateway.entryNotFound': 'Gateway entry not found (checked:\n{candidates})',
  'desktop.gateway.startFailed': 'Gateway failed to start or timed out. Log: {log}',
  'desktop.web.distNotFound': 'Web build not found: {path}\nRun pnpm build first',
};

export const desktopResources = { zh, en };

let initialized = false;

export async function initDesktopI18n(locale = 'en-US') {
  if (!initialized) {
    await i18next.init({
      resources: {
        zh: { translation: desktopResources.zh },
        en: { translation: desktopResources.en },
      },
      lng: /^zh/i.test(locale) ? 'zh' : 'en',
      fallbackLng: 'en',
      keySeparator: false,
      nsSeparator: false,
      initAsync: false,
      interpolation: {
        escapeValue: false,
        prefix: '{',
        suffix: '}',
      },
    });
    initialized = true;
  }
  return i18next.language;
}

export function setDesktopLanguage(lang) {
  return i18next.changeLanguage(lang === 'zh' ? 'zh' : 'en');
}

export function dt(key, vars) {
  return i18next.t(key, vars);
}

export function desktopLanguage() {
  return i18next.language === 'zh' ? 'zh' : 'en';
}
