const { contextBridge, ipcRenderer } = require('electron');

// 主进程通过 additionalArguments 注入 gateway 的 API 地址（打包运行时端口是动态的）
const apiArg = process.argv.find((arg) => arg.startsWith('--harness-api='));

contextBridge.exposeInMainWorld('desktopRuntime', {
  platform: process.platform,
  version: process.versions.electron,
  apiBaseUrl: apiArg ? apiArg.slice('--harness-api='.length) : undefined,
  // 模型 API Key 交给主进程用 safeStorage（OS Keychain）加密保存
  saveSecret: (modelId, apiKey) => ipcRenderer.invoke('harness:secret:set', modelId, apiKey),
  deleteSecret: (modelId) => ipcRenderer.invoke('harness:secret:delete', modelId),
  listSecrets: () => ipcRenderer.invoke('harness:secrets:list'),
  openPath: (targetPath) => ipcRenderer.invoke('harness:open-path', targetPath),
});
