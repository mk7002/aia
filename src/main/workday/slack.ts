import { FridayError } from '../core/errors';
import { requestJson, type Fetch } from './http';

/**
 * Slack, read-only, with a user token from your own Slack app (see docs/WORKDAY.md for the manifest).
 * Only conversations you are a member of are read; FRIDAY never posts, reacts or edits.
 */
export const SLACK_USER_SCOPES = [
  'channels:history',
  'channels:read',
  'groups:history',
  'groups:read',
  'im:history',
  'im:read',
  'mpim:history',
  'mpim:read',
  'users:read',
  'reactions:read',
] as const;

export interface SlackIdentity {
  userId: string;
  user: string;
  teamId: string;
  team: string;
  /** e.g. https://acme.slack.com/ (for permalinks) */
  url: string;
}

export interface SlackConversation {
  id: string;
  name: string;
  type: 'channel' | 'private' | 'dm' | 'group_dm';
  /** For DMs: the other person's user id. */
  user?: string;
}

export interface SlackMessage {
  ts: string;
  thread_ts?: string;
  user?: string;
  bot_id?: string;
  subtype?: string;
  text: string;
  reply_count?: number;
  reactions?: Array<{ name: string; users: string[] }>;
}

type SlackResponse = { ok: boolean; error?: string; response_metadata?: { next_cursor?: string } } & Record<string, unknown>;

export class SlackClient {
  private names = new Map<string, string>();

  constructor(
    private readonly fetchImpl: Fetch,
    private readonly token: () => Promise<string | null>,
    private readonly base = 'https://slack.com/api',
  ) {}

  private async call<T extends SlackResponse>(method: string, params: Record<string, string>): Promise<T> {
    const token = await this.token();
    if (!token) throw new FridayError('credentials', 'Slack is not connected.');
    const r = await requestJson<T>(this.fetchImpl, `${this.base}/${method}?${new URLSearchParams(params)}`, { token });
    if (!r.ok) {
      const auth = ['invalid_auth', 'not_authed', 'token_revoked', 'token_expired', 'account_inactive', 'missing_scope'].includes(r.error ?? '');
      throw new FridayError(auth ? 'credentials' : 'provider', `Slack ${method} failed: ${r.error ?? 'unknown error'}`, {
        suggestedAction: r.error === 'missing_scope' ? 'Add the missing scope to your FRIDAY Slack app, reinstall it, and paste the new token.' : undefined,
      });
    }
    return r;
  }

  async identity(): Promise<SlackIdentity> {
    const r = await this.call<SlackResponse & { user_id: string; user: string; team_id: string; team: string; url: string }>('auth.test', {});
    return { userId: r.user_id, user: r.user, teamId: r.team_id, team: r.team, url: r.url.endsWith('/') ? r.url : `${r.url}/` };
  }

  /** Every conversation you're a member of (all pages). */
  async conversations(): Promise<SlackConversation[]> {
    const out: SlackConversation[] = [];
    let cursor = '';
    for (let page = 0; page < 50; page++) {
      const r = await this.call<SlackResponse & { channels: Array<{ id: string; name?: string; is_im?: boolean; is_mpim?: boolean; is_private?: boolean; user?: string }> }>('users.conversations', {
        types: 'public_channel,private_channel,mpim,im',
        exclude_archived: 'true',
        limit: '200',
        ...(cursor ? { cursor } : {}),
      });
      for (const c of r.channels)
        out.push({ id: c.id, name: c.is_im ? `@${await this.userName(c.user ?? '')}` : (c.name ?? c.id), type: c.is_im ? 'dm' : c.is_mpim ? 'group_dm' : c.is_private ? 'private' : 'channel', user: c.user });
      cursor = r.response_metadata?.next_cursor ?? '';
      if (!cursor) break;
    }
    return out;
  }

  /** Messages after `oldest` (exclusive), oldest first, all pages (bounded). */
  async history(channel: string, oldest: string, maxPages = 10): Promise<SlackMessage[]> {
    const out: SlackMessage[] = [];
    let cursor = '';
    for (let page = 0; page < maxPages; page++) {
      const r = await this.call<SlackResponse & { messages: SlackMessage[]; has_more?: boolean }>('conversations.history', { channel, oldest, limit: '200', ...(cursor ? { cursor } : {}) });
      out.push(...r.messages);
      cursor = r.response_metadata?.next_cursor ?? '';
      if (!cursor || !r.has_more) break;
    }
    return out.sort((a, b) => Number(a.ts) - Number(b.ts));
  }

  async replies(channel: string, threadTs: string): Promise<SlackMessage[]> {
    const r = await this.call<SlackResponse & { messages: SlackMessage[] }>('conversations.replies', { channel, ts: threadTs, limit: '200' });
    return r.messages;
  }

  async userName(id: string): Promise<string> {
    if (!id) return 'unknown';
    const cached = this.names.get(id);
    if (cached) return cached;
    try {
      const r = await this.call<SlackResponse & { user: { name: string; real_name?: string; profile?: { display_name?: string; real_name?: string } } }>('users.info', { user: id });
      const name = r.user.profile?.display_name || r.user.real_name || r.user.profile?.real_name || r.user.name;
      this.names.set(id, name);
      return name;
    } catch {
      return id;
    }
  }
}

/** Official permalink format: https://<workspace>.slack.com/archives/<channel>/p<ts without dot>[?thread_ts=…&cid=…] */
export function slackPermalink(teamUrl: string, channel: string, ts: string, threadTs?: string): string {
  const base = `${teamUrl}archives/${channel}/p${ts.replace('.', '')}`;
  return threadTs && threadTs !== ts ? `${base}?thread_ts=${threadTs}&cid=${channel}` : base;
}

/** Replace <@U123> mentions with @names so the text reads naturally (and the model sees names). */
export async function readableText(text: string, name: (id: string) => Promise<string>): Promise<string> {
  let out = text;
  for (const m of [...text.matchAll(/<@([A-Z0-9]+)(?:\|[^>]*)?>/g)]) out = out.replace(m[0], `@${await name(m[1]!)}`);
  return out
    .replace(/<#[A-Z0-9]+\|([^>]+)>/g, '#$1')
    .replace(/<(https?:[^|>]+)\|([^>]+)>/g, '$2 ($1)')
    .replace(/<(https?:[^>]+)>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/** Slack app manifest for "FRIDAY" (read-only user scopes). Paste it at api.slack.com/apps → Create New App → From a manifest. */
export const SLACK_APP_MANIFEST = `display_information:
  name: FRIDAY Workday
  description: Reads your Slack (read-only) so your FRIDAY assistant can find what you owe people.
oauth_config:
  redirect_urls:
    - https://localhost/friday-not-used
  scopes:
    user:
${SLACK_USER_SCOPES.map((s) => `      - ${s}`).join('\n')}
settings:
  org_deploy_enabled: false
  socket_mode_enabled: false
  token_rotation_enabled: false
`;
