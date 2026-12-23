import { createHashRouter, Navigate } from 'react-router-dom';
import { AppLayout } from '../layout';
import { ChatPage } from '../pages/chat';
import { LibraryPage } from '../pages/library';
import { SettingsPage } from '../pages/settings';
import { EvalsPage } from '../pages/evals';
import { useAppData } from '../state/app';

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
      { path: 'chat', element: <ChatPage /> },
      { path: 'chat/:id', element: <ChatPage /> },
      { path: 'library', element: <LibraryPage /> },
      { path: 'evals', element: <EvalsPage /> },
      { path: 'settings', element: <SettingsPage /> },
      // 旧地址兼容：都重定向到新的二级页面
      { path: 'overview', element: <Navigate to="/chat" replace /> },
      { path: 'models', element: <Navigate to="/settings?tab=models" replace /> },
      { path: 'agents', element: <Navigate to="/settings?tab=agents" replace /> },
      { path: 'tools', element: <Navigate to="/settings?tab=tools" replace /> },
      { path: 'knowledge', element: <Navigate to="/library?tab=knowledge" replace /> },
      { path: 'memory', element: <Navigate to="/library?tab=memory" replace /> },
      { path: '*', element: <Navigate to="/chat" replace /> },
    ],
  },
]);
