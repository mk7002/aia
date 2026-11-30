import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Flame,
  Sunrise,
  MoreHorizontal,
  Pencil,
  Trash2,
  Wand2,
  Workflow,
  Activity,
  BarChart3,
  Boxes,
  Brain,
  CalendarClock,
  ChevronsUpDown,
  Cpu,
  LayoutDashboard,
  ListChecks,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  Settings,
  Sparkles,
  Square,
  Wrench,
  Network,
  Briefcase,
} from 'lucide-react';
import type { Conversation } from '@shared/types';
import { ClaudePulse } from './ClaudeActivity';
import { useApp, useOrbState, type Route } from '../state/store';
import { Orb } from './hud/Orb';
import { cx, IconButton, Kbd, StatusDot } from './ui';
import { call, errorInfo } from '../lib/api';
import { renameConversation, suggestConversationTitle, TitleEditor } from './chat/TitleEditor';
import { timeAgo } from '../lib/format';

type NavItem = { route: Route; label: string; icon: typeof Brain };
const SECTIONS: Array<{ title: string; items: NavItem[] }> = [
  {
    title: 'Overview',
    items: [
      { route: { name: 'dashboard' }, label: 'Dashboard', icon: LayoutDashboard },
      { route: { name: 'daily' }, label: 'Daily', icon: Sunrise },
      { route: { name: 'workday' }, label: 'Workday', icon: Briefcase },
      { route: { name: 'usage' }, label: 'Usage', icon: BarChart3 },
    ],
  },
  {
    title: 'Workspace',
    items: [
      { route: { name: 'engineering' }, label: 'Engineering', icon: Wrench },
      { route: { name: 'challenges' }, label: 'Challenges', icon: Flame },
      { route: { name: 'shortcuts' }, label: 'Shortcuts', icon: Workflow },
      { route: { name: 'projects' }, label: 'Projects', icon: Boxes },
      { route: { name: 'tasks' }, label: 'Tasks', icon: ListChecks },
      { route: { name: 'routines' }, label: 'Routines', icon: CalendarClock },
    ],
  },
  {
    title: 'Intelligence',
    items: [
      { route: { name: 'memory' }, label: 'Memory', icon: Brain },
      { route: { name: 'knowledge' }, label: 'Knowledge', icon: Network },
      { route: { name: 'chips' }, label: 'Memory chips', icon: Cpu },
      { route: { name: 'skills' }, label: 'Skills', icon: Sparkles },
    ],
  },
  {
    title: 'System',
    items: [
      { route: { name: 'activity' }, label: 'Activity', icon: Activity },
      { route: { name: 'settings' }, label: 'Settings', icon: Settings },
    ],
  },
];

/** Today / Yesterday / Previous 7 days / Older, by last update. */
export function groupByRecency(
  list: Conversation[],
  now = new Date(),
): Array<{ label: string; items: Conversation[] }> {
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const groups: Record<string, Conversation[]> = {
    Today: [],
    Yesterday: [],
    'Previous 7 days': [],
    Older: [],
  };
  for (const c of list) {
    const t = Date.parse(c.updatedAt);
    const key =
      t >= startOfToday
        ? 'Today'
        : t >= startOfToday - 86_400_000
          ? 'Yesterday'
          : t >= startOfToday - 7 * 86_400_000
            ? 'Previous 7 days'
            : 'Older';
    groups[key]!.push(c);
  }
  return Object.entries(groups)
    .filter(([, items]) => items.length)
    .map(([label, items]) => ({ label, items }));
}

export function Sidebar() {
  const {
    route,
    navigate,
    conversations,
    newConversation,
    live,
    provider,
    settings,
    updateSettings,
    stop,
    loadMessages,
    approvals,
    refreshConversations,
    info,
    setPaletteOpen,
  } = useApp();
  const chipName = info?.chip.name ?? 'FRIDAY';
  const commandStyle = settings?.appearance.style !== 'classic' && settings?.appearance.theme !== 'light';
  const orb = useOrbState();
  const [search, setSearch] = useState('');
  const collapsed = settings?.appearance.sidebarCollapsed ?? false;
  const runningCount = Object.keys(live).length;

  useEffect(() => {
    const t = setTimeout(() => void refreshConversations(search), 200);
    return () => clearTimeout(t);
  }, [search, refreshConversations]);

  const status = useMemo(() => {
    if (!provider) return { tone: 'neutral' as const, label: 'Starting…' };
    if (runningCount)
      return {
        tone: 'accent' as const,
        label: `Working on ${runningCount} task${runningCount > 1 ? 's' : ''}`,
        pulse: true,
      };
    if (!provider.configured)
      return {
        tone: 'warning' as const,
        label: provider.provider === 'claude-code' ? 'Claude Code not set up' : 'API key not configured',
      };
    if (provider.lastCheck && !provider.lastCheck.ok)
      return { tone: 'danger' as const, label: 'Connection check failed' };
    if (provider.lastCheck?.ok)
      return {
        tone: 'success' as const,
        label:
          provider.provider === 'claude-code'
            ? 'Online · Claude subscription'
            : 'Online · connection verified',
      };
    return { tone: 'neutral' as const, label: 'Ready · connection not tested' };
  }, [provider, runningCount]);

  const groups = useMemo(() => groupByRecency(conversations), [conversations]);
  const openConversation = (id: string) => {
    navigate({ name: 'chat', conversationId: id });
    void loadMessages(id);
  };

  return (
    <aside
      className={cx(
        'relative z-20 h-full shrink-0 py-2 pl-2 transition-[width] duration-300 ease-[var(--ease-out)]',
        collapsed ? 'w-[76px]' : 'w-[284px]',
      )}
    >
      <div className="panel flex h-full flex-col overflow-hidden rounded-2xl">
        {/* Title bar area (traffic lights sit at the top-left of the window). */}
        <div
          className={cx(
            'drag flex h-11 shrink-0 items-center px-2',
            collapsed ? 'justify-center pt-6' : 'justify-end',
          )}
        >
          <IconButton
            label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className="no-drag size-7"
            onClick={() => void updateSettings({ appearance: { sidebarCollapsed: !collapsed } })}
          >
            {collapsed ? <PanelLeftOpen className="size-4" /> : <PanelLeftClose className="size-4" />}
          </IconButton>
        </div>

        {/* Chip switcher */}
        <div className={cx('shrink-0 px-2.5', collapsed && 'flex justify-center')}>
          <button
            type="button"
            onClick={() => navigate({ name: 'chips' })}
            title={`Memory chip: ${chipName} — click to switch`}
            className={cx(
              'no-drag group flex items-center gap-3 rounded-xl text-left transition-colors hover:bg-surface-3/70',
              collapsed ? 'p-1' : 'w-full p-2',
            )}
          >
            <span className="relative shrink-0">
              <Orb state={orb} size={collapsed ? 36 : 38} />
            </span>
            {!collapsed && (
              <span className="min-w-0 flex-1">
                <span
                  className="block truncate text-[0.95em] font-semibold tracking-[0.16em] text-fg"
                  data-testid="chip-name"
                >
                  {chipName.toUpperCase()}
                </span>
                {commandStyle && (
                  <span className="block text-[0.6em] font-semibold tracking-[0.34em] text-accent/80">
                    COMMAND CENTER
                  </span>
                )}
                <span
                  className="flex items-center gap-1.5 text-[0.76em] text-muted"
                  data-testid="friday-status"
                >
                  <StatusDot tone={status.tone} pulse={status.pulse} />
                  <span className="truncate">{status.label}</span>
                </span>
              </span>
            )}
            {!collapsed && (
              <ChevronsUpDown className="size-4 shrink-0 text-faint transition-colors group-hover:text-muted" />
            )}
          </button>
        </div>

        {/* Primary actions */}
        <div className={cx('flex shrink-0 gap-1.5 px-2.5 pt-3', collapsed && 'flex-col items-center')}>
          <button
            type="button"
            onClick={() => void newConversation()}
            className={cx(
              'btn-soft flex h-9 items-center gap-2 rounded-xl text-[0.9em] font-medium text-fg transition-colors',
              collapsed ? 'w-10 justify-center' : 'flex-1 px-3',
            )}
            aria-label="New conversation"
            title="New conversation (⌘N)"
          >
            <Plus className="size-4 text-accent" />
            {!collapsed && (
              <>
                <span className="flex-1 text-left">New chat</span>
                <Kbd>⌘N</Kbd>
              </>
            )}
          </button>
          {runningCount > 0 && (
            <button
              type="button"
              onClick={() => void stop()}
              className={cx(
                'flex h-9 items-center justify-center gap-1.5 rounded-xl border border-danger/40 bg-danger/12 text-[0.86em] text-danger hover:bg-danger/20',
                collapsed ? 'w-10' : 'px-3',
              )}
              aria-label="Stop all tasks"
              title="Stop all running work (⌘.)"
            >
              <Square className="size-3.5 fill-current" />
              {!collapsed && 'Stop'}
            </button>
          )}
        </div>
        <div className={cx('shrink-0 px-2.5 pt-1.5', collapsed && 'flex justify-center')}>
          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            aria-label="Open command palette"
            title="Search or run a command (⌘K)"
            className={cx(
              'flex h-9 items-center gap-2 rounded-xl border border-line bg-bg/40 text-[0.86em] text-faint transition-colors hover:border-line-strong hover:text-muted',
              collapsed ? 'w-10 justify-center' : 'w-full px-3',
            )}
          >
            <Search className="size-3.5" />
            {!collapsed && (
              <>
                <span className="flex-1 text-left">Search or command…</span>
                <Kbd>⌘K</Kbd>
              </>
            )}
          </button>
        </div>

        <div className={cx('flex min-h-0 flex-1 flex-col', !collapsed && 'overflow-y-auto')}>
          <nav
            className={cx('shrink-0 px-2.5 pt-3', collapsed && 'flex flex-col items-center')}
            aria-label="Main"
          >
            {SECTIONS.map((sec, si) => (
              <div
                key={sec.title}
                className={cx(si > 0 && (collapsed ? 'mt-2 border-t border-line pt-2' : 'mt-3'))}
              >
                {!collapsed && (
                  <div className="px-2.5 pb-1 text-[0.68em] font-semibold uppercase tracking-[0.12em] text-faint">
                    {sec.title}
                  </div>
                )}
                {sec.items.map((n) => {
                  const active = route.name === n.route.name;
                  const Icon = n.icon;
                  const badge = n.route.name === 'tasks' && approvals.length ? approvals.length : null;
                  return (
                    <button
                      type="button"
                      key={n.label}
                      onClick={() => navigate(n.route)}
                      className={cx(
                        'nav-item group relative flex h-[30px] items-center gap-2.5 rounded-lg text-[0.88em] transition-colors',
                        collapsed ? 'w-10 justify-center' : 'w-full px-2.5',
                        active
                          ? 'bg-surface-3 text-fg shadow-[inset_0_1px_0_var(--highlight)]'
                          : 'text-muted hover:bg-surface-3/60 hover:text-fg',
                      )}
                      title={n.label}
                      aria-current={active ? 'page' : undefined}
                    >
                      {active && !collapsed && <span className="nav-indicator" aria-hidden="true" />}
                      <Icon
                        className={cx(
                          'size-[17px] shrink-0 transition-colors',
                          active ? 'text-accent' : 'text-faint group-hover:text-muted',
                        )}
                      />
                      {!collapsed && <span className="flex-1 truncate text-left">{n.label}</span>}
                      {badge &&
                        (collapsed ? (
                          <span className="absolute right-1 top-1 size-2 rounded-full bg-warning" />
                        ) : (
                          <span className="rounded-full bg-warning/20 px-1.5 text-[0.75em] font-semibold text-warning">
                            {badge}
                          </span>
                        ))}
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>

          {!collapsed && (
            <div className="mt-4 flex min-h-0 flex-1 flex-col">
              <div className="flex shrink-0 items-center gap-2 px-5 pb-1.5">
                <span className="flex-1 text-[0.68em] font-semibold uppercase tracking-[0.12em] text-faint">
                  Conversations
                </span>
              </div>
              <div className="shrink-0 px-2.5 pb-1.5">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-faint" />
                  <input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Filter conversations"
                    aria-label="Search conversations"
                    className="h-8 w-full rounded-lg border border-transparent bg-surface-3/50 pl-8 pr-2 text-[0.84em] text-fg placeholder:text-faint focus:border-line-strong focus:outline-none"
                  />
                </div>
              </div>
              <div className="px-2.5 pb-3">
                {conversations.length === 0 && (
                  <p className="px-2.5 py-4 text-[0.85em] text-faint">
                    {search ? 'No matching conversations.' : 'No conversations yet.'}
                  </p>
                )}
                {groups.map((g) => (
                  <div key={g.label} className="mt-2 first:mt-0">
                    <div className="px-2.5 pb-1 pt-1 text-[0.72em] font-medium text-faint">{g.label}</div>
                    {g.items.map((c) => (
                      <ConversationRow
                        key={c.id}
                        c={c}
                        active={route.name === 'chat' && route.conversationId === c.id}
                        live={!!live[c.id]}
                        onOpen={() => openConversation(c.id)}
                      />
                    ))}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="shrink-0 border-t border-line p-2.5">
          <ClaudePulse collapsed={collapsed} />
        </div>
      </div>
    </aside>
  );
}

function ConversationRow({
  c,
  active,
  live,
  onOpen,
}: {
  c: Conversation;
  active: boolean;
  live: boolean;
  onOpen: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [menu, setMenuState] = useState<{ x: number; y: number; up: boolean } | null>(null);
  const [naming, setNaming] = useState(false);
  const setMenu = (open: boolean, at?: { x: number; y: number }) => {
    if (!open || !at) return setMenuState(null);
    const up = at.y > window.innerHeight - 150;
    setMenuState({ x: Math.min(at.x, window.innerWidth - 200), y: at.y, up });
  };
  useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return;
      if (e instanceof MouseEvent && (e.target as HTMLElement).closest('[data-conversation-menu]')) return;
      setMenuState(null);
    };
    document.addEventListener('keydown', close);
    document.addEventListener('mousedown', close);
    window.addEventListener('blur', close);
    return () => {
      document.removeEventListener('keydown', close);
      document.removeEventListener('mousedown', close);
      window.removeEventListener('blur', close);
    };
  }, [menu]);

  if (editing) {
    return (
      <div className="flex h-8 items-center px-1">
        <TitleEditor conversation={c} compact onDone={() => setEditing(false)} className="w-full" />
      </div>
    );
  }

  const autoName = async () => {
    setMenu(false);
    setNaming(true);
    const t = await suggestConversationTitle(c.id);
    if (t) {
      const updated = await renameConversation(c.id, t);
      if (updated) useApp.getState().toast(`Renamed to “${updated.title}”`, 'success');
    }
    setNaming(false);
  };

  const remove = async () => {
    setMenu(false);
    if (!window.confirm(`Delete “${c.title}” and its messages? This can’t be undone.`)) return;
    try {
      await call('chat:deleteConversation', { id: c.id });
      const st = useApp.getState();
      await st.refreshConversations();
      if (active) st.navigate({ name: 'chat', conversationId: null });
    } catch (e) {
      useApp.getState().toast(errorInfo(e).message, 'error');
    }
  };

  return (
    <div
      className={cx(
        'group relative flex h-8 w-full items-center rounded-lg transition-colors',
        active ? 'bg-surface-3 shadow-[inset_0_1px_0_var(--highlight)]' : 'hover:bg-surface-3/60',
      )}
      onContextMenu={(e) => (e.preventDefault(), setMenu(true, { x: e.clientX, y: e.clientY }))}
    >
      <button
        type="button"
        onClick={onOpen}
        onDoubleClick={() => setEditing(true)}
        onKeyDown={(e) => e.key === 'F2' && (e.preventDefault(), setEditing(true))}
        title="Double-click to rename"
        className="flex h-full min-w-0 flex-1 items-center gap-2 pl-2.5 pr-1 text-left"
      >
        {(live || naming) && <StatusDot tone="accent" pulse />}
        <span
          className={cx(
            'min-w-0 flex-1 truncate text-[0.86em]',
            active ? 'text-fg' : 'text-muted group-hover:text-fg',
          )}
        >
          {c.title}
        </span>
        <span className="shrink-0 text-[0.7em] text-faint opacity-0 transition-opacity group-hover:opacity-100">
          {timeAgo(c.updatedAt)}
        </span>
      </button>
      <button
        type="button"
        aria-label={`Conversation actions: ${c.title}`}
        aria-haspopup="menu"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setMenu(!menu, { x: r.right - 192, y: r.bottom + 4 });
        }}
        className={cx(
          'mr-1 grid size-6 shrink-0 place-items-center rounded-md text-faint hover:bg-surface-2 hover:text-fg',
          menu ? 'opacity-100' : 'opacity-0 focus:opacity-100 group-hover:opacity-100',
        )}
      >
        <MoreHorizontal className="size-4" />
      </button>
      {menu &&
        createPortal(
          <div
            role="menu"
            data-conversation-menu
            aria-label={`${c.title} actions`}
            style={{
              left: menu.x,
              ...(menu.up ? { bottom: window.innerHeight - menu.y + 28 } : { top: menu.y }),
            }}
            className="fixed z-[100] w-48 rounded-xl border border-line-strong bg-elevated p-1 shadow-panel"
          >
            <RowMenuItem
              icon={<Pencil className="size-3.5" />}
              onClick={() => (setMenu(false), setEditing(true))}
            >
              Rename
            </RowMenuItem>
            <RowMenuItem icon={<Wand2 className="size-3.5" />} onClick={() => void autoName()}>
              Name it for me
            </RowMenuItem>
            <div className="my-1 h-px bg-line" />
            <RowMenuItem icon={<Trash2 className="size-3.5" />} danger onClick={() => void remove()}>
              Delete…
            </RowMenuItem>
          </div>,
          document.body,
        )}
    </div>
  );
}

function RowMenuItem({
  icon,
  children,
  onClick,
  danger,
}: {
  icon: React.ReactNode;
  children: React.ReactNode;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className={cx(
        'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[0.84em] hover:bg-surface-3',
        danger ? 'text-danger' : 'text-fg',
      )}
    >
      {icon}
      {children}
    </button>
  );
}
