import { useCallback, useEffect, useState } from 'react';
import { ai } from '../lib/assistant';
import { Boxes, FolderOpen, FolderPlus, MessageSquarePlus, RefreshCw, Trash2 } from 'lucide-react';
import type { Project, ProjectDetail } from '@shared/types';
import { useApp } from '../state/store';
import { call, errorInfo } from '../lib/api';
import { taskTone, TASK_STATUS_LABEL, timeAgo } from '../lib/format';
import { Badge, Button, Card, cx, EmptyState, Field, Input, Modal, PageHeader, Spinner, Textarea } from '../components/ui';
import { Markdown } from '../components/Markdown';
import { pickFolder } from '../components/FolderPicker';

export function ProjectsScreen({ projectId }: { projectId?: string }) {
  const { navigate, toast } = useApp();
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => setProjects(await call('projects:list')), []);
  useEffect(() => {
    void load();
  }, [load]);

  const addExisting = async () => {
    setAdding(true);
    try {
      const dir = await pickFolder({ title: 'Add an existing project' });
      if (!dir) return;
      const p = await call('projects:add', { path: dir });
      toast(`Added ${p.name} (${p.fileCount} files indexed)`, 'success');
      await load();
      navigate({ name: 'projects', projectId: p.id });
    } catch (e) {
      toast(errorInfo(e).message, 'error');
    } finally {
      setAdding(false);
    }
  };

  return (
    <div className="flex h-full flex-col">
      <PageHeader title="Projects" subtitle={`Projects ${ai()} created or that you added. Adding a project authorizes ${ai()} to work in that directory.`} actions={<Button variant="primary" size="sm" icon={<FolderPlus className="size-3.5" />} loading={adding} onClick={() => void addExisting()}>Add existing project</Button>} />
      <div className="flex min-h-0 flex-1">
        <div className="w-80 shrink-0 overflow-y-auto border-r border-line p-3">
          {!projects ? (
            <Spinner />
          ) : projects.length === 0 ? (
            <EmptyState icon={<Boxes className="size-5" />} title="No projects">Add an existing repository, or ask {ai()} to create a new one in the workspace.</EmptyState>
          ) : (
            projects.map((p) => (
              <button type="button" key={p.id} onClick={() => navigate({ name: 'projects', projectId: p.id })} className={cx('mb-1 w-full rounded-lg px-3 py-2.5 text-left', p.id === projectId ? 'bg-surface-3' : 'hover:bg-surface-2')}>
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate font-medium text-fg">{p.name}</span>
                  {p.createdByFriday && <Badge tone="accent">by {ai()}</Badge>}
                  {p.status === 'archived' && <Badge>archived</Badge>}
                </div>
                <p className="mt-0.5 truncate text-[0.78em] text-faint">{p.technologies.join(' · ') || 'technologies unknown'}</p>
                <p className="text-[0.74em] text-faint">active {timeAgo(p.lastActivityAt ?? p.updatedAt)}</p>
              </button>
            ))
          )}
        </div>
        <div className="min-w-0 flex-1 overflow-y-auto">{projectId ? <ProjectDetailView id={projectId} onChanged={load} /> : <EmptyState title="Select a project" />}</div>
      </div>
    </div>
  );
}

function ProjectDetailView({ id, onChanged }: { id: string; onChanged: () => Promise<void> }) {
  const { navigate, toast, newConversation, loadMessages } = useApp();
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ name: '', description: '', build: '', test: '', excludes: '' });
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const load = useCallback(async () => {
    try {
      setDetail(await call('projects:get', { id }));
    } catch (e) {
      toast(errorInfo(e).message, 'error');
    }
  }, [id, toast]);
  useEffect(() => {
    void load();
  }, [load]);

  if (!detail) return <div className="p-8"><Spinner /></div>;
  const p = detail.project;

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-8">
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <h2 className="text-[1.3em] font-semibold text-fg">{p.name}</h2>
          <p className="mt-0.5 truncate font-mono text-[0.82em] text-faint">{p.path}</p>
          {p.description && <p className="mt-2 text-muted">{p.description}</p>}
          <div className="mt-3 flex flex-wrap gap-1.5">
            {p.technologies.map((t) => (
              <Badge key={t} tone="accent">{t}</Badge>
            ))}
          </div>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button size="sm" variant="primary" icon={<MessageSquarePlus className="size-3.5" />} onClick={() => void newConversation(p.id)}>
            Chat about project
          </Button>
          <Button size="sm" icon={<FolderOpen className="size-3.5" />} onClick={() => void call('app:openPath', { path: p.path })}>
            Open in Finder
          </Button>
          <Button
            size="sm"
            icon={<RefreshCw className="size-3.5" />}
            loading={busy}
            onClick={async () => {
              setBusy(true);
              try {
                const r = await call('projects:reindex', { id: p.id });
                toast(`Indexed ${r.fileCount} files`, 'success');
                await load();
              } finally {
                setBusy(false);
              }
            }}
          >
            Refresh index
          </Button>
          <Button
            size="sm"
            onClick={() => {
              setForm({ name: p.name, description: p.description, build: p.buildCommands.join('\n'), test: p.testCommands.join('\n'), excludes: p.excludes.join('\n') });
              setEditing(true);
            }}
          >
            Edit
          </Button>
          <Button size="sm" variant="ghost" icon={<Trash2 className="size-3.5" />} onClick={() => setConfirmRemove(true)}>
            Remove
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-4">
        <Card title="Build commands">{p.buildCommands.length ? <ul className="space-y-1 font-mono text-[0.84em] text-fg">{p.buildCommands.map((c) => <li key={c}>{c}</li>)}</ul> : <p className="text-[0.88em] text-faint">None detected</p>}</Card>
        <Card title="Test commands">{p.testCommands.length ? <ul className="space-y-1 font-mono text-[0.84em] text-fg">{p.testCommands.map((c) => <li key={c}>{c}</li>)}</ul> : <p className="text-[0.88em] text-faint">None detected</p>}</Card>
        <Card title="Index">
          <p className="text-[0.88em] text-muted">{p.fileCount} files · indexed {timeAgo(p.indexedAt)}</p>
          <p className="mt-1 text-[0.8em] text-faint">Respects .gitignore; skips dependencies, build output and binaries. File contents stay on disk.</p>
          {detail.knownIssues.length > 0 && <p className="mt-2 text-[0.84em] text-warning">{detail.knownIssues.length} known issue(s)</p>}
        </Card>
      </div>

      <Card title="Project knowledge" actions={<span className="font-mono text-[0.76em] text-faint">brain/{detail.knowledgePath}</span>}>
        <Markdown text={detail.knowledge.replace(/<!--\s*mem:[A-Za-z0-9]+\s*-->/g, '')} />
      </Card>

      <div className="grid grid-cols-2 gap-4">
        <Card title="Related conversations">
          {detail.conversations.length === 0 ? (
            <p className="text-[0.88em] text-faint">None yet.</p>
          ) : (
            <ul className="space-y-1">
              {detail.conversations.map((c) => (
                <li key={c.id}>
                  <button type="button" className="w-full truncate text-left text-[0.88em] text-fg hover:text-accent" onClick={() => (navigate({ name: 'chat', conversationId: c.id }), void loadMessages(c.id))}>
                    {c.title}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="Tasks">
          {detail.tasks.length === 0 ? (
            <p className="text-[0.88em] text-faint">None yet.</p>
          ) : (
            <ul className="space-y-1">
              {detail.tasks.map((t) => (
                <li key={t.id} className="flex items-center gap-2">
                  <button type="button" className="min-w-0 flex-1 truncate text-left text-[0.88em] text-fg hover:text-accent" onClick={() => navigate({ name: 'tasks', taskId: t.id })}>
                    {t.title}
                  </button>
                  <Badge tone={taskTone(t.status)}>{TASK_STATUS_LABEL[t.status]}</Badge>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Modal
        open={editing}
        onClose={() => setEditing(false)}
        title="Edit project"
        footer={
          <>
            <Button onClick={() => setEditing(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={async () => {
                const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);
                await call('projects:update', { id: p.id, patch: { name: form.name, description: form.description, buildCommands: lines(form.build), testCommands: lines(form.test), excludes: lines(form.excludes) } });
                setEditing(false);
                await load();
                await onChanged();
              }}
            >
              Save
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Name"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Description"><Textarea rows={2} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></Field>
          <Field label="Build commands" hint="One per line"><Textarea rows={3} className="font-mono text-[0.86em]" value={form.build} onChange={(e) => setForm({ ...form, build: e.target.value })} /></Field>
          <Field label="Test commands" hint="One per line"><Textarea rows={3} className="font-mono text-[0.86em]" value={form.test} onChange={(e) => setForm({ ...form, test: e.target.value })} /></Field>
          <Field label="Excluded names" hint="Directory or file names never indexed or searched (in addition to global exclusions)"><Textarea rows={2} className="font-mono text-[0.86em]" value={form.excludes} onChange={(e) => setForm({ ...form, excludes: e.target.value })} /></Field>
        </div>
      </Modal>
      <Modal
        open={confirmRemove}
        onClose={() => setConfirmRemove(false)}
        title="Remove project from FRIDAY?"
        footer={
          <>
            <Button onClick={() => setConfirmRemove(false)}>Cancel</Button>
            <Button
              variant="danger"
              onClick={async () => {
                await call('projects:remove', { id: p.id });
                setConfirmRemove(false);
                await onChanged();
                navigate({ name: 'projects' });
              }}
            >
              Remove
            </Button>
          </>
        }
      >
        <p className="text-muted">{ai()} will stop tracking this project and lose access to its directory. Files on disk and the project knowledge Markdown file are not deleted.</p>
      </Modal>
    </div>
  );
}
