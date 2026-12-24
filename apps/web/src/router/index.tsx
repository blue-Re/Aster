import { lazy, Suspense, type ReactNode } from 'react';
import { createHashRouter, Navigate, useSearchParams } from 'react-router-dom';
import { AppLayout } from '../layout';
import { useI18n } from '../lib/i18n';
import { useAppData } from '../state/app';

const ChatPage = lazy(() => import('../pages/chat').then((module) => ({ default: module.ChatPage })));
const KnowledgePage = lazy(() => import('../pages/library').then((module) => ({ default: module.KnowledgePage })));
const MemoryPage = lazy(() => import('../pages/library').then((module) => ({ default: module.MemoryPage })));
const SettingsPage = lazy(() => import('../pages/settings').then((module) => ({ default: module.SettingsPage })));

function PageLoading() {
  const { t } = useI18n();
  return <div className="page-loading">{t('router.loadingPage')}</div>;
}

function lazyPage(node: ReactNode) {
  return <Suspense fallback={<PageLoading />}>{node}</Suspense>;
}

/** 兼容旧「知识与记忆」地址，把 tab 参数带到独立页面。 */
function LibraryRedirect() {
  const [params] = useSearchParams();
  return <Navigate to={params.get('tab') === 'memory' ? '/memory' : '/knowledge'} replace />;
}

/** 首页：有历史会话就打开最近的一条，否则进入新对话。 */
function Landing() {
  const { conversations, ready } = useAppData();
  if (!ready) return null;
  const last = [...conversations]
    .filter((item) => !item.archived)
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())[0];
  return <Navigate to={last ? `/chat/${last.id}` : '/chat'} replace />;
}

// Hash 路由：打包后的桌面端以 file:// 加载页面，history 路由在 file:// 下不可靠
export const router = createHashRouter([
  {
    path: '/',
    element: <AppLayout />,
    children: [
      { index: true, element: <Landing /> },
      { path: 'chat', element: lazyPage(<ChatPage />) },
      { path: 'chat/:id', element: lazyPage(<ChatPage />) },
      { path: 'knowledge', element: lazyPage(<KnowledgePage />) },
      { path: 'memory', element: lazyPage(<MemoryPage />) },
      { path: 'library', element: <LibraryRedirect /> },
      { path: 'settings', element: lazyPage(<SettingsPage />) },
      // 评测只作为内部 CLI / API 能力，不提供面向用户的路由。
      { path: 'evals', element: <Navigate to="/chat" replace /> },
      // 旧地址兼容：都重定向到新的二级页面
      { path: 'overview', element: <Navigate to="/chat" replace /> },
      { path: 'models', element: <Navigate to="/settings?tab=models" replace /> },
      { path: 'agents', element: <Navigate to="/settings?tab=agents" replace /> },
      { path: 'tools', element: <Navigate to="/settings?tab=tools" replace /> },
      { path: '*', element: <Navigate to="/chat" replace /> },
    ],
  },
]);
