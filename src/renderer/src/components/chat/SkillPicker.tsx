import { skillCommand, skillDisplayName } from '@shared/engineering';
import { ai } from '../../lib/assistant';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Search, Wand2, X } from 'lucide-react';
import type { SkillSummary } from '@shared/types';
import { useApp } from '../../state/store';
import { call } from '../../lib/api';
import { cx } from '../ui';

export const MAX_SKILLS = 5;

/** Load enabled skills once per mount (cheap; the list is small). */
export function useSkills(): SkillSummary[] {
  const [skills, setSkills] = useState<SkillSummary[]>([]);
  const chip = useApp((s) => s.info?.chip.name);
  useEffect(() => {
    let live = true;
    call('skills:list', {})
      .then((l) => live && setSkills(l))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [chip]);
  return skills;
}

/**
 * Multi-select skill menu for the composer. Picked skills are sent with the message and
 * followed exactly (instead of FRIDAY guessing). Opens with the button or by typing "/" in an empty box.
 */
export function SkillPicker({
  skills,
  selected,
  onChange,
  open,
  onOpenChange,
  disabled,
}: {
  skills: SkillSummary[];
  selected: string[];
  onChange: (ids: string[]) => void;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const { navigate } = useApp();

  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    return skills
      .filter((s) => !t || `${skillDisplayName(s.id, s.name, ai())} ${skillCommand(s.id, ai())} ${s.description}`.toLowerCase().includes(t.replace(/^\//, '')))
      .sort((a, b) => Number(b.enabled) - Number(a.enabled));
  }, [skills, q]);

  useEffect(() => {
    if (!open) return;
    setQ('');
    setActive(0);
    setTimeout(() => search.current?.focus(), 0);
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && onOpenChange(false);
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [open, onOpenChange]);

  const toggle = (s: SkillSummary) => {
    if (!s.enabled) return;
    if (selected.includes(s.id)) onChange(selected.filter((x) => x !== s.id));
    else if (selected.length < MAX_SKILLS) onChange([...selected, s.id]);
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onOpenChange(false);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => Math.min(list.length - 1, a + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => Math.max(0, a - 1));
    } else if (e.key === 'Enter' || e.key === ' ') {
      if (e.key === ' ' && q) return;
      e.preventDefault();
      const s = list[active];
      if (s) toggle(s);
    }
  };

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => onOpenChange(!open)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={selected.length ? `Skills: ${selected.length} selected` : 'Add skills'}
        title="Pick skills for this message (or type / )"
        className={cx(
          'flex h-8 items-center gap-1.5 rounded-full px-2.5 text-[0.8em] transition-colors hover:bg-surface-3 disabled:opacity-50',
          selected.length ? 'text-fg' : 'text-muted hover:text-fg',
        )}
      >
        <Wand2 className="size-3.5 text-accent" />
        Skills
        {selected.length > 0 && (
          <span className="grid h-4 min-w-4 place-items-center rounded-full bg-accent px-1 text-[0.85em] font-semibold text-accent-contrast">
            {selected.length}
          </span>
        )}
      </button>
      {open && (
        <div
          className="anim-palette absolute bottom-full left-0 z-30 mb-2 w-96 rounded-2xl border border-line-strong bg-elevated p-1.5 shadow-[0_18px_48px_-12px_rgb(0_0_0/0.6),inset_0_1px_0_var(--highlight)]"
          onKeyDown={onKey}
        >
          <div className="flex items-center gap-2 border-b border-line px-2.5 pb-2 pt-1">
            <Search className="size-3.5 text-faint" />
            <input
              ref={search}
              value={q}
              onChange={(e) => (setQ(e.target.value), setActive(0))}
              placeholder="Search skills…"
              aria-label="Search skills"
              className="h-7 flex-1 bg-transparent text-[0.88em] text-fg placeholder:text-faint focus:outline-none focus-visible:outline-none"
            />
            <span className="text-[0.72em] tabular-nums text-faint">
              {selected.length}/{MAX_SKILLS}
            </span>
          </div>
          <div
            role="listbox"
            aria-label="Skills"
            aria-multiselectable="true"
            className="max-h-80 overflow-y-auto pt-1"
          >
            {list.length === 0 && (
              <p className="px-3 py-4 text-center text-[0.84em] text-faint">No skills match.</p>
            )}
            {list.map((s, i) => {
              const on = selected.includes(s.id);
              const full = !on && selected.length >= MAX_SKILLS;
              return (
                <button
                  type="button"
                  key={s.id}
                  role="option"
                  aria-selected={on}
                  aria-disabled={!s.enabled || full}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => toggle(s)}
                  className={cx(
                    'flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors',
                    i === active && 'bg-surface-3',
                    (!s.enabled || full) && 'cursor-not-allowed opacity-50',
                  )}
                >
                  <span
                    className={cx(
                      'mt-0.5 grid size-4 shrink-0 place-items-center rounded-[5px] border transition-colors',
                      on ? 'border-accent bg-accent text-accent-contrast' : 'border-line-strong',
                    )}
                  >
                    {on && <Check className="size-3" strokeWidth={3} />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5 text-[0.88em] font-medium text-fg">
                      {skillDisplayName(s.id, s.name, ai())}
                      <span className="font-mono text-[0.8em] font-normal text-faint">{skillCommand(s.id, ai())}</span>
                      {!s.enabled && (
                        <span className="text-[0.82em] font-normal text-warning">
                          {s.requiresReview ? 'needs review' : 'off'}
                        </span>
                      )}
                    </span>
                    <span className="line-clamp-2 block text-[0.76em] text-faint">{s.description}</span>
                  </span>
                </button>
              );
            })}
          </div>
          <div className="mt-1 flex items-center justify-between border-t border-line px-2.5 pb-0.5 pt-2 text-[0.72em] text-faint">
            <span>↑↓ move · ↵ select · esc close</span>
            <span className="flex gap-3">
              {selected.length > 0 && (
                <button type="button" className="hover:text-fg" onClick={() => onChange([])}>
                  Clear
                </button>
              )}
              <button
                type="button"
                className="hover:text-fg"
                onClick={() => (onOpenChange(false), navigate({ name: 'skills' }))}
              >
                Manage skills
              </button>
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

/** Selected skills as removable chips above the message box. */
export function SkillChips({
  skills,
  selected,
  onRemove,
}: {
  skills: SkillSummary[];
  selected: string[];
  onRemove: (id: string) => void;
}) {
  if (!selected.length) return null;
  return (
    <div className="flex flex-wrap gap-1.5 px-2 pb-1 pt-1" data-testid="selected-skills">
      {selected.map((id) => {
        const s = skills.find((x) => x.id === id);
        return (
          <span
            key={id}
            className="btn-soft inline-flex items-center gap-1 rounded-full py-0.5 pl-2 pr-1 text-[0.78em] text-fg"
          >
            <Wand2 className="size-3 text-accent" />
            {s?.name ?? id}
            <button
              type="button"
              aria-label={`Remove skill ${s?.name ?? id}`}
              onClick={() => onRemove(id)}
              className="grid size-4 place-items-center rounded-full text-muted hover:bg-surface-3 hover:text-fg"
            >
              <X className="size-3" />
            </button>
          </span>
        );
      })}
    </div>
  );
}
