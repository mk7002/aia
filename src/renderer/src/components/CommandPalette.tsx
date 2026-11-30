import { commandPrefix } from '@shared/engineering';
import { ai } from '../lib/assistant';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Activity,
  BarChart3,
  Boxes,
  Brain,
  CalendarClock,
  Cpu,
  LayoutDashboard,
  ListChecks,
  MessageSquare,
  MessageSquarePlus,
  Moon,
  Play,
  Search,
  Settings,
  Sparkles,
  Square,
  Volume2,
  VolumeX,
  Workflow,
  Zap,
  Flame,
  Wrench,
  Network,
  Briefcase,
} from 'lucide-react';
import type { ChipInfo, Project } from '@shared/types';
import type { Shortcut } from '@shared/shortcuts';
import { useApp, type Route } from '../state/store';
import { call, errorInfo } from '../lib/api';
import { cx, Kbd } from './ui';

interface Command {
  id: string;
  group: string;
  title: string;
  hint?: string;
  icon: ReactNode;
  keywords?: string;
  run: () => void | Promise<void>;
}

/** Subsequence match score: higher is better, -1 for no match. */
export function fuzzyScore(query: string, text: string): number {
  const q = query.toLowerCase().trim();
  const t = text.toLowerCase();
  if (!q) return 1;
  if (t.includes(q)) return 100 - t.indexOf(q);
  let ti = 0;
  let score = 0;
  for (const ch of q) {
    const found = t.indexOf(ch, ti);
    if (found < 0) return -1;
    score += found === ti ? 3 : 1;
    ti = found + 1;
  }
  return score;
}

const icon = (C: typeof Search) => <C className="size-4" />;

/** ⌘K launcher: navigate anywhere, run actions, load chips, open projects/conversations, or just ask. */
export function CommandPalette() {
  const {
    paletteOpen,
    setPaletteOpen,
    navigate,
    newConversation,
    conversations,
    loadMessages,
    stop,
    live,
    settings,
    updateSettings,
    toast,
    sendMessage,
    info,
  } = useApp();
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const [chips, setChips] = useState<ChipInfo[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [shortcuts, setShortcuts] = useState<Shortcut[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const name = (info?.chip.name ?? 'FRIDAY').toUpperCase();

  useEffect(() => {
    if (!paletteOpen) return;
    setQuery('');
    setIndex(0);
    void call('chips:list')
      .then(setChips)
      .catch(() => setChips([]));
    void call('projects:list')
      .then(setProjects)
      .catch(() => setProjects([]));
    void call('shortcuts:list')
      .then(setShortcuts)
      .catch(() => setShortcuts([]));
    setTimeout(() => inputRef.current?.focus(), 10);
  }, [paletteOpen]);

  const close = () => setPaletteOpen(false);
  const go = (route: Route) => () => navigate(route);

  const commands = useMemo<Command[]>(() => {
    const nav: Array<[string, Route, typeof Search, string?]> = [
      ['Dashboard', { name: 'dashboard' }, LayoutDashboard, 'home briefing status'],
      [
        'Workday',
        { name: 'workday' },
        Briefcase,
        'work slack meet meetings tasks briefing assigned deadlines',
      ],
      [
        'Knowledge',
        { name: 'knowledge' },
        Network,
        'knowledge graph memory history decisions files commits search timeline',
      ],
      [
        'Engineering',
        { name: 'engineering' },
        Wrench,
        `engineering mode ${commandPrefix(ai())}-mode friday-mode agents review tests build rollback`,
      ],
      ['Memory chips', { name: 'chips' }, Cpu, 'jarvis persona load switch'],
      ['Challenges', { name: 'challenges' }, Flame, 'habits streak check in 365 days goals'],
      ['Shortcuts', { name: 'shortcuts' }, Workflow, 'automation run buttons workflow'],
      ['Projects', { name: 'projects' }, Boxes],
      ['Tasks', { name: 'tasks' }, ListChecks, 'approvals jobs'],
      ['Routines & reminders', { name: 'routines' }, CalendarClock, 'schedule remind alarm'],
      ['Memory', { name: 'memory' }, Brain, 'remember backup restore'],
      ['Skills', { name: 'skills' }, Sparkles],
      ['Usage', { name: 'usage' }, BarChart3, 'cost tokens limits claude'],
      ['Activity log', { name: 'activity' }, Activity, 'logs audit'],
      ['Settings', { name: 'settings' }, Settings, 'preferences api key'],
    ];
    const list: Command[] = [
      {
        id: 'new',
        group: 'Actions',
        title: 'New conversation',
        hint: '⌘N',
        icon: icon(MessageSquarePlus),
        run: () => void newConversation(),
      },
      ...(Object.keys(live).length
        ? [
            {
              id: 'stop',
              group: 'Actions',
              title: 'Stop all running work',
              hint: '⌘.',
              icon: icon(Square),
              run: () => void stop(),
            },
          ]
        : []),
      {
        id: 'voice',
        group: 'Actions',
        title: settings?.experience.voice.enabled ? 'Turn voice off' : 'Turn voice on (speak replies)',
        icon: icon(settings?.experience.voice.enabled ? VolumeX : Volume2),
        keywords: 'speak tts talk',
        run: () =>
          void updateSettings({ experience: { voice: { enabled: !settings?.experience.voice.enabled } } }),
      },
      {
        id: 'theme',
        group: 'Actions',
        title: `Switch to ${settings?.appearance.theme === 'dark' ? 'light' : 'dark'} theme`,
        icon: icon(Moon),
        run: () =>
          void updateSettings({
            appearance: { theme: settings?.appearance.theme === 'dark' ? 'light' : 'dark' },
          }),
      },
      {
        id: 'quick',
        group: 'Actions',
        title: 'Open Quick Ask HUD',
        hint: settings?.experience.quickAskShortcut.replace('Alt', '⌥').replace('+', ''),
        icon: icon(Zap),
        run: () => void call('window:quickAsk', { show: true }),
      },
      {
        id: 'backup',
        group: 'Actions',
        title: 'Back up now',
        icon: icon(Brain),
        keywords: 'save archive',
        run: async () => {
          try {
            await call('backup:runAuto');
            toast('Backup written and verified.', 'success');
          } catch (e) {
            toast(errorInfo(e).message, 'error');
          }
        },
      },
      ...nav.map(([title, route, I, keywords]) => ({
        id: `nav-${title}`,
        group: 'Go to',
        title,
        icon: icon(I),
        keywords,
        run: go(route),
      })),
      ...chips
        .filter((c) => !c.active && c.available)
        .map((c) => ({
          id: `chip-${c.path}`,
          group: 'Memory chips',
          title: `Load ${c.name.toUpperCase()}`,
          hint: c.description,
          icon: icon(Cpu),
          run: async () => {
            try {
              await call('chips:load', { path: c.path });
            } catch (e) {
              toast(errorInfo(e).message, 'error');
            }
          },
        })),
      ...shortcuts.map((s) => ({
        id: `shortcut-${s.id}`,
        group: 'Shortcuts',
        title: `Run: ${s.name}`,
        hint: s.description,
        icon: icon(Play),
        keywords: 'shortcut run',
        run: go({ name: 'shortcuts', shortcutId: s.id, run: true }),
      })),
      ...projects.map((p) => ({
        id: `project-${p.id}`,
        group: 'Projects',
        title: p.name,
        hint: p.technologies.slice(0, 3).join(' · '),
        icon: icon(Boxes),
        run: go({ name: 'projects', projectId: p.id }),
      })),
      ...conversations.slice(0, 60).map((c) => ({
        id: `conv-${c.id}`,
        group: 'Conversations',
        title: c.title,
        icon: icon(MessageSquare),
        run: () => {
          navigate({ name: 'chat', conversationId: c.id });
          void loadMessages(c.id);
        },
      })),
    ];
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    chips,
    projects,
    shortcuts,
    conversations,
    live,
    settings,
    newConversation,
    stop,
    updateSettings,
    toast,
    navigate,
    loadMessages,
  ]);

  const results = useMemo(() => {
    const ranked = commands
      .map((c) => ({
        c,
        score: Math.max(fuzzyScore(query, c.title), fuzzyScore(query, c.keywords ?? '') - 5),
      }))
      .filter((x) => x.score >= 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 40);
    const scored = ranked.map((x) => x.c);
    // A question (or text that matches nothing well) puts "Ask" first; otherwise commands win.
    const q = query.trim();
    const askFirst = /\?$/.test(q) || q.split(/\s+/).length >= 3 || (ranked[0]?.score ?? 0) < 50;
    if (query.trim().length > 2) {
      const ask: Command = {
        id: 'ask',
        group: 'Ask',
        title: `Ask ${name}: “${query.trim()}”`,
        icon: icon(MessageSquarePlus),
        run: async () => {
          const conv = await newConversation();
          await sendMessage(conv.id, query.trim()).catch((e) => toast(errorInfo(e).message, 'error'));
        },
      };
      return askFirst ? [ask, ...scored] : [...scored, ask];
    }
    return scored;
  }, [commands, query, name, newConversation, sendMessage, toast]);

  useEffect(() => setIndex(0), [query]);

  if (!paletteOpen) return null;

  const execute = async (c: Command | undefined) => {
    if (!c) return;
    close();
    await c.run();
  };

  let lastGroup = '';
  return (
    <div
      className="overlay fixed inset-0 z-[90] flex items-start justify-center bg-black/45 pt-[12vh] backdrop-blur-[3px]"
      onMouseDown={close}
    >
      <div
        role="dialog"
        aria-label="Command palette"
        className="glass-strong anim-palette hud-border w-[640px] overflow-hidden rounded-2xl border border-line-strong shadow-panel"
        style={{ background: 'var(--glass-strong)' }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 border-b border-line px-4">
          <Search className="size-4 text-accent" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setIndex((i) => Math.min(i + 1, results.length - 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setIndex((i) => Math.max(i - 1, 0));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                void execute(results[index]);
              } else if (e.key === 'Escape') close();
            }}
            placeholder={`Search, jump to anything, or ask ${name}…`}
            aria-label="Command"
            className="h-14 flex-1 bg-transparent text-[1.05em] text-fg placeholder:text-faint focus:outline-none focus-visible:outline-none"
          />
          <Kbd>esc</Kbd>
        </div>
        <ul className="max-h-[52vh] overflow-y-auto p-2" role="listbox">
          {results.length === 0 && (
            <li className="px-3 py-6 text-center text-[0.9em] text-faint">
              No matches. Type a full question to ask {name}.
            </li>
          )}
          {results.map((c, i) => {
            const header = c.group !== lastGroup ? c.group : null;
            lastGroup = c.group;
            return (
              <li key={c.id}>
                {header && <div className="px-3 pb-1 pt-3 hud-label">{header}</div>}
                <button
                  type="button"
                  role="option"
                  aria-selected={i === index}
                  onMouseEnter={() => setIndex(i)}
                  onClick={() => void execute(c)}
                  className={cx(
                    'flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors',
                    i === index ? 'soft-accent text-fg' : 'text-muted',
                  )}
                >
                  <span className={i === index ? 'text-accent' : 'text-faint'}>{c.icon}</span>
                  <span className="min-w-0 flex-1 truncate">{c.title}</span>
                  {c.hint && <span className="truncate text-[0.78em] text-faint">{c.hint}</span>}
                </button>
              </li>
            );
          })}
        </ul>
        <div className="flex items-center gap-4 border-t border-line px-4 py-2 text-[0.74em] text-faint">
          <span>
            <Kbd>↑</Kbd> <Kbd>↓</Kbd> navigate
          </span>
          <span>
            <Kbd>↵</Kbd> run
          </span>
          <span className="ml-auto">
            <Kbd>⌘K</Kbd> toggle
          </span>
        </div>
      </div>
    </div>
  );
}
