import { skillCommand, skillDisplayName } from '@shared/engineering';
import { useCallback, useEffect, useState } from 'react';
import { ai } from '../lib/assistant';
import { Plus, ShieldAlert, Sparkles } from 'lucide-react';
import type { SkillDetail, SkillSummary } from '@shared/types';
import { useApp } from '../state/store';
import { call, errorInfo } from '../lib/api';
import { timeAgo } from '../lib/format';
import { Badge, Button, cx, EmptyState, Input, Modal, PageHeader, Spinner, Toggle } from '../components/ui';
import { Markdown } from '../components/Markdown';

const TEMPLATE = `---
name: My Skill
description: What this skill accomplishes.
when_to_use: The kind of request that should trigger it.
inputs: [input one, input two]
tools: [read_file, search_files]
permissions: [fs.read]
outputs: [what it produces]
validation: [how to verify the result]
---

## Workflow
1. First step.
2. Second step.
`;

export function SkillsScreen() {
  const { toast } = useApp();
  const [skills, setSkills] = useState<SkillSummary[] | null>(null);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<SkillDetail | null>(null);
  const [editor, setEditor] = useState<{ id?: string; body: string } | null>(null);
  const [reviewing, setReviewing] = useState<SkillSummary | null>(null);

  const load = useCallback(async () => setSkills(await call('skills:list', { search: search || undefined })), [search]);
  useEffect(() => {
    const t = setTimeout(() => void load(), 150);
    return () => clearTimeout(t);
  }, [load]);
  useEffect(() => {
    if (selected) void call('skills:get', { id: selected }).then(setDetail);
  }, [selected]);

  const setEnabled = async (s: SkillSummary, enabled: boolean) => {
    try {
      await call('skills:setEnabled', { id: s.id, enabled });
      await load();
      if (selected === s.id) setDetail(await call('skills:get', { id: s.id }));
    } catch (e) {
      toast(errorInfo(e).message, 'error');
    }
  };

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="Skills"
        subtitle="Reusable workflows in brain/skills/<id>/SKILL.md. Skills are instructions, not trusted code — permissions still apply."
        actions={
          <Button size="sm" variant="primary" icon={<Plus className="size-3.5" />} onClick={() => setEditor({ body: TEMPLATE })}>
            New skill
          </Button>
        }
      />
      <div className="flex min-h-0 flex-1">
        <div className="w-96 shrink-0 overflow-y-auto border-r border-line">
          <div className="p-3">
            <Input placeholder="Search skills" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search skills" />
          </div>
          {!skills ? (
            <div className="p-4"><Spinner /></div>
          ) : skills.length === 0 ? (
            <EmptyState title="No skills match" />
          ) : (
            skills.map((s) => (
              <button type="button" key={s.id} onClick={() => setSelected(s.id)} className={cx('w-full border-b border-line px-4 py-3 text-left hover:bg-surface-2', selected === s.id && 'bg-surface-2')}>
                <div className="flex items-center gap-2">
                  <Sparkles className={cx('size-3.5', s.enabled ? 'text-accent' : 'text-faint')} />
                  <span className="min-w-0 flex-1 truncate font-medium text-fg">{skillDisplayName(s.id, s.name, ai())}</span>
                  {s.builtIn && <Badge>built-in</Badge>}
                  {!s.enabled && <Badge tone={s.requiresReview ? 'warning' : 'neutral'}>{s.requiresReview ? 'needs review' : 'disabled'}</Badge>}
                </div>
                <p className="mt-1 line-clamp-2 text-[0.82em] text-muted">{s.description}</p>
                <p className="mt-1 text-[0.74em] text-faint">{s.runCount ? `${s.runCount} runs · ${s.failureCount} failed · last ${timeAgo(s.lastRunAt)}` : 'never run'}</p>
              </button>
            ))
          )}
        </div>
        <div className="min-w-0 flex-1 overflow-y-auto p-8">
          {!detail ? (
            <EmptyState icon={<Sparkles className="size-5" />} title="Select a skill">{ai()} suggests matching skills automatically and loads one with load_skill when your request fits.</EmptyState>
          ) : (
            <div className="mx-auto max-w-3xl space-y-4">
              <div className="flex items-start gap-4">
                <div className="min-w-0 flex-1">
                  <h2 className="text-[1.25em] font-semibold text-fg">{skillDisplayName(detail.id, detail.name, ai())}</h2>
                  {detail.id.startsWith('friday-') && <p className="font-mono text-[0.82em] text-accent">{skillCommand(detail.id, ai())}</p>}
                  <p className="mt-1 text-muted">{detail.description}</p>
                  <p className="mt-2 text-[0.84em] text-faint"><span className="text-muted">When:</span> {detail.whenToUse}</p>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {detail.permissions.map((p) => <Badge key={p} tone={['terminal', 'deps', 'network', 'git.write'].includes(p) ? 'warning' : 'neutral'}>{p}</Badge>)}
                  </div>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-2">
                  <Toggle label="Enabled" checked={detail.enabled} onChange={(v) => (v && detail.requiresReview ? setReviewing(detail) : void setEnabled(detail, v))} />
                  <Button size="sm" onClick={() => setEditor({ id: detail.id, body: detail.body })}>Edit SKILL.md</Button>
                </div>
              </div>
              {detail.requiresReview && !detail.enabled && (
                <div className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/[0.06] p-3 text-[0.86em] text-muted">
                  <ShieldAlert className="mt-0.5 size-4 text-warning" />
                  This skill requests elevated permissions or ships additional files. Review it before enabling. Enabling records your approval of the current content; any later change requires review again.
                </div>
              )}
              <div className="rounded-xl border border-line bg-surface p-5">
                <Markdown text={detail.body.replace(/^---[\s\S]*?---\n/, '')} />
              </div>
              <p className="font-mono text-[0.76em] text-faint">{detail.path}</p>
            </div>
          )}
        </div>
      </div>

      <Modal
        open={!!editor}
        wide
        onClose={() => setEditor(null)}
        title={editor?.id ? `Edit ${editor.id}` : 'New skill'}
        footer={
          <>
            <Button onClick={() => setEditor(null)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={async () => {
                try {
                  const s = await call('skills:save', { id: editor!.id, body: editor!.body });
                  setEditor(null);
                  await load();
                  setSelected(s.id);
                  setDetail(s);
                  toast('Skill saved', 'success');
                } catch (e) {
                  toast(errorInfo(e).message, 'error');
                }
              }}
            >
              Save
            </Button>
          </>
        }
      >
        <textarea value={editor?.body ?? ''} onChange={(e) => setEditor(editor && { ...editor, body: e.target.value })} className="h-[55vh] w-full resize-none rounded-lg border border-line bg-bg p-4 font-mono text-[0.84em] leading-relaxed text-fg focus:border-accent focus:outline-none" aria-label="SKILL.md" />
      </Modal>

      <Modal
        open={!!reviewing}
        onClose={() => setReviewing(null)}
        title="Enable reviewed skill?"
        footer={
          <>
            <Button onClick={() => setReviewing(null)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={async () => {
                await setEnabled(reviewing!, true);
                setReviewing(null);
              }}
            >
              I reviewed it — enable
            </Button>
          </>
        }
      >
        <p className="text-muted">“{reviewing?.name}” requests: {reviewing?.permissions.join(', ') || 'no declared permissions'}. {ai()} still asks before each risky action the skill leads to.</p>
      </Modal>
    </div>
  );
}
