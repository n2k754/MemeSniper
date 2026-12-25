// Live-trading pipeline test in a real browser, with DexScreener, Jupiter and the Solana RPC mocked.
// Checks: wallet import → enable live → quote → confirmation → unlock → signature → send → confirm → ledger,
// that the transaction the app sends carries a valid Ed25519 signature from the imported wallet,
// and that liquidity pulled on the chain or the emergency stop really sells.
// Usage: node e2e/live.cjs [baseURL] [screenshotDir] [orders|emergency] (both halves by default; they can run side by side)
const { chromium, devices } = require('playwright');
const fs = require('fs');

const BASE = process.argv[2] || 'http://localhost:4173/';
const OUT = process.argv[3] || 'screenshots';
const PART = process.argv[4];
const SEED = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const TEST_KEY = '[' + [...SEED].join(',') + ']';
const WSOL = 'So11111111111111111111111111111111111111112';
const RPC = 'https://rpc.test/?api-key=SECRETKEY';
// A real liquidity withdrawal captured on mainnet; the test token uses its pool.
const WITHDRAW = require('../tests/real-events.json').find((e) => e.kind === 'withdraw').data;
const MINT = '7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr';
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type, x-api-key', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' };

(async () => {
  const { ed25519 } = await import('@noble/curves/ed25519.js');
  const { base58, base64 } = await import('@scure/base');
  const owner = ed25519.getPublicKey(SEED);
  const ownerAddr = base58.encode(owner);

  const POOL = base58.encode(base64.decode(WITHDRAW).slice(96, 128));
  let nonce = 0;
  const effects = new Map();
  let socket;
  const subs = new Map();
  const chain = { lamports: 1_000_000_000n, units: 0n, sent: [] };
  const unsignedTx = () => {
    const b = [1, ...new Array(64).fill(0), 0x80, 1, 0, 1, 2, ...owner, ...new Array(32).fill(9), ...new Array(32).fill(++nonce), 0, 0];
    return base64.encode(Uint8Array.from(b));
  };
  let lastQuote;
  // The DexScreener price and the price Jupiter really pays can differ.
  const price = { feed: 1, quote: 1 };

  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices['iPhone 14 Pro'], deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const step = (n) => console.log('✓', n);
  const json = (route, body) => route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify(body) });

  await page.route((u) => u.hostname === 'api.dexscreener.com', (route) => {
    const url = route.request().url();
    if (url.includes('token-profiles')) return json(route, [{ chainId: 'solana', tokenAddress: MINT }]);
    const pair = (base, quote, priceUsd, priceNative, liq) => ({
      chainId: 'solana', dexId: 'raydium', pairAddress: base === MINT ? POOL : 'PAIR' + base.slice(0, 4), baseToken: { address: base, name: base === WSOL ? 'Wrapped SOL' : 'Test Coin', symbol: base === WSOL ? 'SOL' : 'TEST' },
      quoteToken: { address: quote }, priceUsd, priceNative, liquidity: { usd: liq }, volume: { h24: 90_000, m5: 9_000 }, priceChange: { m5: 12, h1: 30, h24: 80 },
      txns: { m5: { buys: 50, sells: 20 }, h24: { buys: 900, sells: 500 } }, marketCap: 400_000, pairCreatedAt: Date.now() - 20 * 60_000,
    });
    if (url.includes(WSOL)) return json(route, [pair(WSOL, 'USDC', '200', '200', 5e7)]);
    return json(route, [pair(MINT, WSOL, String(0.0002 * price.feed), String(0.000001 * price.feed), 60_000)]);
  });

  await page.route((u) => u.hostname === 'lite-api.jup.ag', async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const url = new URL(req.url());
    if (url.pathname.startsWith('/tokens/')) return json(route, url.pathname.endsWith('/search') ? [{ id: MINT, name: 'Test Coin', symbol: 'TEST', dev: ownerAddr, holderCount: 900, liquidity: 60_000, organicScore: 60,
      audit: { mintAuthorityDisabled: true, freezeAuthorityDisabled: true, topHoldersPercentage: 15, devMints: 1 }, stats5m: { numTraders: 60 } }] : []);
    if (url.pathname.endsWith('/quote')) {
      const amount = BigInt(url.searchParams.get('amount'));
      const buy = url.searchParams.get('inputMint') === WSOL;
      const out = buy ? amount * 1_000_000n / 1_000n : (amount * BigInt(Math.round(price.quote * 1000))) / 1_000_000n; // 1e-6 SOL per token, 6 decimals
      lastQuote = { inputMint: url.searchParams.get('inputMint'), outputMint: url.searchParams.get('outputMint'), inAmount: String(amount), outAmount: String(out),
        otherAmountThreshold: String(out * 97n / 100n), swapMode: 'ExactIn', slippageBps: Number(url.searchParams.get('slippageBps')), priceImpactPct: '0.004', routePlan: [] };
      return json(route, lastQuote);
    }
    const body = JSON.parse(req.postData());
    if (body.userPublicKey !== ownerAddr) throw new Error('swap for wrong user');
    lastQuote = body.quoteResponse; // the order really sent, not the resale check quoted after it
    return json(route, { swapTransaction: unsignedTx() });
  });

  await page.route((u) => u.hostname === 'api.rugcheck.xyz', (route) => json(route, {
    mint: MINT, creator: ownerAddr, rugged: false, totalHolders: 900, token: { mintAuthority: null, freezeAuthority: null, supply: 1e15, decimals: 6 }, token_extensions: null, transferFee: { pct: 0 },
    topHolders: [{ address: 'a', owner: 'W1', pct: 3 }, { address: 'b', owner: 'W2', pct: 2 }], markets: [{ lp: { lpLockedPct: 100, quoteUSD: 30_000 } }], risks: [], knownAccounts: {},
  }));
  await page.routeWebSocket((u) => u.hostname === 'rpc.test', (ws) => {
    socket = ws;
    subs.clear();
    ws.onMessage((m) => {
      const { id, method, params } = JSON.parse(m);
      if (method === 'logsSubscribe') subs.set(params[0].mentions[0], id + 100);
      ws.send(JSON.stringify({ id, result: method === 'logsSubscribe' ? id + 100 : true }));
    });
  });
  // The public RPC refuses apps, as in reality.
  await page.route((u) => u.hostname === 'api.mainnet-beta.solana.com', (route) => route.fulfill({ status: 403, headers: cors, body: '{}' }));
  await page.route((u) => u.hostname === 'rpc.test', async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const { method, params } = JSON.parse(req.postData());
    switch (method) {
      case 'getBalance': return json(route, { result: { value: Number(chain.lamports) } });
      case 'getTokenAccountsByOwner':
        return json(route, { result: { value: params[1].programId.startsWith('Tokenkeg') && chain.units > 0n
          ? [{ account: { data: { parsed: { info: { mint: MINT, tokenAmount: { amount: String(chain.units), decimals: 6 } } } } } }] : [] } });
      case 'getSlot': return json(route, { result: 1000 });
      case 'getBlockHeight': return json(route, { result: 1000 });
      case 'getAccountInfo': return json(route, { result: { value: { data: { parsed: { type: 'mint', info: { decimals: 6, mintAuthority: null, freezeAuthority: null } } } } } });
      case 'simulateTransaction': chain.simulated = (chain.simulated ?? 0) + 1; return json(route, { result: { value: { err: null, logs: [] } } });
      case 'getTransaction': {
        const e = effects.get(params[0]);
        const bal = (n) => [{ mint: MINT, owner: ownerAddr, uiTokenAmount: { amount: String(n) } }];
        return json(route, { result: e ? { meta: { err: null, preBalances: [Number(e.was.lamports)], postBalances: [Number(e.now.lamports)], preTokenBalances: bal(e.was.units), postTokenBalances: bal(e.now.units) }, transaction: { message: { accountKeys: [{ pubkey: ownerAddr }] } } } : null });
      }
      case 'getTokenSupply': return json(route, { result: { value: { decimals: 6 } } });
      case 'sendTransaction': {
        const tx = base64.decode(params[0]);
        const sig = tx.slice(1, 65);
        const message = tx.slice(65);
        if (!ed25519.verify(sig, message, owner)) return json(route, { error: { code: -32003, message: 'signature verification failed' } });
        chain.sent.push(params[0]);
        const q = lastQuote;
        const was = { ...chain };
        if (q.inputMint === WSOL) { chain.lamports -= BigInt(q.inAmount) + 2_044_280n + 5_000n; chain.units += BigInt(q.outAmount); }
        else { chain.units -= BigInt(q.inAmount); chain.lamports += BigInt(q.outAmount) - 5_000n; }
        effects.set(base58.encode(sig), { was, now: { ...chain } });
        return json(route, { result: base58.encode(sig) });
      }
      case 'getSignatureStatuses': return json(route, { result: { value: [{ confirmationStatus: 'confirmed', err: null }] } });
      default: return json(route, { error: { code: -32601, message: 'unexpected ' + method } });
    }
  });

  await page.goto(BASE);
  await page.waitForSelector('.nav');

  // Import, enable live, switch to live data.
  await page.getByRole('button', { name: 'SETTINGS' }).click();
  await page.getByRole('button', { name: 'Importer un wallet' }).click();
  await page.locator('textarea').fill(TEST_KEY);
  await page.getByRole('button', { name: "Vérifier l'adresse" }).click();
  await page.getByPlaceholder(/Mot de passe \(/).fill('test-password-123');
  await page.getByPlaceholder('Confirmer le mot de passe').fill('test-password-123');
  await page.getByRole('button', { name: /Chiffrer et enregistrer/ }).click();
  await page.waitForSelector('text=VERROUILLÉ', { timeout: 20000 });
  await page.getByRole('switch', { name: 'Trading réel' }).click();
  for (const el of await page.locator('.sheet button.row').all()) await el.click();
  await page.getByRole('button', { name: /activer le trading réel/ }).click();
  await page.waitForSelector('text=/RPC public de Solana refuse/');
  await page.getByPlaceholder(/helius-rpc/).fill(RPC);
  await page.getByPlaceholder(/helius-rpc/).blur();
  await page.getByRole('button', { name: 'Tester' }).click();
  await page.waitForSelector('text=/Connecté/');
  await page.waitForSelector('text=1.0000 SOL', { timeout: 15000 });
  await page.getByRole('button', { name: 'DexScreener live' }).click();
  step('wallet imported, live trading enabled, balance 1 SOL read from RPC');

  if (PART !== 'emergency') {
  await page.getByRole('button', { name: 'SCANNER' }).click();
  await page.waitForSelector('.term-row:not(.term-head)', { timeout: 20000 });
  await page.locator('.term-row:not(.term-head)').first().click();
  await page.waitForSelector('text=Test Coin');
  await page.getByRole('button', { name: 'RÉEL' }).click();
  await page.getByLabel('Montant en SOL').fill('0.5');
  await page.getByRole('button', { name: /Obtenir une quote/ }).click();
  await page.waitForSelector('text=/plafond par trade/');
  step('guard: 0.5 SOL refused above the 0.1 SOL per-trade cap');

  await page.getByLabel('Montant en SOL').fill('0.05');
  await page.getByRole('button', { name: /Obtenir une quote/ }).click();
  await page.waitForSelector('text=Transaction réelle et irréversible');
  await page.screenshot({ path: `${OUT}/live-1-confirm.png` });
  if (chain.sent.length) throw new Error('sent before confirmation');
  await page.getByRole('button', { name: /Déverrouiller et acheter pour de vrai/ }).click();
  await page.getByPlaceholder('Mot de passe du wallet').fill('test-password-123');
  await page.getByRole('button', { name: 'Déverrouiller' }).last().click();
  await page.waitForSelector('text=Transaction confirmée.', { timeout: 20000 });
  await page.screenshot({ path: `${OUT}/live-2-confirmed.png` });
  if (chain.sent.length !== 1) throw new Error('expected one sent transaction');
  step('buy: confirmed only after explicit confirmation + password; signature verified by the mock RPC');

  const ledger = JSON.parse(await page.evaluate(() => localStorage.getItem('ms.live')));
  const buy = ledger.trades[0];
  if (ledger.positions.length !== 1 || buy.side !== 'buy' || Math.abs(buy.quantity - 50_000) > 1e-6 || Math.abs(buy.grossSOL - 0.05) > 1e-12)
    throw new Error('ledger wrong: ' + JSON.stringify(buy));
  if (Math.abs(buy.feeSOL - 0.00204928) > 1e-9) throw new Error('fee should be measured from balances: ' + buy.feeSOL);
  if (!buy.txSignature) throw new Error('no signature recorded');
  step(`ledger: 50 000 TEST for 0.05 SOL, measured fees ${buy.feeSOL} SOL, tx ${buy.txSignature.slice(0, 8)}…`);

  await page.locator('.btn.block', { hasText: 'Fermer' }).click();
  await page.locator('.btn.ghost-red', { hasText: 'TOUT' }).click();
  await page.waitForSelector('text=Transaction réelle et irréversible');
  await page.getByRole('button', { name: /vendre pour de vrai/ }).click();
  await page.waitForSelector('text=Transaction confirmée.', { timeout: 20000 });
  const after = JSON.parse(await page.evaluate(() => localStorage.getItem('ms.live')));
  const pos = after.positions[0];
  if (pos.status !== 'closed' || after.trades.length !== 2 || chain.units !== 0n) throw new Error('sell not booked: ' + JSON.stringify(pos));
  step(`sell: position closed, realized PNL ${pos.realizedPNLSOL.toFixed(6)} SOL`);
  await page.locator('.btn.block', { hasText: 'Fermer' }).click();
  await page.screenshot({ path: `${OUT}/live-3-after-sell.png` });
  await page.getByRole('button', { name: 'Fermer' }).click();

  // The bot needs its own permission, then trades live through the same pipeline.
  await page.getByRole('button', { name: 'SNIPER' }).click();
  await page.getByRole('button', { name: /RÉEL · SOL réels/ }).click();
  await page.waitForSelector('text=/Autorisez d.abord le bot/');
  await page.getByRole('button', { name: 'SETTINGS' }).click();
  await page.getByRole('switch', { name: 'Autoriser le bot en réel' }).click();
  await page.getByRole('button', { name: 'SNIPER' }).click();
  await page.getByRole('button', { name: /RÉEL · SOL réels/ }).click();
  await page.getByRole('button', { name: 'Démarrer le bot' }).click();
  await page.waitForSelector('text=/LIVE achat TEST/', { timeout: 30000 });
  await page.screenshot({ path: `${OUT}/live-4-bot.png` });
  const botLedger = JSON.parse(await page.evaluate(() => localStorage.getItem('ms.live')));
  const botBuy = botLedger.trades[2];
  if (chain.sent.length !== 3 || botBuy.reason !== 'strategyEntry' || Math.abs(botBuy.grossSOL - 0.1) > 1e-12)
    throw new Error('bot trade wrong: ' + JSON.stringify(botBuy));
  if (!botLedger.processedSignalIds.includes('entry:' + MINT)) throw new Error('signal not marked processed');
  await page.waitForTimeout(6500);
  if (chain.sent.length !== 3) throw new Error('bot re-entered the same signal');
  step('live bot: needs its own permission, buys capped at 0.1 SOL, never re-enters the same signal');

  // Fast sale: the feed shows +15 % but the pool does not pay it yet, so nothing is sold.
  price.feed = 1.15;
  await page.waitForTimeout(5000);
  if (chain.sent.length !== 3) throw new Error('sold on a feed price the quote did not confirm');
  await page.getByRole('button', { name: 'HOME' }).click();
  await page.locator('.ck-flag', { hasText: 'Argent réel' }).waitFor();
  price.quote = 1.15;
  const big = await page.waitForSelector('.ck-result .win strong', { timeout: 15000 });
  const bigText = await big.textContent();
  const chip = await page.locator('.ck-result span').textContent();
  await page.waitForSelector('text=/LIVE Vente rapide TEST/', { timeout: 15000 });
  const sold = JSON.parse(await page.evaluate(() => localStorage.getItem('ms.live'))).trades[3];
  if (sold.reason !== 'quickProfit' || !(sold.realizedPNLSOL > 0) || chain.units !== 0n) throw new Error('fast sale wrong: ' + JSON.stringify(sold));
  await page.screenshot({ path: `${OUT}/live-5-quick-sale.png` });
  if (chip.includes('paper') || !/^\+\$\d+\.\d\d$/.test(bigText)) throw new Error(`dashboard result wrong: ${bigText} ${chip}`);
  const solUSD = Number(bigText.slice(2)) / sold.realizedPNLSOL;
  if (!(solUSD > 20 && solUSD < 1000)) throw new Error(`dashboard shows ${bigText} for ${sold.realizedPNLSOL} SOL`);
  step(`dashboard: real sale shown in big, ${bigText} (${chip})`);
  await page.getByRole('button', { name: 'Arrêter le bot' }).click();
  step(`live bot: sells at once when the quote really pays, +${sold.realizedPNLSOL.toFixed(4)} SOL, and not before`);

  }
  if (PART !== 'orders') {
  // Liquidity pulled on the chain: the bot leaves within seconds, without waiting for the price to show it.
  const buyByHand = async () => {
    await page.getByRole('button', { name: 'SCANNER' }).click();
    await page.locator('.term-row:not(.term-head)').first().click();
    await page.getByRole('button', { name: 'RÉEL' }).click();
    await page.getByLabel('Montant en SOL').fill('0.05');
    await page.getByRole('button', { name: /Obtenir une quote/ }).click();
    await page.waitForSelector('text=Transaction réelle et irréversible');
    const locked = await page.getByRole('button', { name: /Déverrouiller et acheter/ }).isVisible();
    await page.getByRole('button', { name: /acheter pour de vrai/ }).click();
    if (locked) {
      await page.getByPlaceholder('Mot de passe du wallet').fill('test-password-123');
      await page.getByRole('button', { name: 'Déverrouiller' }).last().click();
    }
    await page.waitForSelector('text=Transaction confirmée.', { timeout: 20000 });
    await page.locator('.btn.block', { hasText: 'Fermer' }).click();
    await page.getByRole('button', { name: 'Fermer' }).click();
  };
  price.feed = price.quote = 1;
  if (PART === 'emergency') await page.getByRole('switch', { name: 'Autoriser le bot en réel' }).click();
  else await page.waitForTimeout(5500);
  await page.getByRole('button', { name: 'SCANNER' }).click();
  await page.waitForSelector('.term-row:not(.term-head)', { timeout: 20000 });
  await buyByHand();
  if (chain.units === 0n) throw new Error('nothing bought');
  await page.getByRole('button', { name: 'SNIPER' }).click();
  await page.waitForSelector('text=/1 position réelle sans surveillance/');
  await page.getByRole('button', { name: /RÉEL · SOL réels/ }).click();
  await page.getByRole('button', { name: 'Démarrer le bot' }).click();
  await page.waitForTimeout(3000);
  if (chain.units === 0n) throw new Error('sold without a reason');
  if (!subs.has(POOL)) throw new Error('the pool of an open position is not watched: ' + [...subs.keys()]);
  const AMM = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
  const pulledAt = Date.now();
  socket.send(JSON.stringify({ method: 'logsNotification', params: { subscription: subs.get(POOL), result: { value: { signature: 'pull', err: null, logs: [`Program ${AMM} invoke [1]`, 'Program data: ' + WITHDRAW, `Program ${AMM} success`] } } } }));
  await page.waitForSelector('text=/LIVE Sortie d.urgence TEST/', { timeout: 15000 }).catch(async () => {
    throw new Error('no emergency exit. Log:\n' + (await page.locator('.log-row').allInnerTexts()).slice(0, 8).join('\n'));
  });
  const took = Date.now() - pulledAt;
  await page.screenshot({ path: `${OUT}/live-6-emergency-exit.png` });
  if (chain.units !== 0n) throw new Error('emergency exit did not sell');
  await page.getByRole('button', { name: 'Arrêter le bot' }).click();
  step(`liquidity pulled on the chain: position sold and confirmed ${(took / 1000).toFixed(1)} s later`);

  await buyByHand();
  await page.getByRole('button', { name: 'SNIPER' }).click();
  await page.getByRole('button', { name: /ARRÊT D.URGENCE/ }).click();
  await page.screenshot({ path: `${OUT}/live-7-stop.png` });
  await page.getByRole('button', { name: /tout vendre \(/i }).click();
  await page.waitForSelector('text=Arrêt d’urgence actif');
  for (let i = 0; i < 40 && chain.units !== 0n; i++) await page.waitForTimeout(250);
  if (chain.units !== 0n) throw new Error('emergency stop did not sell');
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('ms.live')).positions.every((p) => p.status === 'closed'));
  await page.reload();
  await page.getByRole('button', { name: 'SNIPER' }).click();
  await page.waitForSelector('text=Arrêt d’urgence actif');
  await page.getByRole('button', { name: 'Lever l’arrêt' }).click();
  await page.getByRole('button', { name: /ARRÊT D.URGENCE/ }).waitFor();
  step('emergency stop: everything sold, still stopped after a restart, lifted by hand');
  if (chain.simulated !== chain.sent.length) throw new Error(`${chain.simulated} simulations for ${chain.sent.length} transactions`);
  const kept = await page.evaluate(() => (localStorage.getItem('ms.log') ?? '') + (localStorage.getItem('ms.notices') ?? '') + (localStorage.getItem('ms.tokens') ?? ''));
  if (kept.includes('SECRETKEY')) throw new Error('RPC key in the saved history');
  step(`${chain.sent.length} transactions, each simulated first; RPC key absent from the history`);
  }

  console.log(errors.length ? 'PAGE ERRORS:\n' + errors.join('\n') : 'no page errors');
  await browser.close();
  process.exit(errors.length ? 1 : 0);
})().catch((e) => {
  console.error('FAILED:', e.message);
  process.exit(1);
});
