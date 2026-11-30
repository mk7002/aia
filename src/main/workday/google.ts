import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { FridayError } from '../core/errors';
import { requestJson, type Fetch } from './http';

/** Minimum scopes: read your calendar events, read Meet conference records/transcripts, know your email. */
export const GOOGLE_SCOPES = [
  'openid',
  'email',
  'https://www.googleapis.com/auth/calendar.events.readonly',
  'https://www.googleapis.com/auth/meetings.space.readonly',
] as const;

export interface GoogleTokens {
  access_token: string;
  refresh_token?: string;
  /** epoch ms */
  expires_at: number;
  scope: string;
  email?: string;
}

export interface GoogleEndpoints {
  auth: string;
  token: string;
  userinfo: string;
  calendar: string;
  meet: string;
}

export const GOOGLE_ENDPOINTS: GoogleEndpoints = {
  auth: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
  userinfo: 'https://openidconnect.googleapis.com/v1/userinfo',
  calendar: 'https://www.googleapis.com/calendar/v3',
  meet: 'https://meet.googleapis.com/v2',
};

/**
 * OAuth 2.0 for a desktop app (Google's "installed application" flow): PKCE, a one-time
 * loopback redirect on 127.0.0.1, and a `state` check. Your browser shows Google's own consent
 * screen; FRIDAY only receives the authorization code.
 */
export async function googleSignIn(o: {
  fetchImpl: Fetch;
  clientId: string;
  clientSecret: string;
  openBrowser: (url: string) => Promise<void>;
  endpoints?: GoogleEndpoints;
  timeoutMs?: number;
}): Promise<GoogleTokens> {
  const ep = o.endpoints ?? GOOGLE_ENDPOINTS;
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const state = randomBytes(16).toString('hex');

  let port = 0;
  const codePromise = new Promise<string>((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
      if (url.pathname !== '/oauth/callback') return void res.writeHead(404).end();
      const done = (ok: boolean, msg: string) => {
        res.writeHead(ok ? 200 : 400, { 'Content-Type': 'text/html; charset=utf-8' }).end(`<!doctype html><title>FRIDAY</title><body style="font:16px -apple-system;padding:40px">${msg} You can close this tab.</body>`);
        server.close();
      };
      if (url.searchParams.get('state') !== state) {
        done(false, 'Sign-in failed (state mismatch).');
        return reject(new FridayError('credentials', 'Google sign-in failed: state mismatch.'));
      }
      const err = url.searchParams.get('error');
      if (err) {
        done(false, 'Sign-in was cancelled.');
        return reject(new FridayError('credentials', `Google sign-in was not completed (${err}).`));
      }
      done(true, 'Signed in to Google for FRIDAY.');
      resolve(url.searchParams.get('code') ?? '');
    });
    server.listen(0, '127.0.0.1', () => {
      port = (server.address() as AddressInfo).port;
      const auth = new URL(ep.auth);
      auth.search = new URLSearchParams({
        client_id: o.clientId,
        redirect_uri: `http://127.0.0.1:${port}/oauth/callback`,
        response_type: 'code',
        scope: GOOGLE_SCOPES.join(' '),
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state,
        access_type: 'offline',
        prompt: 'consent',
      }).toString();
      o.openBrowser(auth.toString()).catch(reject);
    });
    setTimeout(() => {
      server.close();
      reject(new FridayError('timeout', 'Google sign-in timed out (5 minutes).'));
    }, o.timeoutMs ?? 300_000).unref?.();
  });

  const code = await codePromise;
  const t = await requestJson<{ access_token: string; refresh_token?: string; expires_in: number; scope: string }>(o.fetchImpl, ep.token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code, client_id: o.clientId, client_secret: o.clientSecret, redirect_uri: `http://127.0.0.1:${port}/oauth/callback`, grant_type: 'authorization_code', code_verifier: verifier }).toString(),
  });
  const me = await requestJson<{ email?: string }>(o.fetchImpl, ep.userinfo, { token: t.access_token }).catch(() => ({ email: undefined }));
  return { access_token: t.access_token, refresh_token: t.refresh_token, expires_at: Date.now() + t.expires_in * 1000, scope: t.scope, email: me.email };
}

export interface CalendarEvent {
  id: string;
  summary?: string;
  start: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
  organizer?: { email?: string; displayName?: string };
  attendees?: Array<{ email?: string; displayName?: string; self?: boolean; responseStatus?: string }>;
  hangoutLink?: string;
  conferenceData?: { conferenceId?: string; conferenceSolution?: { key?: { type?: string } } };
  htmlLink?: string;
  status?: string;
}

export interface TranscriptEntry {
  id: string;
  speaker: string;
  text: string;
  /** ISO start time of the entry */
  at: string;
  /** "hh:mm:ss" from the start of the meeting */
  position: string;
}

export class GoogleClient {
  constructor(
    private readonly fetchImpl: Fetch,
    private readonly accessToken: () => Promise<string>,
    private readonly ep: GoogleEndpoints = GOOGLE_ENDPOINTS,
  ) {}

  private async get<T>(url: string): Promise<T> {
    return requestJson<T>(this.fetchImpl, url, { token: await this.accessToken() });
  }

  /** Your events in a time window (recurring events expanded), all pages. */
  async events(timeMin: string, timeMax: string): Promise<CalendarEvent[]> {
    const out: CalendarEvent[] = [];
    let pageToken = '';
    for (let i = 0; i < 20; i++) {
      const q = new URLSearchParams({ timeMin, timeMax, singleEvents: 'true', orderBy: 'startTime', maxResults: '250', ...(pageToken ? { pageToken } : {}) });
      const r = await this.get<{ items?: CalendarEvent[]; nextPageToken?: string }>(`${this.ep.calendar}/calendars/primary/events?${q}`);
      out.push(...(r.items ?? []).filter((e) => e.status !== 'cancelled'));
      pageToken = r.nextPageToken ?? '';
      if (!pageToken) break;
    }
    return out;
  }

  /**
   * The transcript of a Meet meeting, if Google produced one and you may read it.
   * Returns null when there is no conference record or no transcript (never guesses).
   */
  async transcript(meetCode: string, startAfter: string): Promise<{ conferenceRecord: string; entries: TranscriptEntry[] } | null> {
    const filter = `space.meeting_code = "${meetCode.replace(/[^a-z0-9-]/gi, '')}" AND start_time >= "${startAfter}"`;
    const recs = await this.get<{ conferenceRecords?: Array<{ name: string; startTime: string }> }>(`${this.ep.meet}/conferenceRecords?${new URLSearchParams({ filter, pageSize: '5' })}`);
    const rec = recs.conferenceRecords?.[0];
    if (!rec) return null;
    const ts = await this.get<{ transcripts?: Array<{ name: string; state?: string }> }>(`${this.ep.meet}/${rec.name}/transcripts`);
    const transcript = ts.transcripts?.find((t) => !t.state || t.state === 'FILE_GENERATED' || t.state === 'ENDED');
    if (!transcript) return null;
    const people = new Map<string, string>();
    const parts = await this.get<{ participants?: Array<{ name: string; signedinUser?: { displayName?: string }; anonymousUser?: { displayName?: string }; phoneUser?: { displayName?: string } }> }>(`${this.ep.meet}/${rec.name}/participants?pageSize=250`).catch(() => ({ participants: [] }));
    for (const p of parts.participants ?? []) people.set(p.name, p.signedinUser?.displayName ?? p.anonymousUser?.displayName ?? p.phoneUser?.displayName ?? 'Unknown');
    const entries: TranscriptEntry[] = [];
    let pageToken = '';
    const start = new Date(rec.startTime).getTime();
    for (let i = 0; i < 40; i++) {
      const r = await this.get<{ transcriptEntries?: Array<{ name: string; participant?: string; text: string; startTime: string }>; nextPageToken?: string }>(
        `${this.ep.meet}/${transcript.name}/entries?${new URLSearchParams({ pageSize: '100', ...(pageToken ? { pageToken } : {}) })}`,
      );
      for (const e of r.transcriptEntries ?? []) {
        const secs = Math.max(0, Math.round((new Date(e.startTime).getTime() - start) / 1000));
        const pos = [Math.floor(secs / 3600), Math.floor((secs % 3600) / 60), secs % 60].map((n) => String(n).padStart(2, '0')).join(':');
        entries.push({ id: e.name, speaker: people.get(e.participant ?? '') ?? 'Unknown', text: e.text, at: e.startTime, position: pos });
      }
      pageToken = r.nextPageToken ?? '';
      if (!pageToken) break;
    }
    return entries.length ? { conferenceRecord: rec.name, entries } : null;
  }
}

/** "https://meet.google.com/abc-defg-hij" → "abc-defg-hij" */
export const meetCodeOf = (e: CalendarEvent): string | null => /meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})/i.exec(e.hangoutLink ?? '')?.[1] ?? null;

export async function refreshGoogle(fetchImpl: Fetch, t: GoogleTokens, clientId: string, clientSecret: string, ep: GoogleEndpoints = GOOGLE_ENDPOINTS): Promise<GoogleTokens> {
  if (t.expires_at - Date.now() > 60_000) return t;
  if (!t.refresh_token) throw new FridayError('credentials', 'Google sign-in expired. Connect Google again.');
  const r = await requestJson<{ access_token: string; expires_in: number; scope?: string }>(fetchImpl, ep.token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: t.refresh_token, grant_type: 'refresh_token' }).toString(),
  });
  return { ...t, access_token: r.access_token, expires_at: Date.now() + r.expires_in * 1000, scope: r.scope ?? t.scope };
}
