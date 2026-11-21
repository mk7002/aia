import { useCallback, useEffect, useState } from 'react';
import { Bell, CalendarClock, Plus, Repeat, Sparkles, Trash2 } from 'lucide-react';
import type { Schedule, ScheduleRepeat } from '@shared/types';
import { useApp } from '../state/store';
import { call, errorInfo } from '../lib/api';
import { dateTime, timeAgo } from '../lib/format';
import { Badge, Button, cx, EmptyState, Field, Input, Modal, PageHeader, Select, Spinner, Textarea, Toggle } from '../components/ui';

const REPEAT_LABEL: Record<ScheduleRepeat, string> = { none: 'Once', hourly: 'Every hour', daily: 'Every day', weekdays: 'Weekdays', weekly: 'Every week' };

function localInputValue(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function until(iso: string): string {
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return 'due now';
  const m = Math.round(ms / 60_000);
  if (m < 60) return `in ${m} min`;
  const h = Math.round(m / 60);
  if (h < 48) return `in ${h} h`;
  return `in ${Math.round(h / 24)} days`;
}

export function RoutinesScreen() {
  const { toast, info } = useApp();
  const [items, setItems] = useState<Schedule[] | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ kind: 'reminder' as Schedule['kind'], title: '', prompt: '', at: localInputValue(new Date(Date.now() + 3_600_000)), repeat: 'none' as ScheduleRepeat });
  const name = (info?.chip.name ?? 'FRIDAY').toUpperCase();

  const load = useCallback(async () => setItems(await call('routines:list')), []);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 30_000);
    return () => clearInterval(t);
  }, [load]);

  const create = async () => {
    setBusy(true);
    try {
      await call('routines:create', { kind: form.kind, title: form.title, prompt: form.kind === 'prompt' ? form.prompt : undefined, at: new Date(form.at).toISOString(), repeat: form.repeat });
      setOpen(false);
      toast(form.kind === 'reminder' ? 'Reminder set' : 'Routine scheduled', 'success');
      await load();
    } catch (e) {
      toast(errorInfo(e).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="Routines & reminders"
        subtitle={`Reminders notify you at a time. Routines have ${name} run a request on a schedule — e.g. “every weekday at 9:00, check my repositories for uncommitted work”. You can also just ask ${name} to set them up.`}
        actions={
          <Button size="sm" variant="primary" icon={<Plus className="size-3.5" />} onClick={() => (setForm({ ...form, title: '', prompt: '', at: localInputValue(new Date(Date.now() + 3_600_000)) }), setOpen(true))}>
            New
          </Button>
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto p-8">
        {!items ? (
          <Spinner />
        ) : items.length === 0 ? (
          <EmptyState icon={<CalendarClock className="size-5" />} title="Nothing scheduled">
            Try asking {name}: “Remind me at 6pm to push the release branch” or “Every weekday at 9am, summarise yesterday’s work”.
          </EmptyState>
        ) : (
          <ul className="stagger mx-auto max-w-3xl space-y-3">
            {items.map((r) => (
              <li key={r.id} className={cx('glass hud-border lift flex items-start gap-4 rounded-xl border border-line p-4', !r.enabled && 'opacity-55')}>
                <div className={cx('grid size-10 shrink-0 place-items-center rounded-xl', r.kind === 'reminder' ? 'bg-info/12 text-info' : 'soft-accent text-accent')}>
                  {r.kind === 'reminder' ? <Bell className="size-4" /> : <Sparkles className="size-4" />}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-fg">{r.title}</span>
                    <Badge tone={r.kind === 'reminder' ? 'info' : 'accent'}>{r.kind === 'reminder' ? 'reminder' : 'routine'}</Badge>
                  </div>
                  {r.kind === 'prompt' && <p className="mt-1 line-clamp-2 text-[0.86em] text-muted">“{r.prompt}”</p>}
                  <p className="mt-1.5 flex flex-wrap items-center gap-x-3 text-[0.78em] text-faint">
                    <span className="text-accent">{r.enabled ? until(r.nextRunAt) : 'paused'}</span>
                    <span>{dateTime(r.nextRunAt)}</span>
                    <span className="flex items-center gap-1"><Repeat className="size-3" />{REPEAT_LABEL[r.repeat]}</span>
                    {r.lastRunAt && <span>last ran {timeAgo(r.lastRunAt)} · {r.lastStatus}</span>}
                  </p>
                </div>
                <Toggle label={r.enabled ? 'On' : 'Off'} checked={r.enabled} onChange={async (v) => (await call('routines:setEnabled', { id: r.id, enabled: v }), void load())} />
                <Button size="sm" variant="ghost" icon={<Trash2 className="size-3.5" />} aria-label={`Delete ${r.title}`} onClick={async () => (await call('routines:delete', { id: r.id }), void load())} />
              </li>
            ))}
          </ul>
        )}
      </div>

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title={form.kind === 'reminder' ? 'New reminder' : 'New routine'}
        footer={
          <>
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button variant="primary" loading={busy} disabled={!form.title.trim() || (form.kind === 'prompt' && !form.prompt.trim())} onClick={() => void create()}>
              Schedule
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="flex gap-2" role="radiogroup" aria-label="Type">
            {(['reminder', 'prompt'] as const).map((k) => (
              <button type="button" role="radio" aria-checked={form.kind === k} key={k} onClick={() => setForm({ ...form, kind: k })} className={cx('flex-1 rounded-xl border p-3 text-left text-[0.88em]', form.kind === k ? 'border-accent soft-accent text-fg' : 'border-line text-muted')}>
                <span className="block font-medium">{k === 'reminder' ? 'Reminder' : 'Routine'}</span>
                <span className="text-[0.86em] text-faint">{k === 'reminder' ? 'A notification at a time. No tokens.' : `${name} runs a request. Uses tokens / plan usage each time.`}</span>
              </button>
            ))}
          </div>
          <Field label="Title">
            <Input autoFocus value={form.title} placeholder={form.kind === 'reminder' ? 'Push the release branch' : 'Morning repo check'} onChange={(e) => setForm({ ...form, title: e.target.value })} />
          </Field>
          {form.kind === 'prompt' && (
            <Field label={`What should ${name} do?`} hint="It runs with the same permissions and approvals as a normal request.">
              <Textarea rows={3} value={form.prompt} placeholder="Check git status of all my projects and summarise anything uncommitted." onChange={(e) => setForm({ ...form, prompt: e.target.value })} />
            </Field>
          )}
          <div className="grid grid-cols-2 gap-3">
            <Field label="When">
              <Input type="datetime-local" value={form.at} onChange={(e) => setForm({ ...form, at: e.target.value })} />
            </Field>
            <Field label="Repeat">
              <Select value={form.repeat} onChange={(e) => setForm({ ...form, repeat: e.target.value as ScheduleRepeat })}>
                {(Object.keys(REPEAT_LABEL) as ScheduleRepeat[]).map((r) => (
                  <option key={r} value={r}>{REPEAT_LABEL[r]}</option>
                ))}
              </Select>
            </Field>
          </div>
          <p className="text-[0.8em] text-faint">Routines run while {name} is open. Anything missed while it was closed runs once at the next launch, marked “late”.</p>
        </div>
      </Modal>
    </div>
  );
}
