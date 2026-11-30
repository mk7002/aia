import { ConnectorsSection } from '../components/ConnectorsSection';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ACCENT_PRESETS, ACCENT_SUGGESTIONS, accentPalette, normalizeHex } from '@shared/accent';
import { applyAppearance } from '../lib/appearance';
import { ai } from '../lib/assistant';
import { CheckCircle2, FolderOpen, KeyRound, Plus, Trash2, XCircle } from 'lucide-react';
import type {
  CommandRule,
  DataFolderInfo,
  DeepPartial,
  PermissionMode,
  Settings,
  ToolchainInfo,
} from '@shared/types';
import { useApp } from '../state/store';
import { call, errorInfo } from '../lib/api';
import { timeAgo } from '../lib/format';
import {
  Badge,
  Button,
  Card,
  cx,
  Field,
  Input,
  Modal,
  PageHeader,
  Select,
  Spinner,
  Toggle,
} from '../components/ui';
import { pickFolder } from '../components/FolderPicker';

const SECTIONS = [
  { id: 'ai', label: 'AI' },
  { id: 'memory', label: 'Memory' },
  { id: 'workspace', label: 'Workspace' },
  { id: 'permissions', label: 'Permissions' },
  { id: 'connectors', label: 'Connectors' },
  { id: 'experience', label: 'Experience' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'application', label: 'Application' },
];

function NumberField({
  label,
  hint,
  value,
  onCommit,
  min,
  max,
  step = 1,
  scale = 1,
  suffix,
}: {
  label: string;
  hint?: ReactNode;
  value: number;
  onCommit: (v: number) => void;
  min: number;
  max: number;
  step?: number;
  scale?: number;
  suffix?: string;
}) {
  const [draft, setDraft] = useState(String(value / scale));
  useEffect(() => setDraft(String(value / scale)), [value, scale]);
  return (
    <Field label={label} hint={hint}>
      <div className="flex items-center gap-2">
        <Input
          type="number"
          min={min / scale}
          max={max / scale}
          step={step}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            const n = Number(draft);
            if (Number.isFinite(n) && n * scale >= min && n * scale <= max) onCommit(Math.round(n * scale));
            else setDraft(String(value / scale));
          }}
          className="w-40"
        />
        {suffix && <span className="text-[0.86em] text-muted">{suffix}</span>}
      </div>
    </Field>
  );
}

function ModeSelect({
  label,
  value,
  onChange,
  hint,
}: {
  label: string;
  value: PermissionMode;
  onChange: (v: PermissionMode) => void;
  hint?: string;
}) {
  return (
    <Field label={label} hint={hint}>
      <Select value={value} onChange={(e) => onChange(e.target.value as PermissionMode)}>
        <option value="allow">Allow (subject to autonomy level)</option>
        <option value="ask">Always ask</option>
        <option value="deny">Deny</option>
      </Select>
    </Field>
  );
}

export function SettingsScreen({ section }: { section?: string }) {
  const { settings, updateSettings, toast, navigate, info } = useApp();
  const active = section ?? 'ai';
  if (!settings) return <Spinner />;

  const save = async (patch: DeepPartial<Settings>) => {
    try {
      await updateSettings(patch);
    } catch (e) {
      toast(errorInfo(e).message + (errorInfo(e).details ? `: ${errorInfo(e).details}` : ''), 'error');
    }
  };

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="Settings"
        subtitle={`Changes are validated and saved immediately to ${info?.dataDir ?? '~/FRIDAY'}/config (no secrets are written there).`}
      />
      <div className="flex min-h-0 flex-1">
        <nav className="w-52 shrink-0 border-r border-line p-3" aria-label="Settings sections">
          {SECTIONS.map((s) => (
            <button
              type="button"
              key={s.id}
              onClick={() => navigate({ name: 'settings', section: s.id })}
              className={cx(
                'mb-0.5 w-full rounded-lg px-3 py-1.5 text-left text-[0.9em]',
                active === s.id ? 'bg-surface-3 text-fg' : 'text-muted hover:bg-surface-2',
              )}
            >
              {s.label}
            </button>
          ))}
        </nav>
        <div className="min-w-0 flex-1 overflow-y-auto p-8">
          <div className="mx-auto max-w-3xl space-y-6">
            {active === 'ai' && <AISection settings={settings} save={save} />}
            {active === 'memory' && <MemorySection settings={settings} save={save} />}
            {active === 'workspace' && <WorkspaceSection settings={settings} save={save} />}
            {active === 'permissions' && <PermissionsSection settings={settings} save={save} />}
            {active === 'connectors' && <ConnectorsSection />}
            {active === 'experience' && <ExperienceSection settings={settings} save={save} />}
            {active === 'appearance' && <AppearanceSection settings={settings} save={save} />}
            {active === 'application' && <ApplicationSection />}
          </div>
        </div>
      </div>
    </div>
  );
}

type SectionProps = { settings: Settings; save: (p: DeepPartial<Settings>) => Promise<void> };

function ConnectionChoice({ settings, save }: SectionProps) {
  const { setProvider } = useApp();
  const choose = async (p: Settings['ai']['provider']) => {
    if (p === settings.ai.provider) return;
    await save({ ai: { provider: p } });
    setProvider(await call('provider:refreshStatus'));
  };
  const option = (id: Settings['ai']['provider'], title: string, body: string) => (
    <button
      type="button"
      role="radio"
      aria-checked={settings.ai.provider === id}
      onClick={() => void choose(id)}
      className={cx(
        'flex-1 rounded-xl border p-4 text-left transition-colors',
        settings.ai.provider === id ? 'border-accent soft-accent' : 'border-line hover:border-line-strong',
      )}
    >
      <span className="block font-medium text-fg">{title}</span>
      <span className="mt-1 block text-[0.84em] text-muted">{body}</span>
    </button>
  );
  return (
    <Card title={`How ${ai()} connects to Claude`}>
      <div className="flex gap-3" role="radiogroup" aria-label="AI provider">
        {option(
          'claude-code',
          'Claude subscription (via Claude Code)',
          'Use your Claude Pro/Max plan through the Claude Code app installed on this Mac. No API key. Counts toward your plan’s usage limits.',
        )}
        {option(
          'anthropic',
          'Anthropic API key',
          'Pay-as-you-go API billing from console.anthropic.com. Separate from a Claude subscription. Full control over model and limits.',
        )}
      </div>
    </Card>
  );
}

function ClaudeCodeSection({ settings, save }: SectionProps) {
  const { provider, setProvider, toast } = useApp();
  const [busy, setBusy] = useState<string | null>(null);
  const cc = provider?.claudeCode;
  const act = async (name: string, fn: () => Promise<void>) => {
    setBusy(name);
    try {
      await fn();
    } catch (e) {
      toast(errorInfo(e).message, 'error');
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      <Card
        title="Claude Code"
        actions={
          <Button
            size="sm"
            loading={busy === 'refresh'}
            onClick={() => act('refresh', async () => setProvider(await call('provider:refreshStatus')))}
          >
            Check again
          </Button>
        }
      >
        {!cc ? (
          <Spinner />
        ) : (
          <div className="space-y-3 text-[0.9em]">
            <div className="flex items-center gap-2">
              {cc.found && cc.loggedIn ? (
                <CheckCircle2 className="size-4 text-success" />
              ) : (
                <XCircle className="size-4 text-warning" />
              )}
              <span className="text-fg">{cc.message}</span>
            </div>
            {cc.found && (
              <dl className="grid grid-cols-[120px_1fr] gap-y-1 text-[0.92em]">
                <dt className="text-muted">Executable</dt>
                <dd className="font-mono text-fg">{cc.path}</dd>
                <dt className="text-muted">Version</dt>
                <dd className="text-fg">{cc.version ?? 'unknown'}</dd>
              </dl>
            )}
            {!cc.found && (
              <ol className="list-decimal space-y-1 pl-5 text-muted">
                <li>
                  Install Claude Code (instructions at claude.com/claude-code), for example with its native
                  installer or Homebrew.
                </li>
                <li>
                  Open Terminal, run <span className="font-mono text-fg">claude</span>, and sign in with your
                  Claude Pro/Max account.
                </li>
                <li>
                  Come back here and click <span className="text-fg">Check again</span>. FRIDAY looks on your
                  login shell’s PATH and in ~/.claude/local, ~/.local/bin, /opt/homebrew/bin and
                  /usr/local/bin.
                </li>
              </ol>
            )}
            {cc.found && !cc.loggedIn && (
              <p className="text-muted">
                Run <span className="font-mono text-fg">claude</span> in Terminal and sign in (/login), then
                click Check again.
              </p>
            )}
            <div className="flex items-center gap-3 border-t border-line pt-3">
              <Button
                disabled={!provider?.configured}
                loading={busy === 'test'}
                onClick={() => act('test', async () => setProvider(await call('provider:test')))}
              >
                Test connection
              </Button>
              {provider?.lastCheck ? (
                <span
                  className={cx(
                    'flex items-center gap-1.5 text-[0.86em]',
                    provider.lastCheck.ok ? 'text-success' : 'text-danger',
                  )}
                >
                  {provider.lastCheck.ok ? (
                    <CheckCircle2 className="size-4" />
                  ) : (
                    <XCircle className="size-4" />
                  )}
                  {provider.lastCheck.message}{' '}
                  <span className="text-faint">({timeAgo(provider.lastCheck.at)})</span>
                </span>
              ) : (
                <span className="text-[0.86em] text-faint">Sends one tiny prompt (a little plan usage).</span>
              )}
            </div>
          </div>
        )}
      </Card>
      <Card title="Model and behaviour">
        <div className="space-y-4">
          <Field
            label="Model"
            hint="Aliases resolve to the latest model your plan allows. “Account default” lets Claude Code decide."
          >
            <Select
              value={settings.ai.claudeCodeModel}
              onChange={(e) => void save({ ai: { claudeCodeModel: e.target.value } })}
            >
              <option value="">Account default</option>
              <option value="sonnet">Sonnet (latest)</option>
              <option value="opus">Opus (latest)</option>
              <option value="haiku">Haiku (latest)</option>
            </Select>
          </Field>
          <Field label="Effort" hint="Lower effort uses less of your plan’s usage per task.">
            <Select
              value={settings.ai.effort}
              onChange={(e) => void save({ ai: { effort: e.target.value as Settings['ai']['effort'] } })}
            >
              {['low', 'medium', 'high', 'xhigh', 'max'].map((e) => (
                <option key={e} value={e}>
                  {e}
                </option>
              ))}
            </Select>
          </Field>
          <Toggle
            label="Web research (Claude Code WebSearch & WebFetch)"
            description={`Lets ${ai()} search and fetch web pages through Claude Code. Off means ${ai()} has no internet access. Fetched pages are treated as untrusted.`}
            checked={settings.ai.webResearch}
            onChange={(v) => void save({ ai: { webResearch: v } })}
          />
          <div className="rounded-lg border border-line bg-surface-2 p-3 text-[0.84em] text-muted">
            <p className="mb-1 font-medium text-fg">How this works</p>
            <ul className="list-disc space-y-0.5 pl-5">
              <li>
                {ai()} runs <span className="font-mono">claude -p</span> with all of Claude Code’s own tools
                switched off. Its only tools are {ai()}’s, through a private connection on this Mac protected
                by a one-time token.
              </li>
              <li>Every action still goes through {ai()}’s permission checks, approvals and activity log.</li>
              <li>
                Your API key (if any) is never passed to Claude Code, so usage counts against your
                subscription.
              </li>
              <li>Plans have usage limits shared with claude.ai; long build/fix loops can reach them.</li>
            </ul>
          </div>
        </div>
      </Card>
    </>
  );
}

function AISection(props: SectionProps) {
  return (
    <>
      <ConnectionChoice {...props} />
      {props.settings.ai.provider === 'claude-code' ? (
        <ClaudeCodeSection {...props} />
      ) : (
        <ApiKeySection {...props} />
      )}
    </>
  );
}

function ApiKeySection({ settings, save }: SectionProps) {
  const { provider, setProvider, toast } = useApp();
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [models, setModels] = useState<Array<{ id: string; displayName: string }> | null>(null);
  const [model, setModel] = useState(settings.ai.model);
  useEffect(() => setModel(settings.ai.model), [settings.ai.model]);

  const act = async (name: string, fn: () => Promise<void>) => {
    setBusy(name);
    try {
      await fn();
    } catch (e) {
      toast(errorInfo(e).message, 'error');
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <Card title="Anthropic API credentials">
        <div className="space-y-3">
          <div className="flex items-center gap-2 text-[0.9em]">
            <KeyRound className="size-4 text-faint" />
            {provider?.credentialSource === 'keychain' && (
              <span className="text-fg">
                An API key is stored in the macOS Keychain (Electron safeStorage).
              </span>
            )}
            {provider?.credentialSource === 'environment' && (
              <span className="text-fg">
                Using the ANTHROPIC_API_KEY environment variable. Store a key below to override it.
              </span>
            )}
            {provider?.credentialSource === 'none' && (
              <span className="text-warning">No API key configured.</span>
            )}
          </div>
          {!provider?.secureStorageAvailable && (
            <p className="text-[0.85em] text-warning">
              Secure storage is unavailable on this system. Set ANTHROPIC_API_KEY in the environment before
              launching FRIDAY instead.
            </p>
          )}
          <p className="text-[0.82em] text-muted">
            A Claude.ai Pro/Max subscription does not include API access. Create a key at
            console.anthropic.com. The key never leaves the main process, is never logged, and is not included
            in backups.
          </p>
          <div className="flex gap-2">
            <Input
              type="password"
              autoComplete="off"
              placeholder="sk-ant-…"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              aria-label="Anthropic API key"
            />
            <Button
              variant="primary"
              disabled={!key.trim() || !provider?.secureStorageAvailable}
              loading={busy === 'save'}
              onClick={() =>
                act('save', async () => {
                  setProvider(await call('provider:setApiKey', { apiKey: key }));
                  setKey('');
                  toast('API key saved securely. Test the connection to verify it.', 'success');
                })
              }
            >
              {provider?.credentialSource === 'keychain' ? 'Replace' : 'Save'}
            </Button>
            {provider?.credentialSource === 'keychain' && (
              <Button
                variant="danger"
                icon={<Trash2 className="size-3.5" />}
                loading={busy === 'remove'}
                onClick={() => act('remove', async () => setProvider(await call('provider:removeApiKey')))}
              >
                Remove
              </Button>
            )}
          </div>
          <div className="flex items-center gap-3 border-t border-line pt-3">
            <Button
              disabled={!provider?.configured}
              loading={busy === 'test'}
              onClick={() => act('test', async () => setProvider(await call('provider:test')))}
            >
              Test connection
            </Button>
            {provider?.lastCheck ? (
              <span
                className={cx(
                  'flex items-center gap-1.5 text-[0.86em]',
                  provider.lastCheck.ok ? 'text-success' : 'text-danger',
                )}
              >
                {provider.lastCheck.ok ? <CheckCircle2 className="size-4" /> : <XCircle className="size-4" />}
                {provider.lastCheck.message}{' '}
                <span className="text-faint">({timeAgo(provider.lastCheck.at)})</span>
              </span>
            ) : (
              <span className="text-[0.86em] text-faint">Not tested yet.</span>
            )}
          </div>
        </div>
      </Card>

      <Card title="Model">
        <div className="space-y-4">
          <Field label="Provider">
            <Select value="anthropic" disabled>
              <option value="anthropic">Anthropic (Claude API)</option>
            </Select>
          </Field>
          <Field
            label="Model identifier"
            hint="Validated against the API when you test the connection. Default: claude-opus-5-5."
          >
            <div className="flex gap-2">
              {models ? (
                <Select
                  value={model}
                  onChange={(e) => (setModel(e.target.value), void save({ ai: { model: e.target.value } }))}
                >
                  {!models.some((m) => m.id === model) && <option value={model}>{model}</option>}
                  {models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.displayName} ({m.id})
                    </option>
                  ))}
                </Select>
              ) : (
                <Input
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  onBlur={() => model !== settings.ai.model && void save({ ai: { model: model.trim() } })}
                  className="font-mono"
                />
              )}
              <Button
                disabled={!provider?.configured}
                loading={busy === 'models'}
                onClick={() => act('models', async () => setModels(await call('provider:listModels')))}
              >
                Load available models
              </Button>
            </div>
          </Field>
          <Field
            label="Effort"
            hint="How much reasoning Claude applies (adaptive thinking). Higher is more thorough and uses more tokens. Ignored by models without effort support."
          >
            <Select
              value={settings.ai.effort}
              onChange={(e) => void save({ ai: { effort: e.target.value as Settings['ai']['effort'] } })}
            >
              {['low', 'medium', 'high', 'xhigh', 'max'].map((e) => (
                <option key={e} value={e}>
                  {e}
                </option>
              ))}
            </Select>
          </Field>
          <div className="grid grid-cols-3 gap-4">
            <NumberField
              label="Max output tokens"
              value={settings.ai.maxOutputTokens}
              min={256}
              max={128000}
              onCommit={(v) => void save({ ai: { maxOutputTokens: v } })}
            />
            <NumberField
              label="Request timeout"
              value={settings.ai.requestTimeoutMs}
              min={10000}
              max={3600000}
              scale={1000}
              suffix="s"
              onCommit={(v) => void save({ ai: { requestTimeoutMs: v } })}
            />
            <NumberField
              label="Retry limit"
              hint="Bounded retries for 429/5xx/network errors"
              value={settings.ai.maxRetries}
              min={0}
              max={5}
              onCommit={(v) => void save({ ai: { maxRetries: v } })}
            />
          </div>
          <Toggle
            label="Refusal fallback"
            description="If Claude declines a request for safety reasons, let the API retry on a fallback model automatically (Anthropic server-side fallback; supported models only)."
            checked={settings.ai.refusalFallback}
            onChange={(v) => void save({ ai: { refusalFallback: v } })}
          />
          <Toggle
            label="Web research (Anthropic web search & fetch)"
            description={`Lets ${ai()} search the web through the Claude API. Billed per search by Anthropic. Fetched pages are treated as untrusted data. Off means ${ai()} has no internet access.`}
            checked={settings.ai.webResearch}
            onChange={(v) => void save({ ai: { webResearch: v } })}
          />
        </div>
      </Card>
    </>
  );
}

function MemorySection({ settings, save }: SectionProps) {
  return (
    <>
      <Card title="Memory behaviour">
        <Toggle
          label="Automatic memory updates"
          description={`Record task history in daily notes and allow ${ai()} to save project discoveries without asking. When off, every memory write requires approval.`}
          checked={settings.memory.autoSave}
          onChange={(v) => void save({ memory: { autoSave: v } })}
        />
        <div className="mt-4 grid grid-cols-3 gap-4">
          <NumberField
            label="Retrieved items per request"
            value={settings.memory.retrievalLimit}
            min={0}
            max={50}
            onCommit={(v) => void save({ memory: { retrievalLimit: v } })}
          />
          <NumberField
            label="Retrieval token budget"
            value={settings.memory.retrievalTokenBudget}
            min={0}
            max={50000}
            onCommit={(v) => void save({ memory: { retrievalTokenBudget: v } })}
          />
          <NumberField
            label="Conversation history"
            hint="Prior messages sent with each request"
            value={settings.memory.historyMessages}
            min={2}
            max={200}
            onCommit={(v) => void save({ memory: { historyMessages: v } })}
          />
        </div>
        <p className="mt-3 text-[0.82em] text-faint">
          Search uses SQLite FTS5 (BM25) over memories, daily notes, project knowledge and knowledge files.
          The retriever interface is replaceable for semantic search later.
        </p>
      </Card>
      <DataFolderCard />
    </>
  );
}

function DataFolderCard() {
  const { info, toast, navigate } = useApp();
  const [plan, setPlan] = useState<DataFolderInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const pick = async () => {
    const dir = await pickFolder({ title: 'Choose a folder for FRIDAY’s data' });
    if (!dir) return;
    try {
      setPlan(await call('data:inspectFolder', { path: dir }));
    } catch (e) {
      toast(errorInfo(e).message, 'error');
    }
  };
  const relocate = async (mode: 'copy' | 'switch') => {
    if (!plan) return;
    setBusy(true);
    try {
      const r = await call('data:relocate', { path: plan.chosen, mode });
      toast(
        `${r.copied ? 'Data copied and verified. ' : ''}FRIDAY is restarting with ${r.newDataDir}…`,
        'success',
      );
      setPlan(null);
    } catch (e) {
      toast(errorInfo(e).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title="Data folder">
      <p className="font-mono text-[0.88em] text-fg">{info?.dataDir}</p>
      <p className="mt-1 text-[0.82em] text-muted">
        Everything FRIDAY knows lives in this folder as plain files (Markdown memory, settings, the SQLite
        database, the workspace). It stays intact if the app crashes; you can copy it to another Mac at any
        time. Your API key and Claude Code login are not in it.
      </p>
      <div className="mt-3 flex gap-2">
        <Button
          icon={<FolderOpen className="size-3.5" />}
          onClick={() => info && void call('app:openPath', { path: info.dataDir })}
        >
          Show in Finder
        </Button>
        <Button onClick={() => void pick()}>Move or switch folder…</Button>
        <Button variant="ghost" onClick={() => navigate({ name: 'memory' })}>
          Backups →
        </Button>
      </div>
      <Modal
        open={!!plan}
        onClose={() => setPlan(null)}
        title={plan?.hasFridayData ? 'Use existing FRIDAY data?' : 'Move FRIDAY’s data?'}
        footer={
          <>
            <Button onClick={() => setPlan(null)}>Cancel</Button>
            {plan && !plan.problem && (
              <Button
                variant="primary"
                loading={busy}
                onClick={() => void relocate(plan.hasFridayData ? 'switch' : 'copy')}
              >
                {plan.hasFridayData ? 'Switch and restart' : 'Copy data and restart'}
              </Button>
            )}
          </>
        }
      >
        {plan && (
          <div className="space-y-3 text-[0.9em]">
            <p className="font-mono text-fg">{plan.proposedDataDir}</p>
            {plan.problem ? (
              <p className="text-danger">{plan.problem}</p>
            ) : plan.hasFridayData ? (
              <p className="text-muted">
                This folder already contains FRIDAY data (for example from another Mac or a disk). FRIDAY will
                restart using it. Your current folder is left untouched.
              </p>
            ) : (
              <p className="text-muted">
                FRIDAY will copy all of its data here, verify the copy (including a database integrity check),
                and restart using the new folder. The current folder is kept unchanged as a fallback — delete
                it yourself once you are happy.
              </p>
            )}
            {plan.cloudSynced && !plan.problem && (
              <p className="rounded-lg border border-warning/30 bg-warning/[0.06] p-2.5 text-warning">
                This folder is synced by a cloud service. Syncing can corrupt FRIDAY’s live database while it
                is open. Prefer a local folder, and use automatic backups to the cloud folder instead.
              </p>
            )}
          </div>
        )}
      </Modal>
    </Card>
  );
}

function WorkspaceSection({ settings, save }: SectionProps) {
  const { info, toast } = useApp();
  const [excluded, setExcluded] = useState(settings.workspace.excludedNames.join('\n'));
  const addDir = async () => {
    const dir = await pickFolder({ title: 'Authorize a directory for FRIDAY' });
    if (dir && !settings.workspace.authorizedDirectories.includes(dir))
      await save({
        workspace: { authorizedDirectories: [...settings.workspace.authorizedDirectories, dir] },
      });
  };
  return (
    <>
      <Card title="Default workspace">
        <p className="font-mono text-[0.88em] text-fg">
          {settings.workspace.defaultWorkspace || `${info?.dataDir}/workspace`}
        </p>
        <p className="mt-1 text-[0.82em] text-muted">
          New projects FRIDAY creates go here. FRIDAY’s own config, memory and database are always protected
          from file tools.
        </p>
        <div className="mt-3 flex gap-2">
          <Button
            onClick={async () => {
              const dir = await pickFolder({ title: 'Choose the default workspace' });
              if (dir)
                await save({ workspace: { defaultWorkspace: dir } }).then(() =>
                  toast('Workspace updated', 'success'),
                );
            }}
          >
            Change…
          </Button>
          {settings.workspace.defaultWorkspace && (
            <Button variant="ghost" onClick={() => void save({ workspace: { defaultWorkspace: '' } })}>
              Reset to default
            </Button>
          )}
        </div>
      </Card>
      <Card
        title="Authorized directories"
        actions={
          <Button size="sm" icon={<Plus className="size-3.5" />} onClick={() => void addDir()}>
            Add
          </Button>
        }
      >
        <p className="mb-3 text-[0.82em] text-muted">
          FRIDAY can only read or change files inside the workspace, these directories, and registered
          projects. Symbolic links that point outside are rejected. ~/.ssh, ~/.aws and Keychains are never
          accessible.
        </p>
        {settings.workspace.authorizedDirectories.length === 0 ? (
          <p className="text-[0.88em] text-faint">None besides the workspace and projects.</p>
        ) : (
          <ul className="space-y-1">
            {settings.workspace.authorizedDirectories.map((d) => (
              <li key={d} className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate font-mono text-[0.86em] text-fg">{d}</span>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    void save({
                      workspace: {
                        authorizedDirectories: settings.workspace.authorizedDirectories.filter(
                          (x) => x !== d,
                        ),
                      },
                    })
                  }
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card title="Indexing">
        <Field
          label="Excluded names"
          hint="Directory/file names skipped by indexing, search and listing (one per line). .gitignore rules are also respected."
        >
          <textarea
            value={excluded}
            onChange={(e) => setExcluded(e.target.value)}
            onBlur={() =>
              void save({
                workspace: {
                  excludedNames: excluded
                    .split('\n')
                    .map((s) => s.trim())
                    .filter(Boolean),
                },
              })
            }
            rows={6}
            className="w-full rounded-lg border border-line bg-surface-2 p-3 font-mono text-[0.84em] text-fg focus:border-accent focus:outline-none"
          />
        </Field>
        <div className="mt-4">
          <NumberField
            label="Maximum files indexed per project"
            value={settings.workspace.maxIndexedFiles}
            min={100}
            max={500000}
            onCommit={(v) => void save({ workspace: { maxIndexedFiles: v } })}
          />
        </div>
      </Card>
    </>
  );
}

function PermissionsSection({ settings, save }: SectionProps) {
  const p = settings.permissions;
  return (
    <>
      <Card title="Autonomy">
        <Field label="Autonomy level">
          <Select
            value={p.autonomy}
            onChange={(e) =>
              void save({ permissions: { autonomy: e.target.value as Settings['permissions']['autonomy'] } })
            }
          >
            <option value="cautious">Cautious — ask before any change or command</option>
            <option value="balanced">
              Balanced (default) — reads, workspace edits and safe dev commands run automatically
            </option>
            <option value="autonomous">Autonomous — also saves preferences without asking</option>
          </Select>
        </Field>
        <div className="mt-4 rounded-lg border border-line bg-surface-2 p-3 text-[0.84em] text-muted">
          <p className="mb-1 font-medium text-fg">Always enforced, at every level:</p>
          <ul className="list-disc space-y-0.5 pl-5">
            <li>Approval for deletions, destructive git operations, pushes and publishing</li>
            <li>
              Approval for overwriting files that existed before the task, and for sensitive files (.env,
              keys)
            </li>
            <li>Approval for changes to SOUL.md / AGENTS.md and for elevated user skills</li>
            <li>sudo, keychain access and system configuration commands are never run</li>
            <li>Unknown commands and shells require approval</li>
          </ul>
        </div>
      </Card>
      <Card title="Categories">
        <div className="grid grid-cols-2 gap-4">
          <ModeSelect
            label="File changes in authorized directories"
            value={p.fileWrite}
            onChange={(v) => void save({ permissions: { fileWrite: v } })}
          />
          <ModeSelect
            label="Running development commands"
            value={p.terminal}
            onChange={(v) => void save({ permissions: { terminal: v } })}
          />
          <ModeSelect
            label="Dependency installation"
            hint="npm/pnpm install, flutter pub get, pod install…"
            value={p.dependencyInstall}
            onChange={(v) => void save({ permissions: { dependencyInstall: v } })}
          />
          <ModeSelect
            label="Network access by commands"
            hint="git fetch/pull, downloads. Web research has its own switch under AI."
            value={p.externalAccess}
            onChange={(v) => void save({ permissions: { externalAccess: v } })}
          />
          <ModeSelect
            label="Git commits"
            hint="Pushes always require approval"
            value={p.gitWrite}
            onChange={(v) => void save({ permissions: { gitWrite: v } })}
          />
        </div>
      </Card>
      <AlwaysAllowedCard />
      <Card title="Agent limits">
        <div className="grid grid-cols-2 gap-4">
          <NumberField
            label="Max model iterations per request"
            value={settings.agent.maxIterations}
            min={1}
            max={200}
            onCommit={(v) => void save({ agent: { maxIterations: v } })}
          />
          <NumberField
            label="Task timeout"
            value={settings.agent.taskTimeoutMs}
            min={10000}
            max={86400000}
            scale={60000}
            suffix="min"
            onCommit={(v) => void save({ agent: { taskTimeoutMs: v } })}
          />
          <NumberField
            label="Command timeout"
            value={settings.agent.commandTimeoutMs}
            min={1000}
            max={14400000}
            scale={1000}
            suffix="s"
            onCommit={(v) => void save({ agent: { commandTimeoutMs: v } })}
          />
          <NumberField
            label="Identical-call retry limit"
            hint={`Stops ${ai()} repeating a failing command unchanged`}
            value={settings.agent.maxToolRetries}
            min={0}
            max={10}
            onCommit={(v) => void save({ agent: { maxToolRetries: v } })}
          />
        </div>
      </Card>
    </>
  );
}

/** Commands the user picked "Always allow" for on an approval card. */
function AlwaysAllowedCard() {
  const { toast } = useApp();
  const [rules, setRules] = useState<CommandRule[] | null>(null);
  useEffect(() => {
    void call('permissions:rules', {})
      .then(setRules)
      .catch(() => setRules([]));
  }, []);
  const remove = (id: string) =>
    call('permissions:rules', { remove: id })
      .then(setRules)
      .catch((e) => toast(errorInfo(e).message, 'error'));
  return (
    <Card title="Always allowed commands">
      {!rules?.length ? (
        <p className="text-[0.84em] text-muted">
          None yet. When {ai()} asks to run a command, press <span className="text-fg">Always allow</span> to
          stop being asked for it in that folder. Deleting, pushing and publishing always ask.
        </p>
      ) : (
        <ul className="divide-y divide-line" data-testid="always-allowed">
          {rules.map((r) => (
            <li key={r.id} className="flex items-center gap-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate font-mono text-[0.86em] text-fg">
                  {[r.program, ...r.args].join(' ')}
                  {r.exact ? '' : ' …'}
                </p>
                <p className="truncate text-[0.76em] text-faint">
                  in {r.folder.replace(/^\/Users\/[^/]+/, '~')} and subfolders
                </p>
              </div>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void remove(r.id)}
                aria-label={`Stop allowing ${r.program} ${r.args.join(' ')}`}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

const SHORTCUTS: Array<[string, string]> = [
  ['Alt+Space', '⌥ Space'],
  ['CommandOrControl+Shift+Space', '⌘ ⇧ Space'],
  ['CommandOrControl+Alt+F', '⌘ ⌥ F'],
  ['', 'Off'],
];

function ExperienceSection({ settings, save }: SectionProps) {
  const { toast, info } = useApp();
  const x = settings.experience;
  const [voices, setVoices] = useState<Array<{ name: string; locale: string }>>([]);
  const [addressAs, setAddressAs] = useState(x.addressAs);
  const name = info?.chip.name ?? 'FRIDAY';
  useEffect(() => {
    void call('voice:voices')
      .then(setVoices)
      .catch(() => setVoices([]));
  }, []);
  return (
    <>
      <Card title="Personal touch">
        <Field
          label="How should I address you?"
          hint={`Used in greetings: “Good evening${addressAs ? `, ${addressAs}` : ''}.”`}
        >
          <Input
            value={addressAs}
            placeholder="e.g. Milind, boss, sir"
            onChange={(e) => setAddressAs(e.target.value)}
            onBlur={() => addressAs !== x.addressAs && void save({ experience: { addressAs } })}
          />
        </Field>
      </Card>
      <Card title="Motion">
        <div className="flex gap-2" role="radiogroup" aria-label="Animations">
          {(
            [
              ['full', 'Full HUD', 'Ambient particles, transitions, animated core'],
              ['reduced', 'Reduced', 'State changes only, no ambient motion'],
              ['off', 'Off', 'No animation'],
            ] as const
          ).map(([id, title, body]) => (
            <button
              type="button"
              role="radio"
              aria-checked={x.animations === id}
              key={id}
              onClick={() => void save({ experience: { animations: id } })}
              className={cx(
                'flex-1 rounded-xl border p-3 text-left',
                x.animations === id ? 'border-accent soft-accent' : 'border-line hover:border-line-strong',
              )}
            >
              <span className="block text-[0.92em] font-medium text-fg">{title}</span>
              <span className="text-[0.8em] text-muted">{body}</span>
            </button>
          ))}
        </div>
        <p className="mt-2 text-[0.8em] text-faint">
          macOS “Reduce motion” (Accessibility) is always respected.
        </p>
        <div className="mt-3">
          <Toggle
            label="Boot sequence"
            description="Show the chip start-up sequence once per session and when loading another chip."
            checked={x.bootSequence}
            onChange={(v) => void save({ experience: { bootSequence: v } })}
          />
        </div>
      </Card>
      <VoiceCard x={x} name={name} save={save} voices={voices} toast={toast} />
      <Card title="Quick Ask HUD">
        <p className="mb-3 text-[0.86em] text-muted">
          A floating panel you can summon over any app to ask {name} something without switching windows.
        </p>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Quick Ask shortcut">
          {SHORTCUTS.map(([acc, label]) => (
            <button
              type="button"
              role="radio"
              aria-checked={x.quickAskShortcut === acc}
              key={label}
              onClick={() => void save({ experience: { quickAskShortcut: acc } })}
              className={cx(
                'rounded-lg border px-3 py-1.5 text-[0.86em]',
                x.quickAskShortcut === acc ? 'border-accent soft-accent text-fg' : 'border-line text-muted',
              )}
            >
              {label}
            </button>
          ))}
          <Button size="sm" className="ml-auto" onClick={() => void call('window:quickAsk', { show: true })}>
            Open now
          </Button>
        </div>
        <p className="mt-2 text-[0.8em] text-faint">
          If another app already uses the shortcut, it is listed in Activity — pick a different one.
        </p>
      </Card>
      <Card title="Notifications">
        <Toggle
          label="Notify me when I’m in another app"
          description="Approvals needed, tasks finished or failed, reminders and routines."
          checked={x.notifications}
          onChange={(v) => void save({ experience: { notifications: v } })}
        />
      </Card>
    </>
  );
}

function AppearanceSection({ settings, save }: SectionProps) {
  const a = settings.appearance;
  return (
    <Card title="Appearance">
      <div className="grid grid-cols-2 gap-4">
        <Field label="Theme">
          <Select
            value={a.theme}
            onChange={(e) => void save({ appearance: { theme: e.target.value as 'dark' | 'light' } })}
          >
            <option value="dark">Dark</option>
            <option value="light">Light</option>
          </Select>
        </Field>
        <Field label="Font size">
          <Select
            value={a.fontSize}
            onChange={(e) =>
              void save({ appearance: { fontSize: e.target.value as 'small' | 'medium' | 'large' } })
            }
          >
            <option value="small">Small</option>
            <option value="medium">Medium</option>
            <option value="large">Large</option>
          </Select>
        </Field>
      </div>
      <div className="mt-4">
        <div className="mb-1.5 text-[0.84em] font-medium text-fg">Style</div>
        <div className="flex gap-2" role="radiogroup" aria-label="Style">
          {(
            [
              [
                'command',
                'Command Center',
                'Navy HUD with glowing panels and the command dashboard (dark theme)',
              ],
              ['classic', 'Classic', 'The original, quieter look'],
            ] as const
          ).map(([id, title, body]) => (
            <button
              type="button"
              role="radio"
              aria-checked={a.style === id}
              key={id}
              onClick={() => void save({ appearance: { style: id } })}
              className={cx(
                'flex-1 rounded-xl border p-3 text-left',
                a.style === id ? 'border-accent soft-accent' : 'border-line hover:border-line-strong',
              )}
            >
              <span className="block text-[0.92em] font-medium text-fg">{title}</span>
              <span className="text-[0.8em] text-muted">{body}</span>
            </button>
          ))}
        </div>
        {a.style === 'command' && a.theme === 'light' && (
          <p className="mt-1.5 text-[0.8em] text-faint">
            Command Center is a dark look — switch Theme to Dark to see it.
          </p>
        )}
      </div>
      <AccentPicker settings={settings} save={save} />
      <div className="mt-4">
        <Toggle
          label="Collapse sidebar"
          checked={a.sidebarCollapsed}
          onChange={(v) => void save({ appearance: { sidebarCollapsed: v } })}
        />
      </div>
    </Card>
  );
}

type Voices = Array<{ name: string; locale: string }>;
function VoiceCard({
  x,
  name,
  save,
  voices,
  toast,
}: {
  x: Settings['experience'];
  name: string;
  save: SectionProps['save'];
  voices: Voices;
  toast: (m: string, t?: 'error' | 'success' | 'info') => void;
}) {
  const v = x.voice;
  const custom = v.provider === 'custom';
  const [hasKey, setHasKey] = useState(false);
  const [key, setKey] = useState('');
  useEffect(
    () =>
      void call('voice:status')
        .then((s) => setHasKey(s.hasKey))
        .catch(() => undefined),
    [],
  );
  const test = async () => {
    try {
      await call('voice:speak', {
        text: `Hello${x.addressAs ? `, ${x.addressAs}` : ''}. ${name} online. All systems nominal.`,
      });
    } catch (e) {
      toast(errorInfo(e).message, 'error');
    }
  };
  return (
    <Card title="Voice">
      <Toggle
        label={`${name} speaks replies`}
        description="Replies are read aloud. Code and tables are shown, not spoken. A new request stops speech."
        checked={v.enabled}
        onChange={(on) => void save({ experience: { voice: { enabled: on } } })}
      />
      <div className="mt-3 flex gap-2" role="radiogroup" aria-label="Voice source">
        {(
          [
            ['system', 'macOS voices', 'Offline, private, no tokens'],
            ['custom', 'Custom voice service', 'Your own TTS service — sends text out'],
          ] as const
        ).map(([id, title, body]) => (
          <button
            type="button"
            role="radio"
            aria-checked={v.provider === id}
            key={id}
            onClick={() => void save({ experience: { voice: { provider: id } } })}
            className={cx(
              'flex-1 rounded-xl border p-3 text-left',
              v.provider === id ? 'border-accent soft-accent' : 'border-line hover:border-line-strong',
            )}
          >
            <span className="block text-[0.92em] font-medium text-fg">{title}</span>
            <span className="text-[0.8em] text-muted">{body}</span>
          </button>
        ))}
      </div>
      {!custom ? (
        <div className="mt-3 grid grid-cols-[1fr_200px] gap-4">
          <Field
            label="Voice"
            hint="To add more: System Settings → Accessibility → Spoken Content → Manage Voices (premium ‘Siri’ and other-language voices). For your own cloned voice, use Custom voice service above — macOS Personal Voice is not available here."
          >
            <Select
              value={v.voice}
              onChange={(e) => void save({ experience: { voice: { voice: e.target.value } } })}
            >
              <option value="">System default</option>
              {voices.map((vo) => (
                <option key={`${vo.name}-${vo.locale}`} value={vo.name}>
                  {vo.name} ({vo.locale})
                </option>
              ))}
            </Select>
          </Field>
          <Field label={`Speed · ${v.rate} wpm`}>
            <input
              type="range"
              min={120}
              max={300}
              step={10}
              value={v.rate}
              onChange={(e) => void save({ experience: { voice: { rate: Number(e.target.value) } } })}
              className="mt-3 w-full accent-[var(--accent)]"
              aria-label="Voice speed"
            />
          </Field>
        </div>
      ) : (
        <div className="mt-3 space-y-3" data-testid="custom-voice">
          <p className="rounded-lg border border-warning/30 bg-warning/[0.06] p-3 text-[0.82em] text-muted">
            Each reply’s text is sent to this service, with your API key, to make the audio. Use a service and
            voice you’re allowed to. For a cloned voice, create it in your provider (e.g. ElevenLabs) and
            paste its voice id below.
          </p>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Service shape">
              <Select
                value={v.custom.format}
                onChange={(e) =>
                  void save({
                    experience: { voice: { custom: { format: e.target.value as 'openai' | 'elevenlabs' } } },
                  })
                }
              >
                <option value="openai">OpenAI-compatible (/v1/audio/speech)</option>
                <option value="elevenlabs">ElevenLabs (/v1/text-to-speech/…)</option>
              </Select>
            </Field>
            <Field label="Voice id">
              <Input
                value={v.custom.voiceId}
                onChange={(e) =>
                  void save({ experience: { voice: { custom: { voiceId: e.target.value } } } })
                }
                placeholder={v.custom.format === 'elevenlabs' ? 'ElevenLabs voice id' : 'alloy'}
              />
            </Field>
          </div>
          <Field
            label="Endpoint URL"
            hint={
              v.custom.format === 'elevenlabs'
                ? 'e.g. https://api.elevenlabs.io/v1/text-to-speech/{voiceId}'
                : 'e.g. https://api.openai.com/v1/audio/speech'
            }
          >
            <Input
              value={v.custom.endpoint}
              onChange={(e) => void save({ experience: { voice: { custom: { endpoint: e.target.value } } } })}
              placeholder="https://…"
            />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Model" hint="Optional; OpenAI-style services">
              <Input
                value={v.custom.model}
                onChange={(e) => void save({ experience: { voice: { custom: { model: e.target.value } } } })}
                placeholder={v.custom.format === 'elevenlabs' ? 'eleven_multilingual_v2' : 'tts-1'}
              />
            </Field>
            <Field label={hasKey ? 'API key (saved — enter to replace)' : 'API key'}>
              <div className="flex gap-2">
                <Input
                  type="password"
                  value={key}
                  onChange={(e) => setKey(e.target.value)}
                  placeholder={hasKey ? '••••••••' : 'paste key'}
                  autoComplete="off"
                  aria-label="Voice service API key"
                />
                <Button
                  size="sm"
                  onClick={() =>
                    void call('voice:setKey', { key })
                      .then(() => {
                        setHasKey(!!key.trim());
                        setKey('');
                        toast(key.trim() ? 'Key saved' : 'Key removed', 'success');
                      })
                      .catch((e) => toast(errorInfo(e).message, 'error'))
                  }
                >
                  Save
                </Button>
              </div>
            </Field>
          </div>
        </div>
      )}
      <div className="mt-3 flex gap-2">
        <Button size="sm" onClick={() => void test()}>
          Test voice
        </Button>
        <Button size="sm" variant="ghost" onClick={() => void call('voice:stop')}>
          Stop
        </Button>
      </div>
      <p className="mt-3 rounded-lg border border-line bg-surface-2 p-3 text-[0.82em] text-muted">
        <span className="font-medium text-fg">Talking to {name}:</span> press the 🌐/fn key twice (macOS
        Dictation) in the message box or Quick Ask and speak. It works offline on Apple silicon and needs no
        extra permissions.
      </p>
    </Card>
  );
}

function AccentPicker({ settings, save }: SectionProps) {
  const a = settings.appearance;
  const [draft, setDraft] = useState(a.customAccent);
  const [hexText, setHexText] = useState(a.customAccent);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    setDraft(a.customAccent);
    setHexText(a.customAccent);
  }, [a.customAccent]);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  // Preview instantly while dragging; save once the colour settles.
  const pick = (hex: string) => {
    const v = normalizeHex(hex);
    if (!v) return;
    setDraft(v);
    setHexText(v);
    applyAppearance({ ...a, accent: 'custom', customAccent: v });
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void save({ appearance: { accent: 'custom', customAccent: v } }), 250);
  };
  const custom = a.accent === 'custom';
  const palette = accentPalette(draft, a.theme);

  return (
    <div className="mt-4">
      <p className="mb-1.5 text-[0.86em] font-medium text-muted">Accent</p>
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Accent colour">
        {(['cyan', 'blue', 'violet'] as const).map((c) => (
          <button
            type="button"
            role="radio"
            key={c}
            onClick={() => void save({ appearance: { accent: c } })}
            aria-checked={a.accent === c}
            className={cx(
              'flex items-center gap-2 rounded-lg border px-3 py-1.5 text-[0.86em] capitalize',
              a.accent === c ? 'border-accent text-fg' : 'border-line text-muted',
            )}
          >
            <span className="size-3 rounded-full" style={{ background: ACCENT_PRESETS[c] }} />
            {c}
          </button>
        ))}
        <button
          type="button"
          role="radio"
          aria-checked={custom}
          onClick={() => pick(draft)}
          className={cx(
            'flex items-center gap-2 rounded-lg border px-3 py-1.5 text-[0.86em]',
            custom ? 'border-accent text-fg' : 'border-line text-muted',
          )}
        >
          <span
            className="size-3 rounded-full"
            style={{
              background: `conic-gradient(#f43f5e, #f59e0b, #84cc16, #10b981, #22d3ee, #6366f1, #ec4899, #f43f5e)`,
            }}
          />
          Custom
        </button>
      </div>
      {custom && (
        <div className="mt-3 rounded-xl border border-line bg-surface-2/60 p-3" data-testid="custom-accent">
          <div className="flex flex-wrap items-center gap-3">
            <label
              className="relative size-9 cursor-pointer overflow-hidden rounded-lg border border-line-strong"
              style={{ background: draft }}
              title="Pick any colour"
            >
              <input
                type="color"
                value={draft}
                onChange={(e) => pick(e.target.value)}
                aria-label="Pick a custom colour"
                className="absolute inset-0 size-full cursor-pointer opacity-0"
              />
            </label>
            <input
              value={hexText}
              onChange={(e) => {
                setHexText(e.target.value);
                if (/^#?[0-9a-fA-F]{6}$/.test(e.target.value.trim())) pick(e.target.value);
              }}
              onBlur={() => (normalizeHex(hexText) ? pick(hexText) : setHexText(draft))}
              onKeyDown={(e) =>
                e.key === 'Enter' && (normalizeHex(hexText) ? pick(hexText) : setHexText(draft))
              }
              aria-label="Custom colour hex"
              spellCheck={false}
              maxLength={7}
              className="h-9 w-28 rounded-lg border border-line bg-surface px-2.5 font-mono text-[0.86em] uppercase text-fg focus:border-accent focus:outline-none"
            />
            <div className="flex flex-wrap gap-1.5" aria-label="Suggested colours">
              {ACCENT_SUGGESTIONS.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => pick(c)}
                  aria-label={`Use ${c}`}
                  className={cx(
                    'size-6 rounded-full ring-offset-2 ring-offset-surface-2',
                    draft === c && 'ring-2 ring-fg',
                  )}
                  style={{ background: c }}
                />
              ))}
            </div>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-3 text-[0.84em]">
            <span
              className="rounded-lg px-3 py-1.5 font-medium"
              style={{ background: palette.accent, color: palette.contrast }}
            >
              Button
            </span>
            <span className="font-medium" style={{ color: palette.accent }}>
              Link text
            </span>
            <span
              className="h-2 w-24 rounded-full"
              style={{ background: `linear-gradient(90deg, ${palette.accent}, ${palette.accent2})` }}
            />
            <span className="text-faint">
              {palette.adjusted
                ? `Shown ${a.theme === 'dark' ? 'lighter' : 'darker'} (${palette.accent.toUpperCase()}) so text stays readable on the ${a.theme} theme.`
                : 'Readable on this theme as is.'}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

function ApplicationSection() {
  const { info, settings, updateSettings } = useApp();
  const [toolchains, setToolchains] = useState<ToolchainInfo[] | null>(null);
  const [diag, setDiag] = useState<string | null>(null);
  return (
    <>
      <Card title="About">
        <dl className="grid grid-cols-[160px_1fr] gap-y-1.5 text-[0.88em]">
          <dt className="text-muted">Version</dt>
          <dd className="text-fg">{info?.version}</dd>
          <dt className="text-muted">Electron / Node</dt>
          <dd className="text-fg">
            {info?.electron} / {info?.node}
          </dd>
          <dt className="text-muted">Platform</dt>
          <dd className="text-fg">{info?.platform}</dd>
          <dt className="text-muted">Data directory</dt>
          <dd className="font-mono text-fg">{info?.dataDir}</dd>
        </dl>
        {info && info.startupWarnings.length > 0 && (
          <div className="mt-3 space-y-1 rounded-lg border border-warning/30 bg-warning/[0.06] p-3 text-[0.84em] text-warning">
            {info.startupWarnings.map((w) => (
              <p key={w}>{w}</p>
            ))}
          </div>
        )}
        <div className="mt-4 flex gap-2">
          <Button
            icon={<FolderOpen className="size-3.5" />}
            onClick={() => info && void call('app:openPath', { path: `${info.dataDir}/logs` })}
          >
            Open logs
          </Button>
          <Button onClick={async () => setDiag(await call('app:diagnostics'))}>Generate diagnostics</Button>
        </div>
        {diag && (
          <pre className="mt-3 max-h-80 overflow-auto rounded-lg bg-code p-3 font-mono text-[0.76em] text-[#c3ccdb] whitespace-pre-wrap">
            {diag}
          </pre>
        )}
      </Card>
      <Card
        title="Development toolchains"
        actions={
          <Button size="sm" onClick={async () => setToolchains(await call('app:toolchains'))}>
            {toolchains ? 'Re-detect' : 'Detect'}
          </Button>
        }
      >
        {!toolchains ? (
          <p className="text-[0.88em] text-faint">Detect which toolchains FRIDAY can use on this Mac.</p>
        ) : (
          <ul className="space-y-1.5">
            {toolchains.map((t) => (
              <li key={t.name} className="flex items-start gap-2 text-[0.88em]">
                {t.available ? (
                  <CheckCircle2 className="mt-0.5 size-4 text-success" />
                ) : (
                  <XCircle className="mt-0.5 size-4 text-faint" />
                )}
                <span className="w-44 text-fg">{t.name}</span>
                <span className="min-w-0 flex-1 text-muted">{t.available ? t.version : t.hint}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {settings && (
        <Card title="Logs">
          <NumberField
            label="Retention"
            hint="Activity log entries and log files older than this are deleted at startup."
            value={settings.logs.retentionDays}
            min={1}
            max={3650}
            suffix="days"
            onCommit={(v) => void updateSettings({ logs: { retentionDays: v } })}
          />
          <div className="mt-2">
            <Badge>Logs are redacted for API keys and tokens before they are written.</Badge>
          </div>
        </Card>
      )}
    </>
  );
}
