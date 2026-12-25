// Particle dashboard: draws, reacts to the pointer, keeps its settings, and shows real results only.
// Usage: node e2e/cockpit.cjs [baseURL] [screenshotDir]
const { chromium, devices } = require('playwright');
const fs = require('fs');
const BASE = process.argv[2] || 'http://localhost:4173/';
const OUT = process.argv[3] || 'screenshots';
const check = (ok, why) => { if (!ok) throw new Error(why); };
const step = (n) => console.log('✓', n);

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const errors = [];
  const watch = (p) => {
    p.setDefaultTimeout(12000);
    p.on('pageerror', (e) => errors.push(e.message));
    p.on('console', (m) => m.type() === 'error' && !m.text().startsWith('Failed to load resource') && errors.push(m.text()));
  };
  let page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  watch(page);
  await page.goto(BASE);
  await page.waitForSelector('.ck-stage canvas');
  check(!(await page.locator('.ck-nogl').count()), 'WebGL did not start');
  // Every visible button of the stage must be the one a click would reach.
  const covered = (p) => p.evaluate(() => [...document.querySelectorAll('.ck-shapes button, .ck-actions button, .ck-tools button, .ck-top button')].filter((b) => {
    const r = b.getBoundingClientRect();
    const x = r.left + r.width / 2;
    if (x > innerWidth) return false; // reached by scrolling the row
    return !b.contains(document.elementFromPoint(x, r.top + r.height / 2)) && !b.disabled;
  }).map((b) => b.textContent));
  const saved = (k) => page.evaluate((key) => JSON.parse(localStorage.getItem('ms.settings')).visual[key], k);
  // Share of lit pixels in a box of the stage, from a real screenshot decoded by the page.
  const lit = async (fx, fy, fw, fh) => {
    const b = await page.locator('.ck-stage canvas').boundingBox();
    const png = await page.screenshot({ clip: { x: b.x + b.width * fx, y: b.y + b.height * fy, width: b.width * fw, height: b.height * fh } });
    return page.evaluate(async (src) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const x = c.getContext('2d');
      x.drawImage(img, 0, 0);
      const d = x.getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 90) n++;
      return n / (d.length / 4);
    }, 'data:image/png;base64,' + png.toString('base64'));
  };
  await page.waitForTimeout(3500);
  check((await lit(0.3, 0.25, 0.4, 0.5)) > 0.02, 'nothing drawn');
  await page.screenshot({ path: `${OUT}/ck-tore.png` });
  for (const width of [1920, 1440, 1180, 1024]) {
    await page.setViewportSize({ width, height: width > 1200 ? 900 : 720 });
    await page.waitForTimeout(250);
    const bad = await covered(page);
    check(!bad.length, `covered buttons at ${width}px: ${bad}`);
    if (width === 1024) await page.screenshot({ path: `${OUT}/ck-small.png` });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  step('PC layout, particles drawn');
  // Performance panel: sixteen labelled figures, none cut, and a dash rather than an invented value.
  const perf = await page.evaluate(() => [...document.querySelectorAll('.ck-perf dl > div')].map((d) => [d.querySelector('dt').textContent, d.querySelector('dd').textContent, d.querySelector('dt').scrollWidth > d.querySelector('dt').clientWidth + 1]));
  const value = (k) => perf.find(([n]) => n === k)?.[1];
  check(perf.length === 16 && perf.every(([, v, cut]) => v && !cut) && Number(value('Détectés / s')) > 0 && value('Décision → confirmation') === '—' && value('Achats tentés') === '0', 'performance panel: ' + JSON.stringify(perf));
  step('performance panel: 16 figures, a dash where nothing was measured');


  for (const [name, palette] of [['Envol', 'Braise'], ['Vague', 'Lagon'], ['Strates', 'Craie'], ['Essaim', 'Cuivre'], ['Galaxie', 'Ultraviolet'], ['Sphère', 'Sniper'], ['Hélice', 'Lagon'], ['Marché', 'Sniper']]) {
    if (!(await page.locator('.ck-custom').count())) await page.getByRole('button', { name: 'Personnaliser' }).click();
    await page.locator('.ck-palettes button', { hasText: palette }).click();
    await page.getByRole('button', { name: 'Fermer la personnalisation' }).click();
    await page.locator('.ck-shapes button', { hasText: name }).click();
    await page.waitForTimeout(1600);
    check((await lit(0.2, 0.2, 0.6, 0.6)) > 0.01, name + ' not drawn');
    await page.locator('.ck-stage').screenshot({ path: `${OUT}/ck-shape-${name.normalize('NFD').replace(/[^a-zA-Z]/g, '').toLowerCase()}.png` });
  }
  step('9 shapes, palettes');

  await page.locator('.ck-shapes button', { hasText: 'Sphère' }).click();
  await page.getByRole('button', { name: 'Repousser' }).click();
  await page.waitForTimeout(2500);
  const b = await page.locator('.ck-stage canvas').boundingBox();
  const cx = b.x + b.width / 2, cy = b.y + b.height / 2;
  const before = await lit(0.46, 0.44, 0.08, 0.12);
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.waitForTimeout(1500);
  const pushed = await lit(0.46, 0.44, 0.08, 0.12);
  await page.screenshot({ path: `${OUT}/ck-push.png` });
  await page.mouse.up();
  await page.mouse.move(b.x + 5, b.y + b.height * 0.5);
  check(pushed < before * 0.5, `pushing should clear the centre: ${before} → ${pushed}`);
  step(`pointer pushes particles away (${(before * 100).toFixed(0)} % → ${(pushed * 100).toFixed(0)} % lit under it)`);

  await page.getByRole('button', { name: 'Déplacer' }).click();
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 150, cy - 40, { steps: 8 });
  await page.mouse.up();
  check((await saved('offsetX')) > 0.1, 'moved position not saved: ' + (await saved('offsetX')));
  step('whole shape moved by hand, position saved');

  await page.getByRole('button', { name: 'Personnaliser' }).click();
  await page.locator('.ck-palettes button', { hasText: 'Perso' }).click();
  await page.locator('.ck-colors input').nth(1).fill('#ffee00');
  await page.getByRole('button', { name: 'Anneaux' }).click();
  await page.getByLabel('Nombre').fill('9000');
  await page.getByLabel('Taille').fill('4');
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${OUT}/ck-custom.png` });
  await page.reload();
  await page.waitForSelector('.ck-stage canvas');
  check((await saved('colorB')) === '#ffee00' && (await saved('point')) === 'ring' && (await saved('count')) === 9000, 'look not kept');
  step('custom colours, style and count kept after a reload');
  await page.getByRole('button', { name: 'Personnaliser' }).click();
  await page.getByRole('button', { name: 'Tout réinitialiser' }).click();
  await page.getByRole('button', { name: 'Fermer la personnalisation' }).click();

  await page.close();
  page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  watch(page);
  await page.goto(BASE);
  await page.waitForSelector('.ck-stage canvas');
  await page.waitForTimeout(2500);

  // Loose rules so the bot buys at once and sells after a second: the big number must equal the ledger.
  await page.evaluate(() => localStorage.setItem('ms.settings', JSON.stringify({
    security: { enabled: false },
    strategy: { minLiquidityUSD: 0, minVolumeUSD: 0, maxTokenAgeMinutes: 0, minPriceChange5mPercent: -100, minBuyRatio: 0, minTxns5m: 0, quickMaxHoldMinutes: 0.02, gemEnabled: false },
  })));
  await page.reload();
  await page.waitForSelector('.ck-stage canvas');
  await page.waitForTimeout(1500);
  await page.evaluate(() => {
    window.shown = [];
    new MutationObserver(() => {
      const t = document.querySelector('.ck-result strong')?.textContent;
      if (t && window.shown.at(-1) !== t) window.shown.push(t);
    }).observe(document.querySelector('.ck-result'), { childList: true, subtree: true });
  });
  const sales = () => page.evaluate(() => JSON.parse(localStorage.getItem('ms.paper')).ledger.trades.filter((t) => t.side === 'sell'));
  const had = (await sales()).length;
  await page.getByRole('button', { name: 'Démarrer le bot' }).click();
  await page.waitForSelector('.ck-result strong', { timeout: 30000 });
  await page.waitForTimeout(350);
  await page.screenshot({ path: `${OUT}/ck-result.png` });
  const shown = (await page.evaluate(() => window.shown))[0];
  const news = (await sales()).slice(had);
  const first = news.filter((t) => t.timestamp === news[0].timestamp).reduce((x, t) => x + t.realizedPNLSOL, 0);
  check(first > 0 === shown.startsWith('+') && Math.abs(Number(shown.replace(/[^0-9.]/g, '')) - Math.abs(first) * 180) < Math.abs(first) * 6 + 0.02, `shown ${shown}, ledger ${first} SOL`);
  check(await page.locator('.ck-flag', { hasText: 'SOL virtuels' }).isVisible(), 'paper money must be labelled');
  step(`sale shown in big: ${shown} = ${first.toFixed(5)} SOL in the ledger`);
  await page.getByRole('button', { name: 'Arrêter le bot' }).click();

  const phone = await (await browser.newContext({ ...devices['iPhone 14 Pro'] })).newPage();
  watch(phone);
  await phone.goto(BASE);
  await phone.waitForTimeout(3500);
  await phone.screenshot({ path: `${OUT}/ck-phone.png` });
  const wide = await phone.evaluate(() => document.documentElement.scrollWidth > innerWidth || document.querySelector('.ck').scrollWidth > innerWidth);
  check(!wide, 'horizontal overflow on phone');
  const bad = await covered(phone);
  check(!bad.length, 'covered buttons on phone: ' + bad);
  await phone.getByRole('button', { name: 'Personnaliser' }).tap();
  await phone.locator('.ck-palettes button', { hasText: 'Braise' }).tap();
  await phone.waitForTimeout(500);
  await phone.screenshot({ path: `${OUT}/ck-phone-custom.png` });
  const boxes = await phone.evaluate(() => ['.ck-stage', '.ck-custom'].map((q) => { const r = document.querySelector(q).getBoundingClientRect(); return [r.top, r.bottom]; }));
  check(boxes[0][0] >= 0 && boxes[0][1] - boxes[0][0] > 200 && boxes[0][1] <= boxes[1][0] + 1, 'the sculpture must stay visible above the settings: ' + JSON.stringify(boxes));
  await phone.getByRole('button', { name: 'Fermer la personnalisation' }).tap();
  await phone.getByRole('button', { name: 'Plein écran' }).tap();
  await phone.waitForTimeout(400);
  check(!(await phone.locator('.nav').isVisible()), 'full view should hide the menu');
  await phone.getByRole('button', { name: 'Quitter' }).tap();
  check(await phone.locator('.nav').isVisible(), 'the menu should come back');
  step('phone layout');

  check(!errors.length, errors.join('\n'));
  console.log('no console errors');
  await browser.close();
})().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
