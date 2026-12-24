import { app, BrowserWindow, clipboard, dialog, shell, utilityProcess, safeStorage, ipcMain } from 'electron';
import electronUpdater from 'electron-updater';
import { appendFileSync, chmodSync, createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import { desktopLanguage, dt, initDesktopI18n, setDesktopLanguage } from './i18n.mjs';
import { extractClipboardAttachments } from './clipboard-files.mjs';

const { autoUpdater } = electronUpdater;

const __dirname = dirname(fileURLToPath(import.meta.url));
const appStartedAt = Date.now();
let startupMs = null;

function envValue(primary, legacy) {
  return process.env[primary]?.trim() || (legacy ? process.env[legacy]?.trim() : '') || '';
}

function appIconPath(preferIco = false) {
  const base = app.isPackaged ? process.resourcesPath : join(__dirname, '..', 'build');
  return join(base, preferIco ? 'icon.ico' : 'icon.png');
}

function applyDesktopIcon() {
  if (process.platform !== 'darwin' || !app.dock) return;
  const icon = appIconPath(false);
  if (existsSync(icon)) app.dock.setIcon(icon);
}

function hasAppData(dir) {
  return ['aster.db', 'harness.db', 'credentials.json', 'telemetry.json', 'attachments', 'backups', 'skills', 'commands'].some(
    (name) => existsSync(join(dir, name)),
  );
}

function reuseLegacyUserDataIfNeeded() {
  const current = app.getPath('userData');
  // 旧版产品名对应的数据目录：仅用于升级时兼容读取，不是当前产品/安装包名称。
  const legacy = join(app.getPath('appData'), 'Glass Harness');
  if (!hasAppData(current) && hasAppData(legacy)) app.setPath('userData', legacy);
}

app.setName('Aster');
if (process.platform === 'win32') app.setAppUserModelId('com.aster.workspace');
reuseLegacyUserDataIfNeeded();

// 单实例锁
if (!app.requestSingleInstanceLock()) {
  app.quit();
}

let mainWindow = null;
let gatewayProcess = null;
let gatewayLogStream = null;
let apiBaseUrl = 'http://127.0.0.1:4000/api';

/** 自动更新状态（主进程维护，渲染层通过 IPC 订阅） */
let updateState = {
  status: 'idle',
  message: '',
  version: null,
  releaseNotes: null,
  releaseDate: null,
  progress: null,
  updatedAt: null,
};
let updateErrorDetail = '';
let updateErrorKind = 'check';
let updateAction = 'check';

function localizedUpdateMessage(state) {
  switch (state.status) {
    case 'checking':
      return dt('desktop.update.checking');
    case 'available':
      return dt('desktop.update.available', { version: state.version ?? '' });
    case 'up-to-date':
      return dt('desktop.update.upToDate');
    case 'downloading':
      return dt('desktop.update.downloading', { percent: state.progress ?? 0 });
    case 'downloaded':
      return dt('desktop.update.downloaded');
    case 'error':
      return dt(updateErrorKind === 'download' ? 'desktop.update.downloadFailed' : 'desktop.update.checkFailed', {
        error: updateErrorDetail,
      });
    case 'unsupported':
      return dt('desktop.update.devUnsupported');
    default:
      return '';
  }
}


/** ---------------- 密钥存储（OS Keychain / safeStorage） ---------------- */

function credentialsFile() {
  return join(app.getPath('userData'), 'credentials.json');
}

/** 解密后的内存密钥表：{ [modelId]: apiKey } */
function readCredentials() {
  const file = credentialsFile();
  if (!existsSync(file)) return {};
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    const out = {};
    for (const [modelId, value] of Object.entries(raw)) {
      if (typeof value !== 'string') continue;
      try {
        if (value.startsWith('enc:')) {
          if (!safeStorage.isEncryptionAvailable()) continue;
          out[modelId] = safeStorage.decryptString(Buffer.from(value.slice(4), 'base64'));
        } else if (value.startsWith('plain:')) {
          out[modelId] = Buffer.from(value.slice(6), 'base64').toString('utf8');
        }
      } catch {
        // 解密失败（比如换了机器 / 钥匙串不可用）就跳过
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeCredentials(secrets) {
  const file = credentialsFile();
  const stored = {};
  for (const [modelId, value] of Object.entries(secrets)) {
    if (safeStorage.isEncryptionAvailable()) {
      stored[modelId] = `enc:${safeStorage.encryptString(value).toString('base64')}`;
    } else {
      stored[modelId] = `plain:${Buffer.from(value, 'utf8').toString('base64')}`;
    }
  }
  writeFileSync(file, JSON.stringify(stored, null, 2), { mode: 0o600 });
  try {
    chmodSync(file, 0o600);
  } catch {
    // 忽略
  }
}

/** 把内存密钥同步给网关：打包/运行模式走 utilityProcess 消息；开发模式走本地 HTTP */
async function syncSecretsToGateway(change) {
  const secrets = readCredentials();
  if (gatewayProcess) {
    gatewayProcess.postMessage({ type: 'harness:secrets', secrets });
    return;
  }
  try {
    if (change?.deleted) {
      await fetch(`${apiBaseUrl}/models/${encodeURIComponent(change.modelId)}/secret`, { method: 'DELETE' });
    } else if (change?.updated) {
      await fetch(`${apiBaseUrl}/models/${encodeURIComponent(change.modelId)}/secret`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey: secrets[change.modelId] }),
      });
    } else {
      for (const [modelId, apiKey] of Object.entries(secrets)) {
        await fetch(`${apiBaseUrl}/models/${encodeURIComponent(modelId)}/secret`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ apiKey }),
        });
      }
    }
  } catch {
    // 网关还没起来时忽略，下次变更会再同步
  }
}

function registerSecretIpc() {
  ipcMain.handle('harness:secret:set', async (_event, modelId, apiKey) => {
    const id = String(modelId ?? '').trim();
    const value = String(apiKey ?? '').trim();
    if (!id || !value) throw new Error(dt('desktop.secret.empty'));
    const secrets = readCredentials();
    secrets[id] = value;
    writeCredentials(secrets);
    await syncSecretsToGateway({ updated: true, modelId: id });
    return { ok: true };
  });

  ipcMain.handle('harness:secret:delete', async (_event, modelId) => {
    const id = String(modelId ?? '').trim();
    const secrets = readCredentials();
    delete secrets[id];
    writeCredentials(secrets);
    await syncSecretsToGateway({ deleted: true, modelId: id });
    return { ok: true };
  });

  ipcMain.handle('harness:secrets:list', async () => Object.keys(readCredentials()));

  ipcMain.handle('harness:open-path', async (_event, targetPath) => {
    const value = String(targetPath ?? '').trim();
    if (!value) return { ok: false, error: dt('desktop.path.empty') };
    const error = await shell.openPath(value);
    return error ? { ok: false, error } : { ok: true };
  });
}

function registerClipboardIpc() {
  ipcMain.handle('harness:clipboard:attachments', async () => {
    try {
      const items = await clipboard.read();
      return await extractClipboardAttachments(items);
    } catch {
      return { files: [], skipped: [] };
    }
  });
}

/* ---------------- 自动更新（electron-updater，仅打包后的安装版可用） ---------------- */

function normalizeReleaseNotes(notes) {
  if (!notes) return '';
  if (typeof notes === 'string') return notes.slice(0, 8000);
  if (Array.isArray(notes)) {
    return notes
      .map((item) => `## ${item?.version ?? ''}\n${typeof item?.note === 'string' ? item.note : ''}`)
      .join('\n\n')
      .slice(0, 8000);
  }
  return '';
}

function currentUpdateState() {
  return {
    ...updateState,
    supported: app.isPackaged,
    currentVersion: app.getVersion(),
    feedConfigured: Boolean(envValue('ASTER_UPDATE_URL', 'HARNESS_UPDATE_URL')) || app.isPackaged,
  };
}

function broadcastUpdateState(patch) {
  updateState = { ...updateState, ...patch, updatedAt: new Date().toISOString() };
  updateState.message = localizedUpdateMessage(updateState);
  const snapshot = currentUpdateState();
  try {
    mainWindow?.webContents.send('harness:update:status', snapshot);
  } catch {
    // 窗口还没准备好，忽略
  }
  if (readTelemetry().optIn && (patch.status === 'error' || patch.status === 'downloaded' || patch.status === 'available')) {
    recordDiagnostic('update', { status: snapshot.status, version: snapshot.version });
  }
  return snapshot;
}

function configureUpdater() {
  if (!app.isPackaged) return;
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.logger = console;
  // 发布地址默认来自打包时的 publish 配置（app-update.yml）；可用环境变量覆盖（灰度 / 私有部署）
  const feedUrl = envValue('ASTER_UPDATE_URL', 'HARNESS_UPDATE_URL');
  if (feedUrl) {
    try {
      autoUpdater.setFeedURL({ provider: 'generic', url: feedUrl });
    } catch {
      // 忽略非法地址，后续检查会报错
    }
  }
  autoUpdater.on('checking-for-update', () => {
    updateErrorDetail = '';
    updateErrorKind = 'check';
    updateAction = 'check';
    broadcastUpdateState({ status: 'checking' });
  });
  autoUpdater.on('update-available', (info) =>
    broadcastUpdateState({
      status: 'available',
      version: info?.version ?? null,
      releaseNotes: normalizeReleaseNotes(info?.releaseNotes),
      releaseDate: info?.releaseDate ?? null,
      progress: null,
    }),
  );
  autoUpdater.on('update-not-available', (info) =>
    broadcastUpdateState({
      status: 'up-to-date',
      version: info?.version ?? null,
      progress: null,
    }),
  );
  autoUpdater.on('download-progress', (progress) => {
    const percent = Math.max(0, Math.min(100, Math.round(progress?.percent ?? 0)));
    broadcastUpdateState({ status: 'downloading', progress: percent });
  });
  autoUpdater.on('update-downloaded', (info) =>
    broadcastUpdateState({
      status: 'downloaded',
      version: info?.version ?? null,
      progress: 100,
    }),
  );
  autoUpdater.on('error', (error) => {
    updateErrorKind = updateAction === 'download' ? 'download' : 'check';
    updateErrorDetail = error instanceof Error ? error.message : String(error);
    broadcastUpdateState({ status: 'error' });
  });
}

function registerUpdaterIpc() {
  ipcMain.handle('harness:update:state', async () => currentUpdateState());
  ipcMain.handle('harness:update:check', async () => {
    if (!app.isPackaged) {
      return broadcastUpdateState({ status: 'unsupported' });
    }
    try {
      updateErrorDetail = '';
      updateErrorKind = 'check';
      updateAction = 'check';
      broadcastUpdateState({ status: 'checking' });
      await autoUpdater.checkForUpdates();
    } catch (error) {
      updateErrorKind = 'check';
      updateErrorDetail = error instanceof Error ? error.message : String(error);
      broadcastUpdateState({ status: 'error' });
    }
    return currentUpdateState();
  });
  ipcMain.handle('harness:update:download', async () => {
    if (!app.isPackaged) return currentUpdateState();
    try {
      updateErrorDetail = '';
      updateErrorKind = 'download';
      updateAction = 'download';
      await autoUpdater.downloadUpdate();
    } catch (error) {
      updateErrorKind = 'download';
      updateErrorDetail = error instanceof Error ? error.message : String(error);
      broadcastUpdateState({ status: 'error' });
    }
    return currentUpdateState();
  });
  ipcMain.handle('harness:update:install', async () => {
    if (!app.isPackaged) return { ok: false, error: dt('desktop.update.installUnsupported') };
    if (updateState.status !== 'downloaded') return { ok: false, error: dt('desktop.update.notDownloaded') };
    setImmediate(() => {
      try {
        autoUpdater.quitAndInstall(false, true);
      } catch {
        // 忽略
      }
    });
    return { ok: true };
  });
}

/* ---------------- 本地诊断（opt-in，只写本机文件，不上传） ---------------- */

function telemetryFile() {
  return join(app.getPath('userData'), 'telemetry.json');
}

function readTelemetry() {
  try {
    if (!existsSync(telemetryFile())) return { optIn: false };
    const parsed = JSON.parse(readFileSync(telemetryFile(), 'utf8'));
    return { optIn: Boolean(parsed?.optIn) };
  } catch {
    return { optIn: false };
  }
}

function writeTelemetry(next) {
  const value = { optIn: Boolean(next?.optIn) };
  try {
    writeFileSync(telemetryFile(), JSON.stringify(value, null, 2), 'utf8');
  } catch {
    // 忽略写入失败
  }
  return value;
}

function recordDiagnostic(event, data) {
  try {
    const dir = join(app.getPath('userData'), 'diagnostics');
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, 'events.jsonl'), `${JSON.stringify({ time: new Date().toISOString(), event, ...data })}\n`);
  } catch {
    // 忽略
  }
}

function diagnosticsSnapshot() {
  return {
    appVersion: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    platform: process.platform,
    arch: process.arch,
    packaged: app.isPackaged,
    startupMs,
    uptimeSeconds: Math.round(process.uptime()),
    memoryMB: Math.round(process.memoryUsage().rss / 1048576),
    userDataDir: app.getPath('userData'),
    logsDir: join(app.getPath('userData'), 'logs'),
    telemetryOptIn: readTelemetry().optIn,
  };
}

function registerDiagnosticsIpc() {
  ipcMain.handle('harness:diagnostics:get', async () => diagnosticsSnapshot());
  ipcMain.handle('harness:telemetry:get', async () => readTelemetry());
  ipcMain.handle('harness:telemetry:set', async (_event, optIn) => writeTelemetry({ optIn }));
  ipcMain.handle('harness:diagnostics:report', async (_event, event, data) => {
    if (!readTelemetry().optIn) return { ok: false };
    recordDiagnostic(String(event ?? 'renderer'), data && typeof data === 'object' ? data : {});
    return { ok: true };
  });
  ipcMain.handle('harness:open-external', async (_event, url) => {
    const value = String(url ?? '').trim();
    if (!/^https?:\/\//i.test(value)) return { ok: false, error: dt('desktop.openExternal.invalid') };
    await shell.openExternal(value);
    return { ok: true };
  });
}

/** 找一个空闲端口给内置 gateway 使用 */
function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForGateway(port, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (gatewayProcess && gatewayProcess.exitCode !== null) return false;
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (response.ok) return true;
    } catch {
      // 还没起来，继续等
    }
    await sleep(250);
  }
  return false;
}

/** 打包运行时：用 utilityProcess 启动内置 gateway（esbuild 单文件 bundle） */
async function startGateway() {
  const port = await findFreePort();

  const candidates = [
    join(process.resourcesPath ?? '', 'gateway', 'bundle.mjs'),
    join(__dirname, '../../gateway/dist/bundle.mjs'),
    join(__dirname, '../../gateway/dist/index.js'),
  ];
  const entry = candidates.find((candidate) => candidate && existsSync(candidate));
  if (!entry) {
    throw new Error(dt('desktop.gateway.entryNotFound', { candidates: candidates.join('\n') }));
  }

  const dataDir = app.getPath('userData');
  mkdirSync(dataDir, { recursive: true });
  const logDir = join(dataDir, 'logs');
  mkdirSync(logDir, { recursive: true });
  gatewayLogStream = createWriteStream(join(logDir, 'gateway.log'), { flags: 'a' });

  gatewayProcess = utilityProcess.fork(entry, [], {
    env: {
      ...process.env,
      GATEWAY_PORT: String(port),
      ASTER_DATA_DIR: dataDir,
      HARNESS_SECRETS_MANAGED: '1',
      HARNESS_SECRETS: JSON.stringify(readCredentials()),
      ASTER_LOG_FILE: join(logDir, 'gateway.log'),
      LOG_LEVEL: process.env.LOG_LEVEL ?? 'info',
    },
    stdio: 'pipe',
  });
  gatewayProcess.stdout?.on('data', (chunk) => gatewayLogStream?.write(chunk));
  gatewayProcess.stderr?.on('data', (chunk) => gatewayLogStream?.write(chunk));
  gatewayProcess.on('exit', (code) => {
    gatewayLogStream?.write(`\n[gateway exited with code ${code}]\n`);
    gatewayProcess = null;
  });

  const ready = await waitForGateway(port);
  if (!ready) {
    throw new Error(dt('desktop.gateway.startFailed', { log: join(logDir, 'gateway.log') }));
  }
  // 再次推送一次快照，确保启动期间读取到最新密钥
  try {
    gatewayProcess?.postMessage({ type: 'harness:secrets', secrets: readCredentials() });
  } catch {
    // 忽略
  }
  return port;
}

async function createWindow() {
  const devUrl = process.env.ELECTRON_RENDERER_URL;
  let loadTarget;

  if (devUrl) {
    // 开发模式：web 由 vite 提供，gateway 由 `pnpm dev` 启动在默认端口
    loadTarget = { kind: 'url', value: devUrl };
    apiBaseUrl = envValue('ASTER_API_BASE_URL', 'HARNESS_API_BASE_URL') || 'http://127.0.0.1:4000/api';
  } else {
    // 运行模式：自动托管 gateway，并加载打包好的前端
    const port = await startGateway();
    apiBaseUrl = `http://127.0.0.1:${port}/api`;
    const webIndex = app.isPackaged
      ? join(process.resourcesPath, 'web', 'dist', 'index.html')
      : join(__dirname, '../../web/dist/index.html');
    if (!existsSync(webIndex)) {
      throw new Error(dt('desktop.web.distNotFound', { path: webIndex }));
    }
    loadTarget = { kind: 'file', value: webIndex };
  }

  const isMac = process.platform === 'darwin';
  const isWindows = process.platform === 'win32';

  const windowIcon = appIconPath(isWindows);
  mainWindow = new BrowserWindow({
    width: 1480,
    height: 960,
    minWidth: 1120,
    minHeight: 720,
    backgroundColor: '#111214',
    title: 'Aster',
    ...(!isMac && existsSync(windowIcon) ? { icon: windowIcon } : {}),
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    // macOS 红绿灯垂直居中在 38px 的窗口标题安全区（--window-chrome）内
    ...(isMac ? { trafficLightPosition: { x: 16, y: 12 } } : {}),
    // Windows 使用系统窗口控件叠加层，颜色与主区域背景保持一致
    ...(isWindows
      ? { titleBarOverlay: { color: '#111214', symbolColor: '#ececef', height: 40 } }
      : {}),
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      additionalArguments: [`--harness-api=${apiBaseUrl}`],
    },
  });

  if (loadTarget.kind === 'url') {
    await mainWindow.loadURL(loadTarget.value);
    if (process.env.ELECTRON_OPEN_DEVTOOLS === '1') {
      mainWindow.webContents.openDevTools({ mode: 'detach' });
    }
  } else {
    await mainWindow.loadFile(loadTarget.value);
  }

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

function registerLanguageIpc() {
  ipcMain.handle('harness:language:set', async (_event, lang) => {
    const next = lang === 'zh' ? 'zh' : 'en';
    await setDesktopLanguage(next);
    if (updateState.status !== 'idle') {
      updateState = { ...updateState, message: localizedUpdateMessage(updateState) };
      try {
        mainWindow?.webContents.send('harness:update:status', currentUpdateState());
      } catch {
        // 窗口还没准备好，忽略
      }
    }
    return desktopLanguage();
  });
}

app.whenReady().then(async () => {
  await initDesktopI18n(app.getLocale());
  applyDesktopIcon();
  const aboutIcon = appIconPath(process.platform === 'win32');
  app.setAboutPanelOptions({
    applicationName: 'Aster',
    applicationVersion: app.getVersion(),
    copyright: 'Copyright © 2026 Aster',
    credits: 'Local-first agent workspace',
    ...(existsSync(aboutIcon) ? { iconPath: aboutIcon } : {}),
  });
  registerLanguageIpc();
  registerSecretIpc();
  registerClipboardIpc();
  registerUpdaterIpc();
  registerDiagnosticsIpc();
  configureUpdater();
  try {
    await createWindow();
  } catch (error) {
    dialog.showErrorBox(dt('desktop.startup.failedTitle'), error instanceof Error ? error.message : String(error));
    app.quit();
    return;
  }
  startupMs = Date.now() - appStartedAt;
  if (readTelemetry().optIn) recordDiagnostic('app-ready', { startupMs });
  if (app.isPackaged) {
    // 打包后的安装版：稍后静默检查一次更新（不阻塞启动）
    const timer = setTimeout(() => {
      void autoUpdater.checkForUpdates().catch(() => undefined);
    }, 8_000);
    timer.unref?.();
  }
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void createWindow();
    }
  });
});

function shutdownGateway() {
  try {
    gatewayProcess?.kill();
  } catch {
    // 忽略
  }
  gatewayProcess = null;
  try {
    gatewayLogStream?.end();
  } catch {
    // 忽略
  }
  gatewayLogStream = null;
}

app.on('before-quit', shutdownGateway);

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
