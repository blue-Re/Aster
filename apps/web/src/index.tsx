import React from 'react';
import ReactDOM from 'react-dom/client';
import { RouterProvider } from 'react-router-dom';
import { router } from './router';
import { I18nProvider } from './lib/i18n';
import { initTheme } from './lib/theme';
import { AppDataProvider } from './state/app';
import './styles.css';

// 主题（深色 / 浅色 / 跟随系统）在首次渲染前应用，避免闪烁
initTheme();

// 桌面端（Electron）在 <html> 上标记平台：用于渲染顶部窗口拖拽区并给系统标题栏控件留出安全区。
// 浏览器访问时没有 desktopRuntime，这些类不会添加，web 布局保持原样。
const desktopRuntime = window.desktopRuntime;
if (desktopRuntime) {
  const root = document.documentElement;
  root.classList.add('is-desktop');
  if (desktopRuntime.platform) root.classList.add(`platform-${desktopRuntime.platform}`);
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <I18nProvider>
      <AppDataProvider>
        <RouterProvider router={router} />
      </AppDataProvider>
    </I18nProvider>
  </React.StrictMode>,
);
