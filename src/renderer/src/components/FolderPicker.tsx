import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { FolderOpen } from 'lucide-react';
import { call, errorInfo } from '../lib/api';
import { Button, Input, Modal } from './ui';

export interface PickFolderOptions {
  title: string;
  /** Shortcut folders: also become folders FRIDAY may work in. */
  shortcut?: boolean;
  /** Where Browse… starts. */
  defaultPath?: string;
}

interface Request extends PickFolderOptions {
  resolve: (dir: string | null) => void;
}

let current: Request | null = null;
const listeners = new Set<() => void>();
const set = (r: Request | null) => {
  current = r;
  for (const l of listeners) l();
};

/**
 * Ask for a folder: paste/type a path, or Browse… with the native picker. A pasted path is
 * confirmed in a native dialog by the main process before FRIDAY may use it.
 */
export function pickFolder(opts: PickFolderOptions): Promise<string | null> {
  current?.resolve(null);
  return new Promise((resolve) => set({ ...opts, resolve }));
}

const ask = (r: PickFolderOptions, typed?: string): Promise<string | null> =>
  r.shortcut
    ? call('shortcuts:pickFolder', {
        ...(r.defaultPath ? { defaultPath: r.defaultPath } : {}),
        ...(typed ? { path: typed } : {}),
      })
    : call('app:selectDirectory', { title: r.title, ...(typed ? { path: typed } : {}) });

export function FolderPickerHost() {
  const req = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!req) return;
    setTyped('');
    setError(null);
    setBusy(false);
    setTimeout(() => input.current?.focus(), 0);
  }, [req]);

  if (!req) return null;
  const finish = (dir: string | null) => {
    set(null);
    req.resolve(dir);
  };
  const submitPath = async () => {
    if (!typed.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const dir = await ask(req, typed.trim());
      if (dir) finish(dir);
    } catch (e) {
      setError(errorInfo(e).message);
    } finally {
      setBusy(false);
    }
  };
  const browse = async () => {
    set(null);
    try {
      req.resolve(await ask(req));
    } catch {
      req.resolve(null);
    }
  };

  return (
    <Modal
      open
      onClose={() => finish(null)}
      title={req.title}
      footer={
        <>
          <Button variant="ghost" onClick={() => finish(null)}>
            Cancel
          </Button>
          <Button icon={<FolderOpen className="size-3.5" />} onClick={() => void browse()}>
            Browse…
          </Button>
          <Button variant="primary" disabled={!typed.trim()} loading={busy} onClick={() => void submitPath()}>
            Use this path
          </Button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submitPath();
        }}
      >
        <label className="mb-1.5 block text-[0.84em] text-muted" htmlFor="folder-path">
          Paste a folder path, or press Browse… to pick one
        </label>
        <Input
          id="folder-path"
          ref={input}
          value={typed}
          onChange={(e) => {
            setTyped(e.target.value);
            setError(null);
          }}
          placeholder="~/Documents/Workspace/myapp"
          className="font-mono"
          spellCheck={false}
          autoComplete="off"
        />
        {error ? (
          <p className="mt-2 text-[0.82em] text-danger" role="alert">
            {error}
          </p>
        ) : (
          <p className="mt-2 text-[0.78em] text-faint">
            Tip: in Finder, select the folder and press ⌥⌘C to copy its path. You’ll confirm the folder once
            in a macOS dialog.
          </p>
        )}
      </form>
    </Modal>
  );
}
