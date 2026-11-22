import { useState } from 'react';
import { AppWindow, Clock, FolderOpen, GitBranch, Plus, Repeat, Trash2, type LucideIcon } from 'lucide-react';
import {
  ALL_DAYS,
  describeTrigger,
  newTrigger,
  TRIGGER_KINDS,
  TRIGGER_VARIABLE_LABELS,
  WEEKDAYS,
  type ShortcutTrigger,
  type TriggerType,
} from '@shared/shortcuts';
import { Button, cx, IconButton, Input } from '../ui';
import { pickFolder } from '../FolderPicker';

const ICON: Record<TriggerType, LucideIcon> = {
  schedule: Clock,
  interval: Repeat,
  file: FolderOpen,
  git: GitBranch,
  app: AppWindow,
};
const DAY_LETTERS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
const tilde = (p: string) => p.replace(/^\/Users\/[^/]+/, '~');

/** Variables a step can use given the shortcut's triggers ({{trigger.file}}, …). */
export function triggerVariables(
  triggers: ShortcutTrigger[] | undefined,
): Array<{ token: string; label: string }> {
  const names = new Set<string>();
  for (const t of triggers ?? [])
    for (const v of TRIGGER_KINDS.find((k) => k.type === t.type)!.variables) names.add(v);
  return [...names].map((n) => ({ token: `{{${n}}}`, label: `Trigger: ${TRIGGER_VARIABLE_LABELS[n]}` }));
}

export function TriggersEditor({
  triggers,
  folder,
  onChange,
}: {
  triggers: ShortcutTrigger[];
  folder?: string;
  onChange: (t: ShortcutTrigger[]) => void;
}) {
  const [menu, setMenu] = useState(false);
  const set = (i: number, t: ShortcutTrigger) => onChange(triggers.map((x, k) => (k === i ? t : x)));
  const add = (type: TriggerType) => {
    let n = triggers.length + 1;
    while (triggers.some((t) => t.id === `t${n}`)) n++;
    onChange([...triggers, newTrigger(type, `t${n}`, folder ? '{{folder}}' : '')]);
    setMenu(false);
  };

  return (
    <section>
      <div className="mb-2 flex items-center justify-between">
        <h3 className="text-[0.72em] font-semibold uppercase tracking-[0.12em] text-faint">
          Run automatically
        </h3>
        <div className="relative">
          <Button
            size="sm"
            variant="ghost"
            icon={<Plus className="size-3.5" />}
            onClick={() => setMenu(!menu)}
            disabled={triggers.length >= 5}
          >
            Add trigger
          </Button>
          {menu && (
            <div
              role="menu"
              aria-label="Add trigger"
              onMouseLeave={() => setMenu(false)}
              className="absolute right-0 top-full z-40 mt-1 w-72 rounded-xl border border-line-strong bg-elevated p-1 shadow-panel"
            >
              {TRIGGER_KINDS.map((k) => {
                const Icon = ICON[k.type];
                return (
                  <button
                    key={k.type}
                    type="button"
                    role="menuitem"
                    onClick={() => add(k.type)}
                    className="flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-surface-3"
                  >
                    <Icon className="mt-0.5 size-4 text-accent" />
                    <span>
                      <span className="block text-[0.86em] font-medium text-fg">{k.label}</span>
                      <span className="block text-[0.74em] text-faint">{k.hint}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
      {triggers.length === 0 ? (
        <p className="text-[0.8em] text-faint">
          Only when you press Run. Add a trigger to run it at a time, when a file arrives, when a branch
          changes, or when an app opens.
        </p>
      ) : (
        <ul className="space-y-2">
          {triggers.map((t, i) => {
            const Icon = ICON[t.type];
            return (
              <li
                key={t.id}
                className={cx(
                  'rounded-xl border border-line bg-surface-2/40 p-3',
                  !t.enabled && 'opacity-60',
                )}
                data-testid={`trigger-${t.type}`}
              >
                <div className="flex items-center gap-2">
                  <Icon className="size-4 shrink-0 text-accent" />
                  <span className="min-w-0 flex-1 truncate text-[0.84em] font-medium text-fg">
                    {describeTrigger(t, folder)}
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={t.enabled}
                    aria-label="Trigger on"
                    onClick={() => set(i, { ...t, enabled: !t.enabled })}
                    className={cx(
                      'relative h-5 w-9 shrink-0 rounded-full transition-colors',
                      t.enabled ? 'bg-accent' : 'bg-surface-3 ring-1 ring-inset ring-line-strong',
                    )}
                  >
                    <span
                      className={cx(
                        'absolute left-0 top-0.5 size-4 rounded-full bg-white shadow transition-transform',
                        t.enabled ? 'translate-x-[18px]' : 'translate-x-0.5',
                      )}
                    />
                  </button>
                  <IconButton
                    label="Remove trigger"
                    onClick={() => onChange(triggers.filter((_, k) => k !== i))}
                  >
                    <Trash2 className="size-3.5" />
                  </IconButton>
                </div>
                <div className="mt-2.5 flex flex-wrap items-center gap-2 text-[0.84em]">
                  {t.type === 'schedule' && (
                    <>
                      <input
                        type="time"
                        value={t.time}
                        onChange={(e) => e.target.value && set(i, { ...t, time: e.target.value })}
                        aria-label="Time"
                        className="h-8 rounded-lg border border-line bg-surface px-2 text-fg"
                      />
                      <div className="flex gap-1" role="group" aria-label="Days">
                        {ALL_DAYS.map((d) => {
                          const on = t.days.includes(d);
                          return (
                            <button
                              key={d}
                              type="button"
                              aria-pressed={on}
                              aria-label={
                                [
                                  '',
                                  'Monday',
                                  'Tuesday',
                                  'Wednesday',
                                  'Thursday',
                                  'Friday',
                                  'Saturday',
                                  'Sunday',
                                ][d]
                              }
                              onClick={() =>
                                set(i, {
                                  ...t,
                                  days: on ? t.days.filter((x) => x !== d) : [...t.days, d].sort(),
                                })
                              }
                              className={cx(
                                'size-7 rounded-full text-[0.8em] font-medium',
                                on ? 'bg-accent text-accent-contrast' : 'bg-surface-3 text-muted',
                              )}
                            >
                              {DAY_LETTERS[d - 1]}
                            </button>
                          );
                        })}
                      </div>
                      <button
                        type="button"
                        className="text-[0.86em] text-muted hover:text-fg"
                        onClick={() => set(i, { ...t, days: [...WEEKDAYS] })}
                      >
                        Weekdays
                      </button>
                      <button
                        type="button"
                        className="text-[0.86em] text-muted hover:text-fg"
                        onClick={() => set(i, { ...t, days: [...ALL_DAYS] })}
                      >
                        Every day
                      </button>
                    </>
                  )}
                  {t.type === 'interval' && (
                    <label className="flex items-center gap-2 text-muted">
                      Every
                      <select
                        value={t.minutes}
                        onChange={(e) => set(i, { ...t, minutes: Number(e.target.value) })}
                        aria-label="How often"
                        className="h-8 rounded-lg border border-line bg-surface px-2 text-fg"
                      >
                        {[15, 30, 60, 120, 240, 480, 1440].map((m) => (
                          <option key={m} value={m}>
                            {m < 60
                              ? `${m} minutes`
                              : m === 60
                                ? 'hour'
                                : m === 1440
                                  ? 'day'
                                  : `${m / 60} hours`}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {(t.type === 'file' || t.type === 'git') && (
                    <>
                      <span className="max-w-[260px] truncate rounded-lg border border-line bg-surface px-2.5 py-1.5 font-mono text-[0.92em] text-fg">
                        {t.folder === '{{folder}}'
                          ? folder
                            ? tilde(folder)
                            : 'Works-in folder'
                          : tilde(t.folder) || 'Choose a folder'}
                      </span>
                      <Button
                        size="sm"
                        icon={<FolderOpen className="size-3.5" />}
                        onClick={async () => {
                          const start = t.folder === '{{folder}}' ? folder : t.folder;
                          const p = await pickFolder({
                            title: 'Choose the folder for this shortcut',
                            shortcut: true,
                            defaultPath: start || undefined,
                          }).catch(() => null);
                          if (p) set(i, { ...t, folder: p });
                        }}
                      >
                        Choose…
                      </Button>
                    </>
                  )}
                  {t.type === 'file' && (
                    <label className="flex items-center gap-2 text-muted">
                      Files like
                      <Input
                        value={t.pattern}
                        onChange={(e) => set(i, { ...t, pattern: e.target.value })}
                        aria-label="File pattern"
                        className="h-8 w-32 font-mono"
                        placeholder="*.apk"
                      />
                    </label>
                  )}
                  {t.type === 'git' && (
                    <>
                      <Input
                        value={t.branch}
                        onChange={(e) => set(i, { ...t, branch: e.target.value.trim() })}
                        aria-label="Branch to watch"
                        className="h-8 w-36 font-mono"
                        placeholder="main"
                      />
                      <label className="flex items-center gap-1.5 text-muted">
                        <input
                          type="checkbox"
                          checked={t.remote}
                          onChange={(e) => set(i, { ...t, remote: e.target.checked })}
                        />
                        Check the remote (git fetch)
                      </label>
                      <label className="flex items-center gap-2 text-muted">
                        every
                        <select
                          value={t.everyMinutes}
                          onChange={(e) => set(i, { ...t, everyMinutes: Number(e.target.value) })}
                          aria-label="Check every"
                          className="h-8 rounded-lg border border-line bg-surface px-2 text-fg"
                        >
                          {[5, 10, 15, 30, 60].map((m) => (
                            <option key={m} value={m}>
                              {m} min
                            </option>
                          ))}
                        </select>
                      </label>
                    </>
                  )}
                  {t.type === 'app' && (
                    <Input
                      value={t.app}
                      onChange={(e) => set(i, { ...t, app: e.target.value })}
                      aria-label="App name"
                      className="h-8 w-56"
                      placeholder="Android Studio"
                    />
                  )}
                </div>
                {TRIGGER_KINDS.find((k) => k.type === t.type)!.variables.length > 0 && (
                  <p className="mt-2 text-[0.74em] text-faint">
                    Steps can use{' '}
                    {TRIGGER_KINDS.find((k) => k.type === t.type)!
                      .variables.map((v) => `{{${v}}}`)
                      .join(', ')}
                    .
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {triggers.length > 0 && (
        <p className="mt-2 text-[0.76em] text-faint">
          Runs automatically only after you’ve reviewed the steps, with the inputs’ default values. At most 10
          automatic runs an hour, never two at once; files the shortcut itself creates in a watched folder
          don’t start it again.
        </p>
      )}
    </section>
  );
}
