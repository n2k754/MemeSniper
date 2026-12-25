// Drives the real PC app: PC layout, encrypted wallet, bot running while minimized, data kept after a restart.
// Usage: node e2e/app.cjs [path to a packaged executable]
const { _electron } = require('playwright');
const fs = require('fs');
const os = require('os');
const path = require('path');

const exe = process.argv[2];
const OUT = path.join(__dirname, '..', 'screenshots');
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'memesniper-e2e-'));
const TEST_KEY = '[' + Array.from({ length: 32 }, (_, i) => i + 1).join(',') + ']'; // throwaway, never funded
const step = (n) => console.log('✓', n);
const check = (ok, why) => { if (!ok) throw new Error(why); };

const args = [`--user-data-dir=${data}`, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])];
const launch = () => _electron.launch(exe ? { executablePath: exe, args } : { args: [path.join(__dirname, '..'), ...args], executablePath: require('electron') });
// The main process answers before any window dialog can block it.
const quit = async (a) => { await a.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.destroy())); await a.close().catch(() => {}); };

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  let a = await launch();
  let page = await a.firstWindow();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !m.text().startsWith('Failed to load resource') && errors.push(m.text()));
  await page.waitForSelector('.ck-stage canvas');
  const env = await page.evaluate(() => ({ origin: location.origin, secure: isSecureContext, node: typeof window.require, bridge: Object.keys(window.memesniper) }));
  check(env.origin === 'app://memesniper' && env.secure && env.node === 'undefined', JSON.stringify(env));
  check((await page.locator('.nav').boundingBox()).height > 500, 'sidebar expected');
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${OUT}/pc-1-home.png` });
  step('PC layout in a secure, isolated window');

  // A first paper position: the dashboard ties it to the particles.
  check(await page.getByText('Aucune position ouverte.').isVisible(), 'a new account must start without invented trades');
  await page.getByRole('button', { name: 'SCANNER' }).click();
  await page.waitForSelector('.term-row:not(.term-head)');
  await page.locator('.term-row:not(.term-head)').first().click();
  await page.getByRole('button', { name: /^Acheter / }).click();
  await page.waitForSelector('.toast');
  await page.getByRole('button', { name: 'Fermer' }).click();
  await page.getByRole('button', { name: 'HOME' }).click();
  await page.waitForSelector('.ck-lines line', { state: 'attached' });
  await page.waitForTimeout(600);

  // The particle dashboard draws, and rests while the window is minimized.
  check(!(await page.locator('.ck-nogl').count()), 'no particles: ' + (await page.locator('.ck-nogl').allInnerTexts()));
  const drawing = () => page.evaluate(async () => {
    const line = document.querySelector('.ck-lines line');
    const at = () => line.getAttribute('x1') + ',' + line.getAttribute('y1');
    const before = at();
    await new Promise((r) => setTimeout(r, 700));
    return at() !== before;
  });
  // Without a window manager (xvfb) the system never reports the change: send the event ourselves there.
  const win = async (fn) => {
    const reported = await a.evaluate(async ({ BrowserWindow }, f) => {
      const w = BrowserWindow.getAllWindows()[0];
      let seen = false;
      w.once(f, () => { seen = true; });
      w[f]();
      await new Promise((r) => setTimeout(r, 600));
      const real = seen;
      if (!real) w.emit(f);
      return real;
    }, fn);
    check(reported || process.platform === 'linux', fn + ' was not reported by the system');
    console.log(`  ${fn}: ${reported ? 'reported by the system' : 'event sent by the test'}`);
  };
  check(await drawing(), 'the particles should move');
  await win('minimize');
  await page.waitForTimeout(400);
  check(!(await drawing()), 'the particles should rest while minimized');
  await win('restore');
  await page.waitForTimeout(600);
  check(await drawing(), 'the particles should move again');
  step('particle dashboard, at rest while minimized');

  await page.getByRole('button', { name: 'SETTINGS' }).click();
  await page.getByRole('button', { name: 'Importer un wallet' }).click();
  await page.locator('textarea').fill(TEST_KEY);
  await page.getByRole('button', { name: "Vérifier l'adresse" }).click();
  await page.getByPlaceholder(/Mot de passe \(/).fill('test-password-123');
  await page.getByPlaceholder('Confirmer le mot de passe').fill('test-password-123');
  await page.getByRole('button', { name: /Chiffrer et enregistrer/ }).click();
  await page.waitForSelector('text=VERROUILLÉ', { timeout: 30000 });
  await page.screenshot({ path: `${OUT}/pc-2-settings.png` });
  step('wallet imported and encrypted');

  await page.getByRole('button', { name: 'SCANNER' }).click();
  await page.waitForSelector('.term-row:not(.term-head)');
  await page.locator('.term-row:not(.term-head)').first().click();
  await page.waitForSelector('.sheet .chart');
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${OUT}/pc-3-scanner.png` });
  await page.getByRole('button', { name: 'Fermer' }).click();

  await page.getByRole('button', { name: 'SNIPER' }).click();
  await page.getByRole('button', { name: 'Démarrer le bot' }).click();
  await page.getByRole('button', { name: 'Arrêter le bot' }).waitFor();
  const cycle = () => page.evaluate(() => document.body.innerText.match(/Dernier cycle (\S+)/)?.[1]);
  await page.waitForTimeout(1500);
  await a.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].minimize());
  const beats = await page.evaluate(async () => {
    const seen = new Set();
    const end = Date.now() + 8000;
    while (Date.now() < end) {
      seen.add(document.body.innerText.match(/Dernier cycle (\S+)/)?.[1]);
      await new Promise((r) => setTimeout(r, 200));
    }
    return seen.size;
  });
  check(beats >= 7, `bot slowed down while minimized: ${beats} cycles in 8 s`);
  await a.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].restore());
  check(await cycle(), 'no cycle');
  step(`bot keeps its pace while minimized (${beats} cycles in 8 s)`);
  await page.waitForTimeout(Number(process.env.BOT_MS ?? 5000));
  await page.screenshot({ path: `${OUT}/pc-4-sniper.png` });

  // Closing while the bot runs asks first; "Garder ouvert" keeps the window.
  const asked = await a.evaluate(({ BrowserWindow, dialog }) => {
    let n = 0;
    dialog.showMessageBoxSync = () => { n++; return 0; };
    BrowserWindow.getAllWindows()[0].close();
    return { n, open: BrowserWindow.getAllWindows().length };
  });
  check(asked.n === 1 && asked.open === 1, 'close should ask while the bot runs: ' + JSON.stringify(asked));
  await page.getByRole('button', { name: 'Arrêter le bot' }).click();
  step('closing asks for confirmation while the bot runs');

  await page.waitForTimeout(500);
  await quit(a);
  a = await launch();
  page = await a.firstWindow();
  await page.waitForSelector('.nav');
  await page.getByRole('button', { name: 'SETTINGS' }).click();
  check(await page.getByText('VERROUILLÉ').isVisible(), 'wallet lost after restart');
  step('restart: wallet kept, locked again');
  await quit(a);
  check(!errors.length, errors.join('\n'));
  console.log('no console errors');
  process.exit(0);
})().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
