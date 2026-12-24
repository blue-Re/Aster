const { contextBridge, ipcRenderer } = require('electron');

// 主进程通过 additionalArguments 注入 gateway 的 API 地址（打包运行时端口是动态的）
const apiArg = process.argv.find((arg) => arg.startsWith('--harness-api='));

contextBridge.exposeInMainWorld('desktopRuntime', {
  platform: process.platform,
  version: process.versions.electron,
  apiBaseUrl: apiArg ? apiArg.slice('--harness-api='.length) : undefined,
  setLanguage: (lang) => ipcRenderer.invoke('harness:language:set', lang),
  // 模型 API Key 交给主进程用 safeStorage（OS Keychain）加密保存
  saveSecret: (modelId, apiKey) => ipcRenderer.invoke('harness:secret:set', modelId, apiKey),
  deleteSecret: (modelId) => ipcRenderer.invoke('harness:secret:delete', modelId),
  listSecrets: () => ipcRenderer.invoke('harness:secrets:list'),
  openPath: (targetPath) => ipcRenderer.invoke('harness:open-path', targetPath),
  openExternal: (url) => ipcRenderer.invoke('harness:open-external', url),
  // 读取系统剪贴板里的文件路径或图片字节（Finder / Explorer 复制文件时粘贴用）
  readClipboardAttachments: () => ipcRenderer.invoke('harness:clipboard:attachments'),
  // 自动更新（electron-updater；仅打包安装版可用）
  updater: {
    getState: () => ipcRenderer.invoke('harness:update:state'),
    check: () => ipcRenderer.invoke('harness:update:check'),
    download: () => ipcRenderer.invoke('harness:update:download'),
    install: () => ipcRenderer.invoke('harness:update:install'),
    onStatus: (listener) => {
      const handler = (_event, state) => listener(state);
      ipcRenderer.on('harness:update:status', handler);
      return () => ipcRenderer.removeListener('harness:update:status', handler);
    },
  },
  // 本地诊断（opt-in，只写本机文件，不上传）
  diagnostics: {
    get: () => ipcRenderer.invoke('harness:diagnostics:get'),
    getTelemetry: () => ipcRenderer.invoke('harness:telemetry:get'),
    setTelemetry: (optIn) => ipcRenderer.invoke('harness:telemetry:set', optIn),
    report: (event, data) => ipcRenderer.invoke('harness:diagnostics:report', event, data),
  },
});
