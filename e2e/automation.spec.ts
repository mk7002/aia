import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';

// Real app, real timers: a reviewed shortcut with a "new file" trigger runs by itself, and the
// day wrap-up is written from a registered git project.
test('a file trigger runs a shortcut automatically, and the wrap-up reflects the day', async () => {
  test.setTimeout(150_000);
  const tmp = (p: string) => mkdtempSync(path.join(os.tmpdir(), p));
  const env = { ...process.env, FRIDAY_DATA_DIR: tmp('friday-au-data-'), FRIDAY_CHIPS_DIR: tmp('friday-au-chips-'), FRIDAY_FORCE_BANNERS: '1' } as Record<string, string>;
  delete env.ANTHROPIC_API_KEY;
  delete env.ELECTRON_RUN_AS_NODE;
  const watch = tmp('friday-watch-');
  const repo = tmp('friday-repo-');
  const g = (...a: string[]) => execFileSync('git', a, { cwd: repo, env: { ...process.env, GIT_AUTHOR_NAME: 'Me', GIT_AUTHOR_EMAIL: 'me@x.com', GIT_COMMITTER_NAME: 'Me', GIT_COMMITTER_EMAIL: 'me@x.com' } });
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 'me@x.com');
  writeFileSync(path.join(repo, 'a'), '1');
  g('add', '.');
  g('commit', '-qm', 'Add login screen');
  writeFileSync(path.join(repo, 'b'), 'wip');

  const app = await electron.launch({ args: [path.join(__dirname, '..'), `--user-data-dir=${tmp('friday-au-user-')}`], env });
  try {
    const page = await app.firstWindow();
    await page.waitForSelector('[data-testid="friday-status"]', { timeout: 30_000 });
    const inv = async (c: string, r?: unknown) => {
      const res = (await page.evaluate(([c, r]) => (window as unknown as { friday: { invoke: (c: string, r: unknown) => Promise<unknown> } }).friday.invoke(c as string, r), [c, r] as const)) as { ok: boolean; data: never; error?: { message: string } };
      if (!res.ok) throw new Error(`${c}: ${res.error?.message}`);
      return res.data as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    };
    // Folders are allowed only through the folder picker: answer it as the user would.
    for (const dir of [watch, repo]) {
      await app.evaluate(({ dialog }, d) => {
        (dialog as unknown as { showOpenDialog: unknown }).showOpenDialog = async () => ({ canceled: false, filePaths: [d] });
      }, dir);
      await inv('shortcuts:pickFolder', { defaultPath: dir });
    }
    await inv('projects:add', { path: repo });
    const s = await inv('shortcuts:save', { shortcut: { name: 'New APK arrived', steps: [{ id: 'n', type: 'notify', params: { title: 'APK ready', message: '{{trigger.name}}' } }], triggers: [{ id: 't1', type: 'file', enabled: true, folder: watch, pattern: '*.apk' }] } });
    await inv('shortcuts:trust', { id: s.id });
    await page.waitForTimeout(16_000); // one check records the folder as it is
    writeFileSync(path.join(watch, 'app-debug.apk'), 'apk');
    writeFileSync(path.join(watch, 'readme.txt'), 'not an apk');
    await expect.poll(async () => (await inv('shortcuts:runs', { shortcutId: s.id })).map((r: { trigger?: string; status: string }) => `${r.status}: ${r.trigger}`), { timeout: 60_000 }).toEqual(['completed: New file app-debug.apk']);

    const nav = page.getByRole('navigation', { name: 'Main' });
    await nav.getByRole('button', { name: 'Daily', exact: true }).click();
    // The button is "Write now", or "Rewrite" if the scheduler already generated the evening wrap-up.
    await page.getByTestId('daily-wrapup').locator('xpath=ancestor::section').getByRole('button', { name: /Write now|Rewrite/ }).click();
    const wrap = page.getByTestId('daily-wrapup');
    await expect(wrap).toContainText('Add login screen', { timeout: 30_000 });
    await expect(wrap).toContainText('1 uncommitted file');
    await expect(wrap).toContainText('Ran shortcuts: New APK arrived');
  } finally {
    await app.close();
  }
});
