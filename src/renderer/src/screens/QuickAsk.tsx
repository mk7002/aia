import { useEffect, useRef, useState } from 'react';
import { applyAppearance } from '../lib/appearance';
import { ArrowUp, Maximize2, Plus, Square } from 'lucide-react';
import { useApp, useOrbState } from '../state/store';
import { call, errorInfo } from '../lib/api';
import { Markdown } from '../components/Markdown';
import { Orb } from '../components/hud/Orb';
import { ApprovalCard, PhaseIndicator } from '../components/chat/ChatParts';
import { ErrorBanner, IconButton, Kbd } from '../components/ui';

/**
 * Floating Quick Ask HUD (separate always-on-top window, opened with the global shortcut).
 * Follow-up questions continue the same conversation until “New” is pressed.
 */
export function QuickAsk() {
  const { info, settings, live, messages, approvals, runErrors, resolveApproval, sendMessage, stop, handleEvent, toast } = useApp();
  const orb = useOrbState();
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [ready, setReady] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const name = (info?.chip.name ?? 'FRIDAY').toUpperCase();

  useEffect(() => {
    document.documentElement.classList.add('quick');
    const off = window.friday.onEvent(handleEvent);
    void Promise.all([call('app:info'), call('settings:get'), call('provider:status'), call('approval:list', { status: 'pending' })]).then(([i, s, p, a]) => {
      useApp.setState({ info: i, settings: s, provider: p, approvals: a });
      const root = document.documentElement;
      applyAppearance(s.appearance, root);
      root.dataset.motion = s.experience.animations;
      setReady(true);
    });
    const focus = () => setTimeout(() => inputRef.current?.focus(), 30);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') void call('window:quickAsk', { show: false });
    };
    window.addEventListener('focus', focus);
    window.addEventListener('keydown', onKey);
    focus();
    return () => {
      off();
      window.removeEventListener('focus', focus);
      window.removeEventListener('keydown', onKey);
    };
  }, [handleEvent]);

  const run = conversationId ? live[conversationId] : undefined;
  const list = conversationId ? (messages[conversationId] ?? []) : [];
  const last = [...list].reverse().find((m) => m.role === 'assistant');
  const lastUser = [...list].reverse().find((m) => m.role === 'user');
  const myApprovals = approvals.filter((a) => a.conversationId === conversationId);
  const error = conversationId ? runErrors[conversationId] : undefined;

  const ask = async () => {
    const q = text.trim();
    if (!q || run) return;
    try {
      let cid = conversationId;
      if (!cid) {
        const c = await call('chat:createConversation', { title: 'Quick Ask' });
        useApp.setState((s) => ({ conversations: [c, ...s.conversations], messages: { ...s.messages, [c.id]: [] } }));
        cid = c.id;
        setConversationId(cid);
      }
      setText('');
      await sendMessage(cid, q);
    } catch (e) {
      toast(errorInfo(e).message, 'error');
    }
  };

  return (
    <div className="flex h-screen flex-col p-2" data-testid="quick-ask">
      <div className="hud-border flex min-h-0 flex-1 flex-col overflow-hidden rounded-[22px] border border-line-strong shadow-panel" style={{ background: 'color-mix(in srgb, var(--bg) 90%, transparent)' }}>
        <div className="drag flex items-center gap-3 px-4 pt-3">
          <Orb state={orb} size={34} />
          <div className="min-w-0 flex-1">
            <div className="text-[0.8em] font-semibold tracking-[0.3em] text-fg">{name}</div>
            <div className="hud-label">Quick Ask</div>
          </div>
          <div className="no-drag flex items-center gap-1">
            {conversationId && (
              <IconButton label="New question" onClick={() => setConversationId(null)}>
                <Plus className="size-4" />
              </IconButton>
            )}
            <IconButton label={`Open in ${name}`} onClick={() => void call('window:showMain', { conversationId: conversationId ?? undefined })}>
              <Maximize2 className="size-4" />
            </IconButton>
          </div>
        </div>

        <div className="no-drag px-4 pt-3">
          <div className="flex items-center gap-2 rounded-2xl border border-line-strong bg-surface/70 px-3 focus-within:border-accent/60">
            <input
              ref={inputRef}
              value={text}
              disabled={!ready}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && void ask()}
              placeholder={lastUser ? 'Ask a follow-up…' : `Ask ${name} anything…`}
              aria-label="Quick question"
              className="h-12 flex-1 bg-transparent text-[1.1em] text-fg placeholder:text-faint focus:outline-none focus-visible:outline-none"
            />
            {run ? (
              <button type="button" aria-label="Stop" onClick={() => void stop(run.runId)} className="grid size-8 place-items-center rounded-xl bg-danger/15 text-danger">
                <Square className="size-3.5 fill-current" />
              </button>
            ) : (
              <button type="button" aria-label="Ask" onClick={() => void ask()} disabled={!text.trim()} className="grid size-8 place-items-center rounded-xl bg-accent text-accent-contrast disabled:opacity-40">
                <ArrowUp className="size-4" />
              </button>
            )}
          </div>
        </div>

        <div className="no-drag min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {!conversationId && !run && (
            <div className="flex h-full flex-col items-center justify-center text-center text-[0.86em] text-faint">
              <p>Ask a question, run a task, or set a reminder — from any app.</p>
              <p className="mt-2">
                <Kbd>↵</Kbd> ask · <Kbd>esc</Kbd> hide · <Kbd>{settings?.experience.quickAskShortcut.replace('Alt', '⌥').replace('+', '') ?? '⌥Space'}</Kbd> toggle
              </p>
            </div>
          )}
          {lastUser && <p className="mb-3 text-[0.86em] text-muted">› {lastUser.text}</p>}
          {run ? (
            <div className="space-y-3">
              {run.text && <div className="stream-caret"><Markdown text={run.text} /></div>}
              {myApprovals.map((a) => (
                <ApprovalCard key={a.id} approval={a} onResolve={(ok, always) => resolveApproval(a.id, ok, always).catch((e) => toast(errorInfo(e).message, 'error'))} />
              ))}
              <PhaseIndicator phase={run.phase} detail={run.detail} startedAt={run.startedAt} />
            </div>
          ) : (
            <>
              {last?.text && <div className="anim-rise"><Markdown text={last.text} /></div>}
              {(last?.error ?? error) && <ErrorBanner error={(last?.error ?? error)!} />}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
