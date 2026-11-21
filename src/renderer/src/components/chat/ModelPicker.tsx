import { useEffect, useRef, useState } from 'react';
import { ai } from '../../lib/assistant';
import { Check, ChevronDown, Sparkles } from 'lucide-react';
import { modelForProvider, type ChatModels } from '@shared/models';
import { useApp } from '../../state/store';
import { call, errorInfo } from '../../lib/api';
import { cx } from '../ui';

/** Per-conversation model menu in the composer. "Default" follows Settings → AI. */
export function ModelPicker({ conversationId, disabled }: { conversationId: string; disabled?: boolean }) {
  const { conversations, settings, toast } = useApp();
  const [models, setModels] = useState<ChatModels | null>(null);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const provider = settings?.ai.provider;
  const conv = conversations.find((c) => c.id === conversationId);

  useEffect(() => {
    let live = true;
    call('chat:models')
      .then((m) => live && setModels(m))
      .catch(() => live && setModels(null));
    return () => {
      live = false;
    };
  }, [provider, settings?.ai.model, settings?.ai.claudeCodeModel]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!models) return null;
  const chosen = modelForProvider(conv?.model, models.provider);
  const current = chosen
    ? (models.options.find((o) => o.id === chosen)?.label ?? chosen)
    : models.defaultLabel;

  const pick = async (model: string | null) => {
    setOpen(false);
    try {
      const updated = await call('chat:setModel', { id: conversationId, model });
      useApp.setState((s) => ({
        conversations: s.conversations.map((c) => (c.id === updated.id ? updated : c)),
      }));
    } catch (e) {
      toast(errorInfo(e).message, 'error');
    }
  };

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Model: ${current}`}
        title={
          disabled
            ? `The model can be changed when ${ai()} has finished`
            : 'Choose the model for this conversation'
        }
        className="flex h-8 items-center gap-1.5 rounded-full px-2.5 text-[0.8em] text-muted transition-colors hover:bg-surface-3 hover:text-fg disabled:opacity-50"
      >
        <Sparkles className="size-3.5 text-accent" />
        <span className="max-w-36 truncate">{current}</span>
        <ChevronDown className={cx('size-3.5 transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div
          role="menu"
          aria-label="Model"
          className="anim-palette absolute bottom-full left-0 z-30 mb-2 w-80 rounded-2xl border border-line-strong bg-elevated p-1.5 shadow-[0_18px_48px_-12px_rgb(0_0_0/0.6),inset_0_1px_0_var(--highlight)]"
        >
          <div className="px-2.5 pb-1.5 pt-1 text-[0.7em] font-semibold uppercase tracking-[0.12em] text-faint">
            {models.provider === 'claude-code'
              ? 'Your Claude plan'
              : models.source === 'account'
                ? 'Models on your API key'
                : 'API models'}
          </div>
          <Item
            checked={!chosen}
            label={`Default · ${models.defaultLabel}`}
            description="Follows Settings → AI"
            onClick={() => void pick(null)}
          />
          <div className="my-1 h-px bg-line" />
          <div className="max-h-72 overflow-y-auto">
            {models.options.map((o) => (
              <Item
                key={o.id}
                checked={chosen === o.id}
                label={o.label}
                description={o.description}
                onClick={() => void pick(o.id)}
              />
            ))}
          </div>
          {models.provider === 'claude-code' && (
            <p className="px-2.5 pb-1 pt-1.5 text-[0.72em] text-faint">
              Each name always uses the newest model of that family your plan includes.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function Item({
  checked,
  label,
  description,
  onClick,
}: {
  checked: boolean;
  label: string;
  description: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={checked}
      onClick={onClick}
      className={cx(
        'flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-surface-3',
        checked && 'bg-surface-3/60',
      )}
    >
      <span className="min-w-0 flex-1">
        <span className="block text-[0.88em] font-medium text-fg">{label}</span>
        {description && <span className="block text-[0.76em] text-faint">{description}</span>}
      </span>
      {checked && <Check className="mt-0.5 size-4 shrink-0 text-accent" />}
    </button>
  );
}
