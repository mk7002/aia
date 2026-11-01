import { useEffect, useState } from 'react';
import { CheckCircle2, Info, XCircle } from 'lucide-react';
import { useApp } from './state/store';
import { errorInfo } from './lib/api';
import { Sidebar } from './components/Sidebar';
import { ErrorBanner, Spinner, cx } from './components/ui';
import { ChatScreen } from './screens/ChatScreen';
import { DashboardScreen } from './screens/DashboardScreen';
import { ProjectsScreen } from './screens/ProjectsScreen';
import { TasksScreen } from './screens/TasksScreen';
import { MemoryScreen } from './screens/MemoryScreen';
import { SkillsScreen } from './screens/SkillsScreen';
import { ActivityScreen } from './screens/ActivityScreen';
import { ParityScreen } from './screens/ParityScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { ChipsScreen } from './screens/ChipsScreen';
import { UsageScreen } from './screens/UsageScreen';
import type { FridayErrorInfo } from '@shared/types';

function Toasts() {
  const { toasts, dismissToast } = useApp();
  return (
    <div className="pointer-events-none fixed bottom-5 right-5 z-50 flex w-96 flex-col gap-2" aria-live="polite">
      {toasts.map((t) => (
        <button type="button" key={t.id} onClick={() => dismissToast(t.id)} className={cx('pointer-events-auto flex items-start gap-2.5 rounded-xl border bg-elevated px-3.5 py-3 text-left text-[0.88em] shadow-panel fade-in', t.tone === 'error' ? 'border-danger/40' : t.tone === 'success' ? 'border-success/40' : 'border-line-strong')}>
          {t.tone === 'error' ? <XCircle className="mt-0.5 size-4 shrink-0 text-danger" /> : t.tone === 'success' ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" /> : <Info className="mt-0.5 size-4 shrink-0 text-accent" />}
          <span className="min-w-0 break-words text-fg">{t.message}</span>
        </button>
      ))}
    </div>
  );
}

export function App() {
  const { route, settings, bootstrap, handleEvent, newConversation, stop, live } = useApp();
  const [error, setError] = useState<FridayErrorInfo | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const off = window.friday.onEvent(handleEvent);
    bootstrap()
      .then(() => setReady(true))
      .catch((e) => setError(errorInfo(e)));
    return off;
  }, [bootstrap, handleEvent]);

  // Appearance settings are applied to the document root.
  useEffect(() => {
    if (!settings) return;
    const root = document.documentElement;
    root.dataset.theme = settings.appearance.theme;
    root.dataset.accent = settings.appearance.accent;
    root.dataset.font = settings.appearance.fontSize;
  }, [settings]);

  // Keyboard shortcuts: ⌘N new conversation, ⌘. stop all work.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.metaKey) return;
      if (e.key === 'n') {
        e.preventDefault();
        void newConversation();
      } else if (e.key === '.') {
        e.preventDefault();
        if (Object.keys(live).length) void stop();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [newConversation, stop, live]);

  if (error) {
    return (
      <div className="grid h-full place-items-center p-10">
        <div className="max-w-xl">
          <ErrorBanner error={error} onRetry={() => window.location.reload()} />
        </div>
      </div>
    );
  }
  if (!ready) {
    return (
      <div className="grid h-full place-items-center">
        <div className="flex items-center gap-3 text-muted">
          <Spinner /> Starting FRIDAY…
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full">
      <Sidebar />
      <main className="min-w-0 flex-1 bg-bg">
        {route.name === 'chat' && <ChatScreen conversationId={route.conversationId} />}
        {route.name === 'dashboard' && <DashboardScreen />}
        {route.name === 'chips' && <ChipsScreen />}
        {route.name === 'usage' && <UsageScreen />}
        {route.name === 'projects' && <ProjectsScreen projectId={route.projectId} />}
        {route.name === 'tasks' && <TasksScreen taskId={route.taskId} />}
        {route.name === 'memory' && <MemoryScreen />}
        {route.name === 'skills' && <SkillsScreen />}
        {route.name === 'activity' && <ActivityScreen />}
        {route.name === 'parity' && <ParityScreen />}
        {route.name === 'settings' && <SettingsScreen section={route.section} />}
      </main>
      <Toasts />
    </div>
  );
}
