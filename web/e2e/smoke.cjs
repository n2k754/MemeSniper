// End-to-end smoke test on an emulated iPhone: every tab, token detail, paper buy/sell, bot, wallet import/unlock.
// Usage: node e2e/smoke.cjs [baseURL] [screenshotDir]
const { chromium, devices } = require('playwright');
const fs = require('fs');

const BASE = process.argv[2] || 'http://localhost:4173/';
const OUT = process.argv[3] || 'screenshots';
// Throwaway key generated for this test only (never funded).
const TEST_KEY = '[' + Array.from({ length: 32 }, (_, i) => i + 1).join(',') + ']';

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices['iPhone 14 Pro'], deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  // External APIs may be unreachable from CI sandboxes; the app must handle that, so network failures are not test errors.
  page.on('console', (m) => m.type() === 'error' && !m.text().startsWith('Failed to load resource') && errors.push('console: ' + m.text()));
  const shot = (n) => page.screenshot({ path: `${OUT}/${n}.png` });
  const step = (n) => console.log('✓', n);

  await page.goto(BASE);
  await page.waitForSelector('.nav');
  await page.waitForTimeout(1500);
  await shot('1-home');
  if (!(await page.getByText('Valeur du compte').isVisible())) throw new Error('dashboard missing');
  step('dashboard');

  await page.getByRole('button', { name: 'SCANNER' }).click();
  await page.waitForSelector('.term-row:not(.term-head)');
  const rows = await page.locator('.term-row:not(.term-head)').count();
  if (rows < 5) throw new Error('scanner rows ' + rows);
  await shot('2-scanner');
  step(`scanner (${rows} tokens)`);

  await page.locator('.term-row:not(.term-head)').first().click();
  await page.waitForSelector('.sheet .chart');
  await page.waitForTimeout(500);
  await shot('3-token');
  await page.getByRole('button', { name: /^Acheter / }).click();
  await page.waitForSelector('.toast');
  await page.waitForTimeout(400);
  await shot('4-token-bought');
  if (!(await page.locator('.btn.ghost-red', { hasText: 'TOUT' }).isVisible())) throw new Error('no position after buy');
  await page.getByRole('button', { name: '50 %' }).click();
  step('token detail: paper buy + partial sell');
  await page.getByRole('button', { name: 'Fermer' }).click();

  await page.getByRole('button', { name: 'SNIPER' }).click();
  await page.getByRole('button', { name: 'Démarrer le bot' }).click();
  await page.waitForTimeout(3500);
  await shot('5-sniper-running');
  if (!(await page.getByRole('button', { name: 'Arrêter le bot' }).isVisible())) throw new Error('bot did not start');
  step('bot started');

  await page.getByRole('button', { name: 'POSITIONS' }).click();
  await page.waitForTimeout(300);
  await shot('6-positions');
  const sellAll = page.getByRole('button', { name: 'VENDRE TOUT' }).first();
  if (await sellAll.count()) {
    await sellAll.click();
    await page.getByRole('button', { name: /Confirmer/ }).click();
    step('manual sell from positions');
  }
  await page.getByRole('button', { name: 'Fermées' + '' }).or(page.getByText(/^Fermées/)).first().click();
  await page.waitForTimeout(200);
  await shot('7-positions-closed');

  await page.getByRole('button', { name: 'SNIPER' }).click();
  await page.getByRole('button', { name: 'Arrêter le bot' }).click();
  step('bot stopped');

  await page.getByRole('button', { name: 'SETTINGS' }).click();
  await shot('8-settings');
  await page.getByRole('button', { name: 'Importer un wallet' }).click();
  await page.locator('textarea').fill(TEST_KEY);
  await page.getByRole('button', { name: "Vérifier l'adresse" }).click();
  await page.waitForSelector('.sheet .addr');
  const address = await page.locator('.sheet .addr').first().innerText();
  await page.getByPlaceholder(/Mot de passe \(/).fill('test-password-123');
  await page.getByPlaceholder('Confirmer le mot de passe').fill('test-password-123');
  await shot('9-import');
  await page.getByRole('button', { name: /Chiffrer et enregistrer/ }).click();
  await page.waitForSelector('text=VERROUILLÉ', { timeout: 15000 });
  const vault = await page.evaluate(() => localStorage.getItem('ms.vault'));
  if (!vault || vault.includes('"secret') || !vault.includes(address)) throw new Error('vault not stored as expected');
  step('wallet imported and encrypted: ' + address);

  await page.getByRole('button', { name: 'Déverrouiller' }).click();
  await page.getByPlaceholder('Mot de passe du wallet').fill('wrong-password');
  await page.getByRole('button', { name: 'Déverrouiller' }).last().click();
  await page.waitForSelector('text=Mot de passe incorrect.', { timeout: 15000 });
  await page.getByPlaceholder('Mot de passe du wallet').fill('test-password-123');
  await page.getByRole('button', { name: 'Déverrouiller' }).last().click();
  await page.waitForSelector('text=/jusqu\'à/', { timeout: 15000 });
  step('wrong password rejected, right one unlocks');

  await page.getByRole('switch', { name: 'Trading réel' }).click();
  await page.waitForSelector('text=Avant le trading réel');
  await shot('10-risk');
  await page.getByRole('button', { name: 'Fermer' }).click();
  step('live trading requires the risk acknowledgement');

  await page.reload();
  await page.waitForSelector('.nav');
  await page.getByRole('button', { name: 'SETTINGS' }).click();
  if (!(await page.getByText('VERROUILLÉ').isVisible())) throw new Error('wallet should be locked after reload');
  step('reload: wallet persisted and locked again');

  await page.getByRole('button', { name: 'HOME' }).click();
  await page.getByRole('button', { name: 'Notifications' }).click();
  await page.waitForTimeout(300);
  await shot('11-notifications');
  step('notifications');

  console.log(errors.length ? 'ERRORS:\n' + errors.join('\n') : 'no console errors');
  await browser.close();
  process.exit(errors.length ? 1 : 0);
})().catch((e) => {
  console.error('FAILED:', e.message);
  process.exit(1);
});
