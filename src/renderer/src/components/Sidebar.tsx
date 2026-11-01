import { useEffect, useMemo, useState } from 'react';
import { Activity, BarChart3, Boxes, Brain, Cpu, GitCompareArrows, LayoutDashboard, ListChecks, MessageSquarePlus, PanelLeftClose, PanelLeftOpen, Search, Settings, Sparkles, Square } from 'lucide-react';
import { useApp, type Route } from '../state/store';
import { cx, IconButton, Kbd, StatusDot } from './ui';
import { timeAgo } from '../lib/format';

const NAV: Array<{ route: Route; label: string; icon: typeof Brain }> = [
  { route: { name: 'dashboard' }, label: 'Dashboard', icon: LayoutDashboard },
  { route: { name: 'chips' }, label: 'Memory chips', icon: Cpu },
  { route: { name: 'projects' }, label: 'Projects', icon: Boxes },
  { route: { name: 'tasks' }, label: 'Tasks', icon: ListChecks },
  { route: { name: 'memory' }, label: 'Memory', icon: Brain },
  { route: { name: 'skills' }, label: 'Skills', icon: Sparkles },
  { route: { name: 'parity' }, label: 'SDK Parity', icon: GitCompareArrows },
  { route: { name: 'usage' }, label: 'Token usage', icon: BarChart3 },
  { route: { name: 'activity' }, label: 'Activity', icon: Activity },
  { route: { name: 'settings' }, label: 'Settings', icon: Settings },
];

export function Sidebar() {
  const { route, navigate, conversations, newConversation, live, provider, settings, updateSettings, stop, loadMessages, approvals, refreshConversations, info } = useApp();
  const chipName = info?.chip.name ?? 'FRIDAY';
  const [search, setSearch] = useState('');
  const collapsed = settings?.appearance.sidebarCollapsed ?? false;
  const runningCount = Object.keys(live).length;

  useEffect(() => {
    const t = setTimeout(() => void refreshConversations(search), 200);
    return () => clearTimeout(t);
  }, [search, refreshConversations]);

  const status = useMemo(() => {
    if (!provider) return { tone: 'neutral' as const, label: 'Starting…' };
    if (runningCount) return { tone: 'accent' as const, label: `Working on ${runningCount} task${runningCount > 1 ? 's' : ''}`, pulse: true };
    if (!provider.configured) return { tone: 'warning' as const, label: provider.provider === 'claude-code' ? 'Claude Code not set up' : 'API key not configured' };
    if (provider.lastCheck && !provider.lastCheck.ok) return { tone: 'danger' as const, label: 'Connection check failed' };
    if (provider.lastCheck?.ok) return { tone: 'success' as const, label: provider.provider === 'claude-code' ? 'Online · Claude subscription' : 'Online · connection verified' };
    return { tone: 'neutral' as const, label: 'Ready · connection not tested' };
  }, [provider, runningCount]);

  const openConversation = (id: string) => {
    navigate({ name: 'chat', conversationId: id });
    void loadMessages(id);
  };

  return (
    <aside className={cx('flex h-full shrink-0 flex-col border-r border-line bg-surface transition-[width] duration-200', collapsed ? 'w-[68px]' : 'w-[272px]')}>
      <div className="drag flex h-14 items-center justify-end px-3 pt-1">
        <IconButton label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} className="no-drag" onClick={() => void updateSettings({ appearance: { sidebarCollapsed: !collapsed } })}>
          {collapsed ? <PanelLeftOpen className="size-4" /> : <PanelLeftClose className="size-4" />}
        </IconButton>
      </div>

      <div className={cx('px-4 pb-4', collapsed && 'px-3')}>
        <div className="flex items-center gap-3">
          <button type="button" onClick={() => navigate({ name: 'chips' })} title={`Memory chip: ${chipName} — click to switch`} className="no-drag relative grid size-9 shrink-0 place-items-center rounded-xl border border-accent/40 bg-surface-2 accent-glow">
            <span className="text-[0.95em] font-bold tracking-tight text-accent">{chipName.charAt(0).toUpperCase()}</span>
          </button>
          {!collapsed && (
            <div className="min-w-0">
              <div className="truncate font-semibold tracking-[0.18em] text-fg" data-testid="chip-name">{chipName.toUpperCase()}</div>
              <div className="flex items-center gap-1.5 text-[0.78em] text-muted" data-testid="friday-status">
                <StatusDot tone={status.tone} pulse={status.pulse} />
                <span className="truncate">{status.label}</span>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className={cx('flex gap-2 px-3 pb-3', collapsed && 'flex-col items-center')}>
        <button
          type="button"
          onClick={() => void newConversation()}
          className={cx('flex h-9 items-center gap-2 rounded-lg bg-accent px-3 text-[0.92em] font-medium text-accent-contrast hover:bg-accent-strong', collapsed ? 'w-9 justify-center px-0' : 'flex-1')}
          aria-label="New conversation"
          title="New conversation (⌘N)"
        >
          <MessageSquarePlus className="size-4" />
          {!collapsed && 'New conversation'}
        </button>
        {runningCount > 0 && (
          <button type="button" onClick={() => void stop()} className="flex h-9 items-center justify-center gap-1.5 rounded-lg border border-danger/40 bg-danger/12 px-2.5 text-[0.86em] text-danger hover:bg-danger/20" aria-label="Stop all tasks" title="Stop all running work (⌘.)">
            <Square className="size-3.5 fill-current" />
            {!collapsed && 'Stop'}
          </button>
        )}
      </div>

      <nav className="px-2" aria-label="Main">
        {NAV.map((n) => {
          const active = route.name === n.route.name;
          const Icon = n.icon;
          const badge = n.route.name === 'tasks' && approvals.length ? approvals.length : null;
          return (
            <button
              type="button"
              key={n.label}
              onClick={() => navigate(n.route)}
              className={cx('group flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-[0.9em] transition-colors', active ? 'bg-surface-3 text-fg' : 'text-muted hover:bg-surface-2 hover:text-fg', collapsed && 'justify-center px-0')}
              title={n.label}
              aria-current={active ? 'page' : undefined}
            >
              <Icon className={cx('size-4 shrink-0', active && 'text-accent')} />
              {!collapsed && <span className="flex-1 text-left">{n.label}</span>}
              {!collapsed && badge && <span className="rounded-md bg-warning/20 px-1.5 text-[0.75em] font-semibold text-warning">{badge}</span>}
            </button>
          );
        })}
      </nav>

      {!collapsed && (
        <div className="mt-4 flex min-h-0 flex-1 flex-col">
          <div className="flex items-center justify-between px-4 pb-2">
            <span className="text-[0.72em] font-semibold uppercase tracking-wider text-faint">Conversations</span>
            <span className="text-[0.72em] text-faint">
              <Kbd>⌘N</Kbd>
            </span>
          </div>
          <div className="px-3 pb-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-faint" />
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search titles" aria-label="Search conversations" className="h-8 w-full rounded-lg border border-line bg-surface-2 pl-8 pr-2 text-[0.86em] text-fg placeholder:text-faint focus:border-accent focus:outline-none" />
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
            {conversations.length === 0 && <p className="px-3 py-4 text-[0.85em] text-faint">{search ? 'No matching conversations.' : 'No conversations yet.'}</p>}
            {conversations.map((c) => {
              const active = route.name === 'chat' && route.conversationId === c.id;
              return (
                <button type="button" key={c.id} onClick={() => openConversation(c.id)} className={cx('flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors', active ? 'bg-surface-3' : 'hover:bg-surface-2')}>
                  {live[c.id] && <StatusDot tone="accent" pulse />}
                  <span className={cx('min-w-0 flex-1 truncate text-[0.88em]', active ? 'text-fg' : 'text-muted')}>{c.title}</span>
                  <span className="shrink-0 text-[0.72em] text-faint">{timeAgo(c.updatedAt)}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </aside>
  );
}
