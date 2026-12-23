import { app, BrowserWindow, dialog, shell, utilityProcess, safeStorage, ipcMain } from 'electron';
import { chmodSync, createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const __dirname = dirname(fileURLToPath(import.meta.url));

app.setName('Glass Harness');

// 单实例锁
if (!app.requestSingleInstanceLock()) {
  app.quit();
}

let mainWindow = null;
let gatewayProcess = null;
let gatewayLogStream = null;
let apiBaseUrl = 'http://127.0.0.1:4000/api';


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
    if (!id || !value) throw new Error('模型与密钥不能为空');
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
    if (!value) return { ok: false, error: 'empty path' };
    const error = await shell.openPath(value);
    return error ? { ok: false, error } : { ok: true };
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
    throw new Error(`找不到 Gateway 入口（查找过：\n${candidates.join('\n')}）`);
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
      HARNESS_DATA_DIR: dataDir,
      HARNESS_SECRETS_MANAGED: '1',
      HARNESS_SECRETS: JSON.stringify(readCredentials()),
      HARNESS_LOG_FILE: join(logDir, 'gateway.log'),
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
    throw new Error(`Gateway 启动失败或超时。日志：${join(logDir, 'gateway.log')}`);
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
    apiBaseUrl = process.env.HARNESS_API_BASE_URL ?? 'http://127.0.0.1:4000/api';
  } else {
    // 运行模式：自动托管 gateway，并加载打包好的前端
    const port = await startGateway();
    apiBaseUrl = `http://127.0.0.1:${port}/api`;
    const webIndex = app.isPackaged
      ? join(process.resourcesPath, 'web', 'dist', 'index.html')
      : join(__dirname, '../../web/dist/index.html');
    if (!existsSync(webIndex)) {
      throw new Error(`找不到前端构建产物：${webIndex}\n先执行 pnpm build`);
    }
    loadTarget = { kind: 'file', value: webIndex };
  }

  const isMac = process.platform === 'darwin';
  const isWindows = process.platform === 'win32';

  mainWindow = new BrowserWindow({
    width: 1480,
    height: 960,
    minWidth: 1120,
    minHeight: 720,
    backgroundColor: '#111214',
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

app.whenReady().then(async () => {
  registerSecretIpc();
  try {
    await createWindow();
  } catch (error) {
    dialog.showErrorBox('Glass Harness 启动失败', error instanceof Error ? error.message : String(error));
    app.quit();
    return;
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
