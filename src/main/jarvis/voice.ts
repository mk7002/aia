import { spawn, type ChildProcess } from 'node:child_process';
import os from 'node:os';
import { runProcess } from '../tools/processRunner';

/** Turn a Markdown reply into something pleasant to hear: no code, URLs, tables or markup. */
export function speechText(markdown: string, maxChars = 700): string {
  let t = markdown
    .replace(/<untrusted_content[\s\S]*?<\/untrusted_content>/g, ' ')
    .replace(/```[\s\S]*?```/g, ' (I put the code on screen.) ')
    .replace(/^\s*\|.*\|\s*$/gm, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'a link')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/[*_~>]+/g, '')
    .replace(/\s*\n+\s*/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (t.length > maxChars) {
    const cut = t.slice(0, maxChars);
    const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
    t = `${end > maxChars * 0.5 ? cut.slice(0, end + 1) : cut.trimEnd() + '…'} The rest is on screen.`;
  }
  return t;
}

export interface VoiceInfo {
  name: string;
  locale: string;
}

/** Parse `say -v '?'` lines: "Samantha            en_US    # Hello! My name is Samantha." */
export function parseVoices(out: string): VoiceInfo[] {
  return out
    .split('\n')
    .map((l) => /^(.+?)\s{2,}([a-z]{2}[_-][A-Za-z0-9]+)\s+#/.exec(l))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => ({ name: m[1]!.trim(), locale: m[2]! }));
}

/**
 * Text-to-speech with macOS `say` (offline, no tokens). Text is passed on stdin, never as a
 * shell argument. Only one utterance plays at a time.
 */
export class VoiceService {
  private current: ChildProcess | null = null;
  private voicesCache: VoiceInfo[] | null = null;

  constructor(
    private readonly onSpeaking: (speaking: boolean) => void,
    private readonly binary = '/usr/bin/say',
  ) {}

  get available(): boolean {
    return process.platform === 'darwin';
  }

  async voices(): Promise<VoiceInfo[]> {
    if (!this.available) return [];
    if (this.voicesCache) return this.voicesCache;
    const r = await runProcess(this.binary, ['-v', '?'], { cwd: os.homedir(), timeoutMs: 10_000 });
    const all = parseVoices(r.stdout);
    // English voices first, then the rest alphabetically.
    this.voicesCache = [...all.filter((v) => v.locale.startsWith('en')), ...all.filter((v) => !v.locale.startsWith('en'))];
    return this.voicesCache;
  }

  speak(markdown: string, opts: { voice?: string; rate?: number } = {}): boolean {
    if (!this.available) return false;
    const text = speechText(markdown);
    if (!text) return false;
    this.stop();
    const args: string[] = [];
    if (opts.voice) args.push('-v', opts.voice);
    if (opts.rate) args.push('-r', String(opts.rate));
    const child = spawn(this.binary, args, { stdio: ['pipe', 'ignore', 'ignore'] });
    this.current = child;
    this.onSpeaking(true);
    const done = () => {
      if (this.current === child) {
        this.current = null;
        this.onSpeaking(false);
      }
    };
    child.on('close', done);
    child.on('error', done);
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(text);
    return true;
  }

  stop(): void {
    const c = this.current;
    if (!c) return;
    this.current = null;
    c.kill('SIGTERM');
    this.onSpeaking(false);
  }
}
