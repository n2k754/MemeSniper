// What only matters on a phone: one-screen layout, two-finger zoom, screen kept on, pause reported.
// Usage: node e2e/iphone.cjs [baseURL] [screenshotDir]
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
  for (const name of ['iPhone SE', 'iPhone 14 Pro', 'iPhone 14 Pro Max']) {
    const ctx = await browser.newContext({ ...devices[name] });
    // Headless browsers may refuse the real lock: record what the app asks for.
    await ctx.addInitScript(() => {
      window.locks = [];
      Object.defineProperty(navigator, 'wakeLock', { value: { request: async () => {
        const l = { released: false, release: async () => { l.released = true; } };
        window.locks.push(l);
        return l;
      } } });
      const real = Date.now;
      window.skew = 0;
      Date.now = () => real() + window.skew;
    });
    const p = await ctx.newPage();
    p.setDefaultTimeout(12000);
    p.on('pageerror', (e) => errors.push(e.message));
    await p.goto(BASE);
    await p.waitForSelector('.ck-stage canvas');
    await p.waitForTimeout(2500);
    const slug = name.replace(/ /g, '-').toLowerCase();
    await p.screenshot({ path: `${OUT}/${slug}.png` });
    const fit = await p.evaluate(() => {
      const r = (q) => document.querySelector(q).getBoundingClientRect();
      const small = [...document.querySelectorAll('.ck-stage button:not(.ck-label), .ck-run, .ck-bell, .ck-sos')].filter((b) => b.getBoundingClientRect().height < 36).map((b) => b.textContent);
      return { tools: r('.ck-tools').bottom, nav: r('.nav').top, top: r('.ck-top').height, stage: r('.ck-stage').height, wide: document.querySelector('.ck').scrollWidth > innerWidth, small,
        run: r('.ck-run').right <= innerWidth, bell: r('.ck-bell').right <= innerWidth, sos: r('.ck-sos').right <= innerWidth };
    });
    check(fit.tools <= fit.nav && fit.stage >= 300 && fit.top < 155 && !fit.wide && !fit.small.length && fit.run && fit.bell && fit.sos, `${name}: ${JSON.stringify(fit)}`);
    step(`${name}: everything on one screen, sculpture ${Math.round(fit.stage)} px high`);

    if (name === 'iPhone 14 Pro') {
      const zoom = () => p.evaluate(() => JSON.parse(localStorage.getItem('ms.settings') ?? '{}').visual?.zoom ?? 1);
      const b = await p.locator('.ck-stage canvas').boundingBox();
      const cdp = await ctx.newCDPSession(p);
      const x = b.x + b.width / 2, y = b.y + b.height / 2;
      const touch = (type, d) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: d ? [{ x: x - d, y, id: 1 }, { x: x + d, y, id: 2 }] : [] });
      await touch('touchStart', 40);
      for (const d of [50, 60, 70, 80]) await touch('touchMove', d);
      await touch('touchEnd');
      await p.waitForTimeout(300);
      check(Math.abs((await zoom()) - 2) < 0.15, 'two fingers twice as far apart should double the zoom: ' + (await zoom()));
      step(`two-finger zoom ×${await zoom()}`);

      await p.getByRole('button', { name: 'Démarrer le bot' }).tap();
      await p.waitForFunction(() => window.locks.length === 1 && !window.locks[0].released);
      await p.waitForSelector('.toast');
      const reach = await p.evaluate(() => { const b = document.querySelector('.ck-run'), r = b.getBoundingClientRect(); return b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); });
      check(reach, 'a notification covers the stop button');
      await p.evaluate(() => { window.skew = 5 * 60_000; });
      await p.locator('.ck-log', { hasText: 'Le bot était en pause pendant 5m' }).waitFor();
      await p.screenshot({ path: `${OUT}/${slug}-pause.png` });
      await p.getByRole('button', { name: 'Arrêter le bot' }).tap();
      await p.waitForFunction(() => window.locks[0].released);
      step('screen kept on while the bot runs, 5 min pause reported');
    }
    await ctx.close();
  }
  check(!errors.length, errors.join('\n'));
  console.log('no page errors');
  await browser.close();
})().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
