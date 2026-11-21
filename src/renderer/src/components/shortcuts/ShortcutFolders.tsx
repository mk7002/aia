import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import {
  ChevronRight,
  Folder,
  FolderOpen,
  FolderPlus,
  Inbox,
  Layers,
  MoreHorizontal,
  Pencil,
  Trash2,
} from 'lucide-react';
import { folderName, isInFolder, parentFolder, type FolderNode } from '@shared/shortcuts';
import { cx, IconButton } from '../ui';

/** null = all shortcuts, '' = shortcuts not in a folder, otherwise a folder path like "Work/Android". */
export type FolderView = string | null;

// ---------------------------------------------------------------- drag & drop

const SHORTCUT_MIME = 'application/x-friday-shortcut';
const FOLDER_MIME = 'application/x-friday-folder';

export const dragShortcut = (id: string) => (e: DragEvent) => {
  e.dataTransfer.setData(SHORTCUT_MIME, id);
  e.dataTransfer.effectAllowed = 'move';
};

export interface DropHandlers {
  /** File a shortcut in `folder` ('' = no folder). */
  moveShortcut: (id: string, folder: string) => void;
  /** Move folder `from` inside `into` ('' = top level). */
  moveFolder: (from: string, into: string) => void;
}

/** Props that make an element accept dropped shortcuts and folders, with a highlight while hovering. */
export function useDropTarget(target: string, drop: DropHandlers) {
  const [over, setOver] = useState(false);
  const accepts = (e: DragEvent) =>
    e.dataTransfer.types.includes(SHORTCUT_MIME) || e.dataTransfer.types.includes(FOLDER_MIME);
  return {
    over,
    props: {
      onDragOver: (e: DragEvent) => {
        if (!accepts(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setOver(true);
      },
      onDragLeave: () => setOver(false),
      onDrop: (e: DragEvent) => {
        setOver(false);
        const id = e.dataTransfer.getData(SHORTCUT_MIME);
        const folder = e.dataTransfer.getData(FOLDER_MIME);
        if (!id && !folder) return;
        e.preventDefault();
        if (id) drop.moveShortcut(id, target);
        else if (folder && !isInFolder(target, folder) && parentFolder(folder) !== target)
          drop.moveFolder(folder, target);
      },
    },
  };
}

// ---------------------------------------------------------------- inline name editor

function NameInput({
  initial,
  placeholder,
  onDone,
}: {
  initial: string;
  placeholder: string;
  onDone: (name: string | null) => void;
}) {
  const [v, setV] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const finish = (name: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(name);
  };
  return (
    <input
      ref={ref}
      value={v}
      maxLength={40}
      placeholder={placeholder}
      aria-label={placeholder}
      onChange={(e) => setV(e.target.value.replace(/\//g, ''))}
      onKeyDown={(e) => {
        if (e.key === 'Enter') finish(v.trim() || null);
        if (e.key === 'Escape') finish(null);
      }}
      onBlur={() => finish(v.trim() || null)}
      className="w-full min-w-0 rounded-md border border-accent/50 bg-surface-2 px-2 py-1 text-[0.84em] text-fg outline-none"
    />
  );
}

// ---------------------------------------------------------------- tree

export interface FolderActions extends DropHandlers {
  create: (parent: string, name: string) => void;
  rename: (folder: string, name: string) => void;
  remove: (folder: string) => void;
}

type Editing = { kind: 'new'; parent: string } | { kind: 'rename'; folder: string } | null;

export function FolderTree({
  tree,
  view,
  total,
  ungrouped,
  onView,
  actions,
}: {
  tree: FolderNode[];
  view: FolderView;
  total: number;
  ungrouped: number;
  onView: (v: FolderView) => void;
  actions: FolderActions;
}) {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [editing, setEditing] = useState<Editing>(null);
  const [menu, setMenu] = useState<string | null>(null);
  const allDrop = useDropTarget('', actions);

  const toggle = (p: string) =>
    setCollapsed((c) => {
      const n = new Set(c);
      if (n.has(p)) n.delete(p);
      else n.add(p);
      return n;
    });

  const newIn = (parent: string) => {
    if (parent) setCollapsed((c) => (c.delete(parent), new Set(c)));
    setEditing({ kind: 'new', parent });
    setMenu(null);
  };

  const newRow = (parent: string, depth: number) =>
    editing?.kind === 'new' && editing.parent === parent ? (
      <li className="flex items-center gap-1.5 py-0.5" style={{ paddingLeft: 8 + depth * 14 }}>
        <FolderPlus className="size-4 shrink-0 text-accent" />
        <NameInput
          initial=""
          placeholder="Folder name"
          onDone={(name) => {
            setEditing(null);
            if (name) actions.create(parent, name);
          }}
        />
      </li>
    ) : null;

  return (
    <nav aria-label="Shortcut folders" className="flex h-full flex-col">
      <div className="mb-2 flex items-center justify-between px-2">
        <span className="text-[0.7em] font-semibold uppercase tracking-[0.12em] text-faint">Folders</span>
        <IconButton label="New folder" onClick={() => newIn('')}>
          <FolderPlus className="size-4" />
        </IconButton>
      </div>
      <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto pb-2">
        <li>
          <Row
            icon={<Layers className="size-4" />}
            label="All shortcuts"
            count={total}
            active={view === null}
            onClick={() => onView(null)}
            drop={allDrop}
          />
        </li>
        <li>
          <Row
            icon={<Inbox className="size-4" />}
            label="Not in a folder"
            count={ungrouped}
            active={view === ''}
            onClick={() => onView('')}
            drop={allDrop}
          />
        </li>
        <li aria-hidden className="mx-2 my-1.5 h-px bg-line" />
        {tree.map((n) => (
          <Node
            key={n.path}
            node={n}
            depth={0}
            view={view}
            onView={onView}
            collapsed={collapsed}
            toggle={toggle}
            editing={editing}
            setEditing={setEditing}
            menu={menu}
            setMenu={setMenu}
            newIn={newIn}
            newRow={newRow}
            actions={actions}
          />
        ))}
        {newRow('', 0)}
        {tree.length === 0 && editing?.kind !== 'new' && (
          <li className="px-2 py-2 text-[0.78em] leading-relaxed text-faint">
            Group shortcuts into folders like <span className="text-muted">Work › Android</span>. Make one
            with <FolderPlus className="inline size-3.5" /> then drag shortcuts onto it.
          </li>
        )}
      </ul>
    </nav>
  );
}

function Row({
  icon,
  label,
  count,
  active,
  onClick,
  drop,
  depth = 0,
  lead,
  trail,
  draggableFolder,
}: {
  icon: ReactNode;
  label: ReactNode;
  count: number;
  active: boolean;
  onClick: () => void;
  drop: ReturnType<typeof useDropTarget>;
  depth?: number;
  lead?: ReactNode;
  trail?: ReactNode;
  draggableFolder?: string;
}) {
  return (
    <div
      {...drop.props}
      draggable={!!draggableFolder}
      onDragStart={
        draggableFolder
          ? (e) => {
              e.dataTransfer.setData(FOLDER_MIME, draggableFolder);
              e.dataTransfer.effectAllowed = 'move';
            }
          : undefined
      }
      className={cx(
        'group/row relative flex items-center rounded-lg pr-1 transition-colors',
        active ? 'bg-accent/12 text-fg' : 'text-muted hover:bg-surface-3 hover:text-fg',
        drop.over && 'bg-accent/20 ring-1 ring-accent/60',
      )}
      style={{ paddingLeft: 4 + depth * 14 }}
    >
      {lead ?? <span className="w-4 shrink-0" />}
      <button
        type="button"
        onClick={onClick}
        aria-current={active ? 'true' : undefined}
        className="flex min-w-0 flex-1 items-center gap-2 py-1.5 pl-1 text-left text-[0.86em]"
      >
        <span className={cx('shrink-0', active ? 'text-accent' : 'text-faint')}>{icon}</span>
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <span className="shrink-0 tabular-nums text-[0.86em] text-faint group-hover/row:opacity-0">
          {count || ''}
        </span>
      </button>
      {trail}
    </div>
  );
}

function Node({
  node,
  depth,
  view,
  onView,
  collapsed,
  toggle,
  editing,
  setEditing,
  menu,
  setMenu,
  newIn,
  newRow,
  actions,
}: {
  node: FolderNode;
  depth: number;
  view: FolderView;
  onView: (v: FolderView) => void;
  collapsed: Set<string>;
  toggle: (p: string) => void;
  editing: Editing;
  setEditing: (e: Editing) => void;
  menu: string | null;
  setMenu: (m: string | null) => void;
  newIn: (parent: string) => void;
  newRow: (parent: string, depth: number) => ReactNode;
  actions: FolderActions;
}) {
  const drop = useDropTarget(node.path, actions);
  const open = !collapsed.has(node.path);
  const active = view === node.path;
  const hasKids = node.children.length > 0 || (editing?.kind === 'new' && editing.parent === node.path);

  if (editing?.kind === 'rename' && editing.folder === node.path) {
    return (
      <li className="flex items-center gap-1.5 py-0.5" style={{ paddingLeft: 8 + depth * 14 + 16 }}>
        <Folder className="size-4 shrink-0 text-accent" />
        <NameInput
          initial={node.name}
          placeholder="Rename folder"
          onDone={(name) => {
            setEditing(null);
            if (name && name !== node.name) actions.rename(node.path, name);
          }}
        />
      </li>
    );
  }

  return (
    <li>
      <Row
        depth={depth}
        drop={drop}
        draggableFolder={node.path}
        active={active}
        onClick={() => onView(node.path)}
        icon={active || (open && hasKids) ? <FolderOpen className="size-4" /> : <Folder className="size-4" />}
        label={node.name}
        count={node.count}
        lead={
          hasKids ? (
            <button
              type="button"
              aria-label={open ? `Collapse ${node.name}` : `Expand ${node.name}`}
              aria-expanded={open}
              onClick={() => toggle(node.path)}
              className="grid size-4 shrink-0 place-items-center rounded text-faint hover:text-fg"
            >
              <ChevronRight className={cx('size-3.5 transition-transform', open && 'rotate-90')} />
            </button>
          ) : undefined
        }
        trail={
          <div className="relative">
            <button
              type="button"
              aria-label={`Folder actions: ${node.name}`}
              aria-haspopup="menu"
              onClick={() => setMenu(menu === node.path ? null : node.path)}
              className={cx(
                'grid size-6 place-items-center rounded-md text-faint hover:bg-surface-2 hover:text-fg',
                menu === node.path
                  ? 'opacity-100'
                  : 'opacity-0 focus:opacity-100 group-hover/row:opacity-100',
              )}
            >
              <MoreHorizontal className="size-4" />
            </button>
            {menu === node.path && (
              <div
                role="menu"
                aria-label={`${node.name} folder`}
                onMouseLeave={() => setMenu(null)}
                className="absolute right-0 top-full z-40 mt-1 w-44 rounded-xl border border-line-strong bg-elevated p-1 shadow-panel"
              >
                <MenuButton icon={<FolderPlus className="size-3.5" />} onClick={() => newIn(node.path)}>
                  New subfolder
                </MenuButton>
                <MenuButton
                  icon={<Pencil className="size-3.5" />}
                  onClick={() => (setMenu(null), setEditing({ kind: 'rename', folder: node.path }))}
                >
                  Rename
                </MenuButton>
                <MenuButton
                  icon={<Trash2 className="size-3.5" />}
                  danger
                  onClick={() => (setMenu(null), actions.remove(node.path))}
                >
                  Remove folder
                </MenuButton>
              </div>
            )}
          </div>
        }
      />
      {open && hasKids && (
        <ul className="space-y-0.5">
          {node.children.map((c) => (
            <Node
              key={c.path}
              node={c}
              depth={depth + 1}
              view={view}
              onView={onView}
              collapsed={collapsed}
              toggle={toggle}
              editing={editing}
              setEditing={setEditing}
              menu={menu}
              setMenu={setMenu}
              newIn={newIn}
              newRow={newRow}
              actions={actions}
            />
          ))}
          {newRow(node.path, depth + 1)}
        </ul>
      )}
    </li>
  );
}

function MenuButton({
  icon,
  children,
  onClick,
  danger,
}: {
  icon: ReactNode;
  children: ReactNode;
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

// ---------------------------------------------------------------- breadcrumb & folder cards

export function Breadcrumb({
  view,
  onView,
  drop,
}: {
  view: FolderView;
  onView: (v: FolderView) => void;
  drop: DropHandlers;
}) {
  const parts = view ? view.split('/') : [];
  return (
    <ol aria-label="Folder path" className="flex min-w-0 flex-wrap items-center gap-1 text-[0.9em]">
      <Crumb
        label="All shortcuts"
        target=""
        active={view === null}
        onClick={() => onView(null)}
        drop={drop}
      />
      {view === '' && (
        <>
          <ChevronRight className="size-3.5 text-faint" />
          <li className="font-medium text-fg">Not in a folder</li>
        </>
      )}
      {parts.map((p, i) => {
        const path = parts.slice(0, i + 1).join('/');
        return (
          <li key={path} className="flex items-center gap-1">
            <ChevronRight className="size-3.5 text-faint" />
            <Crumb
              label={p}
              target={path}
              active={i === parts.length - 1}
              onClick={() => onView(path)}
              drop={drop}
              bare
            />
          </li>
        );
      })}
    </ol>
  );
}

function Crumb({
  label,
  target,
  active,
  onClick,
  drop,
  bare,
}: {
  label: string;
  target: string;
  active: boolean;
  onClick: () => void;
  drop: DropHandlers;
  bare?: boolean;
}) {
  const d = useDropTarget(target, drop);
  const btn = (
    <button
      type="button"
      {...d.props}
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      className={cx(
        'rounded-md px-1.5 py-0.5',
        active ? 'font-medium text-fg' : 'text-muted hover:bg-surface-3 hover:text-fg',
        d.over && 'bg-accent/20 ring-1 ring-accent/60',
      )}
    >
      {label}
    </button>
  );
  return bare ? btn : <li>{btn}</li>;
}

export function FolderCard({
  node,
  onOpen,
  drop,
}: {
  node: FolderNode;
  onOpen: () => void;
  drop: DropHandlers;
}) {
  const d = useDropTarget(node.path, drop);
  const subs = node.children.length;
  return (
    <button
      type="button"
      {...d.props}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(FOLDER_MIME, node.path);
        e.dataTransfer.effectAllowed = 'move';
      }}
      onClick={onOpen}
      aria-label={`Open folder ${node.name}`}
      className={cx(
        'panel panel-hover flex items-center gap-3 rounded-2xl px-4 py-3 text-left',
        d.over && 'border-accent/60 bg-accent/10',
      )}
    >
      <span className="icon-tile size-9 shrink-0" style={{ ['--tile' as string]: 'var(--accent)' }}>
        <Folder className="size-4.5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium text-fg">{node.name}</span>
        <span className="block text-[0.76em] text-faint">
          {node.count} shortcut{node.count === 1 ? '' : 's'}
          {subs ? ` · ${subs} folder${subs === 1 ? '' : 's'}` : ''}
        </span>
      </span>
      <ChevronRight className="size-4 text-faint" />
    </button>
  );
}

export function FolderHeading({
  folder,
  count,
  onOpen,
}: {
  folder: string;
  count: number;
  onOpen?: () => void;
}) {
  return (
    <h3 className="mb-2 flex items-center gap-2 text-[0.8em] font-semibold text-muted">
      {folder ? <Folder className="size-3.5 text-faint" /> : <Inbox className="size-3.5 text-faint" />}
      {onOpen ? (
        <button type="button" onClick={onOpen} className="hover:text-fg hover:underline">
          {folder ? folder.split('/').join(' › ') : 'Not in a folder'}
        </button>
      ) : (
        <span>{folder ? folder.split('/').join(' › ') : 'Not in a folder'}</span>
      )}
      <span className="font-normal tabular-nums text-faint">{count}</span>
    </h3>
  );
}

export { folderName };
