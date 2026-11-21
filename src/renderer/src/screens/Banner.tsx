import { useEffect, useRef, useState } from 'react';
import { applyAppearance } from '../lib/appearance';
import { X } from 'lucide-react';
import { call } from '../lib/api';

const SHOW_MS = 7000;

/** A FRIDAY notification banner (its own small window). Click opens FRIDAY at the target. */
export function Banner() {
  const params = new URLSearchParams(window.location.search);
  const id = params.get('id') ?? '';
  const title = params.get('t') ?? 'FRIDAY';
  const body = params.get('b') ?? '';
  const [leaving, setLeaving] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const close = () => {
    setLeaving(true);
    setTimeout(() => void call('banner:close', { id }), 180);
  };
  const arm = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(close, SHOW_MS);
  };

  useEffect(() => {
    document.documentElement.classList.add('banner');
    void call('settings:get')
      .then((s) => {
        applyAppearance(s.appearance);
      })
      .catch(() => undefined);
    arm();
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="h-screen p-1.5" data-testid="banner">
      <div
        role="button"
        tabIndex={0}
        aria-label={`${title}. ${body}. Open in FRIDAY`}
        onClick={() => void call('banner:click', { id })}
        onKeyDown={(e) => e.key === 'Enter' && void call('banner:click', { id })}
        onMouseEnter={() => timer.current && clearTimeout(timer.current)}
        onMouseLeave={arm}
        className={`banner-card group relative flex h-full cursor-pointer items-start gap-3 rounded-[18px] px-3.5 py-3 ${leaving ? 'banner-out' : 'banner-in'}`}
      >
        <span className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-[10px] bg-gradient-to-br from-accent to-accent-2 text-[0.8em] font-bold tracking-wider text-accent-contrast shadow-[inset_0_1px_0_rgb(255_255_255/0.35)]">F</span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-2">
            <span className="truncate text-[0.82em] font-semibold text-fg">{title}</span>
            <span className="shrink-0 text-[0.7em] text-faint">now</span>
          </span>
          <span className="mt-0.5 line-clamp-2 break-all text-[0.78em] leading-snug text-muted">{body}</span>
        </span>
        <button
          type="button"
          aria-label="Dismiss"
          onClick={(e) => {
            e.stopPropagation();
            close();
          }}
          className="absolute -left-1.5 -top-1.5 grid size-5 place-items-center rounded-full border border-line-strong bg-elevated text-muted opacity-0 shadow transition-opacity group-hover:opacity-100"
        >
          <X className="size-3" />
        </button>
      </div>
    </div>
  );
}
