import { useEffect, useRef, useState } from 'react';
import { ai } from '../../lib/assistant';
import { Loader2, Sparkles } from 'lucide-react';
import type { Conversation } from '@shared/types';
import { useApp } from '../../state/store';
import { call, errorInfo } from '../../lib/api';
import { cx } from '../ui';

/** Rename a conversation and update the sidebar right away (the main process also broadcasts it). */
export async function renameConversation(id: string, title: string): Promise<Conversation | null> {
  try {
    const updated = await call('chat:renameConversation', { id, title });
    useApp.setState((s) => ({
      conversations: s.conversations.map((c) => (c.id === updated.id ? updated : c)),
    }));
    return updated;
  } catch (e) {
    useApp.getState().toast(errorInfo(e).message, 'error');
    return null;
  }
}

/** Ask Claude for a title; null (with a toast) when it can't. */
export async function suggestConversationTitle(id: string): Promise<string | null> {
  try {
    return (await call('chat:suggestTitle', { id })).title;
  } catch (e) {
    useApp.getState().toast(errorInfo(e).message, 'error');
    return null;
  }
}

/**
 * Inline title editor: Enter or clicking away saves, Escape cancels, ✨ asks Claude for a name.
 * An empty or unchanged title just closes the editor.
 */
export function TitleEditor({
  conversation,
  onDone,
  className,
  compact,
}: {
  conversation: Conversation;
  onDone: () => void;
  className?: string;
  compact?: boolean;
}) {
  const [value, setValue] = useState(conversation.title);
  const [suggesting, setSuggesting] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  const finished = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);

  const finish = async (save: boolean) => {
    if (finished.current) return;
    finished.current = true;
    const title = value.trim();
    if (save && title && title !== conversation.title) await renameConversation(conversation.id, title);
    onDone();
  };

  const suggest = async () => {
    setSuggesting(true);
    const t = await suggestConversationTitle(conversation.id);
    setSuggesting(false);
    if (t) setValue(t);
    ref.current?.focus();
    requestAnimationFrame(() => ref.current?.select());
  };

  return (
    <div
      className={cx('flex min-w-0 items-center gap-1', className)}
      onBlur={(e) => {
        // Clicking the ✨ button keeps the editor open.
        if (!e.currentTarget.contains(e.relatedTarget as Node | null) && !suggesting) void finish(true);
      }}
    >
      <input
        ref={ref}
        value={value}
        maxLength={120}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            void finish(true);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            void finish(false);
          }
        }}
        onClick={(e) => e.stopPropagation()}
        aria-label="Conversation title"
        className={cx(
          'min-w-0 flex-1 rounded-md border border-accent/50 bg-surface-2 text-fg outline-none focus:ring-2 focus:ring-accent/25',
          compact ? 'h-7 px-2 text-[0.86em]' : 'h-8 px-2.5 text-[0.95em] font-medium',
        )}
      />
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => (e.stopPropagation(), void suggest())}
        disabled={suggesting}
        aria-label="Suggest a title"
        title={`Let ${ai()} name it`}
        className={cx(
          'grid shrink-0 place-items-center rounded-md text-faint hover:bg-surface-3 hover:text-accent disabled:opacity-60',
          compact ? 'size-7' : 'size-8',
        )}
      >
        {suggesting ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
      </button>
    </div>
  );
}
