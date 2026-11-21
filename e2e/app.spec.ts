import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';

// Launches the built app (npm run test:e2e builds first) against a temporary data
// directory and a temporary Electron userData directory, with no API key configured.

let dataDir: string;
let userDataDir: string;
let chipsDir: string;

async function launch(): Promise<{ app: ElectronApplication; page: Page }> {
  const env = { ...process.env, FRIDAY_DATA_DIR: dataDir, FRIDAY_CHIPS_DIR: chipsDir, FRIDAY_FORCE_BANNERS: '1' } as Record<string, string>;
  delete env.ANTHROPIC_API_KEY;
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({ args: [path.join(__dirname, '..'), `--user-data-dir=${userDataDir}`], env });
  const page = await app.firstWindow();
  await page.waitForSelector('[data-testid="friday-status"]', { timeout: 30_000 });
  return { app, page };
}

test.beforeAll(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), 'friday-e2e-data-'));
  userDataDir = mkdtempSync(path.join(os.tmpdir(), 'friday-e2e-user-'));
  chipsDir = mkdtempSync(path.join(os.tmpdir(), 'friday-e2e-chips-'));
});

test.afterAll(() => {
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(userDataDir, { recursive: true, force: true });
  rmSync(chipsDir, { recursive: true, force: true });
});

test('launches without an API key, initializes the data directory and explains what needs configuration', async () => {
  const { app, page } = await launch();
  try {
    await expect(page.getByTestId('friday-status')).toContainText('API key not configured');
    await expect(page.getByText('Connect FRIDAY to Claude')).toBeVisible();
    for (const f of ['config/settings.json', 'config/providers.json', 'config/permissions.json', 'brain/SOUL.md', 'brain/AGENTS.md', 'brain/USER.md', 'brain/MEMORY.md', 'database/friday.sqlite', 'workspace']) {
      expect(existsSync(path.join(dataDir, f)), f).toBe(true);
    }
    expect(readFileSync(path.join(dataDir, 'config/providers.json'), 'utf8')).not.toMatch(/sk-ant/);

    // Security: the renderer has no Node.js access, only the narrow bridge.
    const probe = await page.evaluate(() => ({ require: typeof (window as unknown as { require?: unknown }).require, process: typeof (window as unknown as { process?: unknown }).process, bridge: Object.keys(window.friday).sort() }));
    expect(probe).toEqual({ require: 'undefined', process: 'undefined', bridge: ['invoke', 'onEvent'] });
    const bad = await page.evaluate(() => window.friday.invoke('fs:readFile' as never, { path: '/etc/passwd' } as never));
    expect(bad.ok).toBe(false);
    const invalid = await page.evaluate(() => window.friday.invoke('memory:delete', { id: '../../etc' } as never));
    expect(invalid.ok).toBe(false);
  } finally {
    await app.close();
  }
});

test('navigates the main screens', async () => {
  const { app, page } = await launch();
  try {
    const nav = page.getByRole('navigation', { name: 'Main' });
    await nav.getByRole('button', { name: 'Skills' }).click();
    await expect(page.getByText('Debug Build Failure').first()).toBeVisible();
    await expect(page.getByText('Correct Grammar').first()).toBeVisible();
    await expect(page.getByText('Android/iOS SDK Parity Analysis')).toHaveCount(0);
    await nav.getByRole('button', { name: 'Tasks' }).click();
    await expect(page.getByRole('heading', { name: 'Tasks' })).toBeVisible();
    await nav.getByRole('button', { name: 'Activity' }).click();
    await expect(page.getByText(/FRIDAY .* started/).first()).toBeVisible();
    await expect(nav.getByRole('button', { name: 'SDK Parity' })).toHaveCount(0);
    await nav.getByRole('button', { name: 'Settings' }).click();
    await expect(page.getByText('No API key configured.')).toBeVisible();
    await page.getByRole('button', { name: 'Appearance' }).click();
    await page.getByRole('radio', { name: 'violet' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-accent', 'violet');
  } finally {
    await app.close();
  }
});

test('a chat attempt without credentials shows an actionable error', async () => {
  const { app, page } = await launch();
  try {
    await page.getByRole('button', { name: 'New conversation' }).first().click();
    await page.getByLabel('Message FRIDAY').fill('Hello FRIDAY');
    await page.getByLabel('Send message').click();
    await expect(page.getByRole('alert')).toContainText('No Anthropic API key is configured', { timeout: 15_000 });
  } finally {
    await app.close();
  }
});

test('a memory saved in the UI persists across restarts and is written to MEMORY.md', async () => {
  let { app, page } = await launch();
  try {
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Memory', exact: true }).click();
    await page.getByRole('button', { name: 'Add memory' }).click();
    await page.getByRole('dialog').locator('textarea').fill('Prefer Kotlin coroutines over RxJava in new Android code');
    await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Prefer Kotlin coroutines over RxJava in new Android code')).toBeVisible();
  } finally {
    await app.close();
  }
  expect(readFileSync(path.join(dataDir, 'brain/MEMORY.md'), 'utf8')).toContain('Prefer Kotlin coroutines over RxJava in new Android code');

  ({ app, page } = await launch());
  try {
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Memory', exact: true }).click();
    await page.getByLabel('Search memory').fill('coroutines');
    await expect(page.getByText('Prefer Kotlin coroutines over RxJava in new Android code')).toBeVisible();
  } finally {
    await app.close();
  }
});

test('creates and loads a JARVIS memory chip with its own identity and memory', async () => {
  const { app, page } = await launch();
  try {
    await expect(page.getByTestId('chip-name')).toHaveText('FRIDAY');
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Memory chips' }).click();
    await page.getByRole('button', { name: 'New chip' }).click();
    await page.getByRole('dialog').getByPlaceholder('JARVIS').fill('JARVIS');
    await page.getByRole('dialog').getByRole('button', { name: 'Create chip' }).click();
    const card = page.getByTestId('chip-card').filter({ hasText: 'JARVIS' });
    await expect(card).toBeVisible();
    expect(readFileSync(path.join(chipsDir, 'jarvis', 'brain', 'SOUL.md'), 'utf8')).toContain('You are JARVIS');

    await card.getByRole('button', { name: 'Load' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Load chip' }).click();
    await expect(page.getByTestId('chip-name')).toHaveText('JARVIS', { timeout: 15_000 });
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getTitle())).toBe('JARVIS — FRIDAY');

    // JARVIS starts with default knowledge only: FRIDAY's memory is not here.
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Memory', exact: true }).click();
    await expect(page.getByText('No long-term memories yet')).toBeVisible();

    // Switch back to FRIDAY.
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Memory chips' }).click();
    await page.getByTestId('chip-card').filter({ hasText: 'FRIDAY' }).getByRole('button', { name: 'Load' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Load chip' }).click();
    await expect(page.getByTestId('chip-name')).toHaveText('FRIDAY', { timeout: 15_000 });
  } finally {
    await app.close();
  }
});

test('boots the chip, opens the command palette and the Quick Ask HUD', async () => {
  const { app, page } = await launch();
  try {
    // Boot sequence for a new session; Esc skips it.
    const boot = page.getByTestId('boot-sequence');
    if (await boot.isVisible().catch(() => false)) {
      await page.keyboard.press('Escape');
      await expect(boot).toBeHidden();
    }
    // ⌘K palette navigates.
    await page.keyboard.press('Meta+k');
    await page.getByLabel('Command', { exact: true }).fill('routines');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Routines & reminders' })).toBeVisible();

    // Quick Ask HUD is a separate always-on-top window.
    await page.evaluate(() => window.friday.invoke('window:quickAsk', { show: true }));
    await expect.poll(() => app.windows().length).toBe(2);
    const quick = app.windows().find((w) => w.url().includes('#quick'))!;
    await expect(quick.getByTestId('quick-ask')).toBeVisible();
    await expect(quick.getByLabel('Quick question')).toBeVisible();
    const onTop = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.isAlwaysOnTop() && w.isVisible()));
    expect(onTop).toBe(true);
    await quick.keyboard.press('Escape');
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.isVisible()).length)).toBe(1);
  } finally {
    await app.close();
  }
});

test('a shortcut notification shows a FRIDAY banner that opens the shortcut when clicked', async () => {
  const { app, page } = await launch();
  try {
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Shortcuts', exact: true }).click();
    await page.getByRole('button', { name: /New shortcut/ }).first().click();
    await page.getByRole('menuitem', { name: /Blank shortcut/ }).click();
    await page.getByLabel('Shortcut name').fill('Ping');
    await page.getByRole('button', { name: 'Add step' }).click();
    await page.getByRole('menuitem', { name: /Show notification/ }).click();
    await page.getByLabel('Title').fill('Hello from Ping');
    await page.getByLabel('Message').fill('Click me');
    await page.getByRole('button', { name: 'Save shortcut' }).click();
    await page.getByRole('button', { name: 'Run Ping' }).click();
    await page.getByRole('button', { name: /Allow & run/ }).click();

    const banner = await app.waitForEvent('window', { predicate: (w) => w.url().includes('#banner'), timeout: 15_000 });
    await expect(banner.getByTestId('banner')).toContainText('Hello from Ping');
    await expect(banner.getByTestId('banner')).toContainText('Click me');
    // Leave the shortcuts screen, then click the banner: FRIDAY opens the shortcut.
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Dashboard', exact: true }).click();
    const closed = banner.waitForEvent('close');
    await banner.getByRole('button', { name: /Open in FRIDAY/ }).click();
    await closed;
    await expect(page.getByRole('complementary', { name: 'Shortcut details' })).toContainText('Ping');
  } finally {
    await app.close();
  }
});
