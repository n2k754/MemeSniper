import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppStore } from '../src/app/store';
import { SolanaKeypair } from '../src/wallet/keypair';
import { RPC_URL, until, World, type Coin } from './world';

/** The whole app against a small Solana with the services' real limits: launches, failures, positions, real orders. */
const disk = new Map<string, string>();
let running: AppStore[] = [];
let world: World;
let calm = () => {};

async function boot(settings: Record<string, object> = {}, prepare: (w: World) => void = () => {}, keepDisk = false, streaming = true): Promise<AppStore> {
  vi.resetModules(); // the services' allowances start fresh
  if (!keepDisk) {
    disk.clear();
    world = new World();
    prepare(world);
  }
  const { live, strategy, ...rest } = settings;
  disk.set('ms.settings', JSON.stringify({ dataSource: 'dexscreener', live: { rpcURL: RPC_URL, ...live }, strategy: { maxOpenPositions: 50, buyAmountSOL: 0.05, ...strategy }, ...rest }));
  vi.stubGlobal('localStorage', { getItem: (k: string) => disk.get(k) ?? null, setItem: (k: string, v: string) => void disk.set(k, v), removeItem: (k: string) => void disk.delete(k) });
  vi.stubGlobal('fetch', world.fetch);
  vi.stubGlobal('WebSocket', world.WebSocket);
  vi.stubGlobal('document', { addEventListener() {}, visibilityState: 'visible' });
  vi.stubGlobal('window', { addEventListener() {} });
  world.lpMintOf = (await import('../src/data/chainChecks')).lpMintOf;
  if (!keepDisk) { calm(); calm = world.live(300); }
  const { store: s } = await import('../src/app/store'); // the app's own instance: a second one would analyse everything twice
  running.push(s);
  s.start();
  await until(() => (!streaming || s.stream.state === 'live') && s.market.lastUpdate !== undefined, 5_000);
  return s;
}

afterEach(() => {
  for (const s of running) s.shutdown();
  running = [];
  calm();
  vi.unstubAllGlobals();
});

const roomy = (w: World) => { w.limits = { dex: [1e6, 1_000], jupiter: [1e6, 1_000], keyed: [60, 60_000], rugcheck: [1e6, 1_000], rpc: [1e6, 1_000] }; };
const fastRpc = { engine: { rpcPerSecond: 200 }, security: { requireReport: false } };
const known = (s: AppStore, l: Coin[]) => l.filter((c) => s.detections.get(c.mint)).length;
const answered = (s: AppStore, l: Coin[]) => l.filter((c) => { const t = s.market.token(c.mint); return !!t && !s.verdict(t).waiting; }).length;
const paper = (s: AppStore) => s.paper.state.ledger;

describe('simultaneous launches', () => {
  it('60 at once: all detected, analysed side by side, bought at most once, whatever is sent twice', async () => {
    const s = await boot({ ...fastRpc, engine: { rpcPerSecond: 200, workers: 8 } }, roomy);
    s.startBot('paper');
    const coins = Array.from({ length: 60 }, () => world.launch());
    // The same transactions again, as after a hesitation of the network.
    for (const e of [...world.signatures]) for (const w of world.sockets) w.deliver(e.address, e.signature, e.logs);
    let most = 0;
    expect(await until(() => { most = Math.max(most, s.engine.status.running); return paper(s).positions.length >= 50; }, 8_000)).toBe(true);
    expect(known(s, coins)).toBe(60);
    expect(await until(() => answered(s, coins) === 60, 8_000)).toBe(true);
    expect(most).toBeGreaterThan(4);
    expect(most).toBeLessThanOrEqual(8 + 6); // workers + full reports
    expect(s.stream.duplicates).toBe(60);
    const bought = paper(s).trades.filter((t) => t.side === 'buy').map((t) => t.token.address);
    expect(new Set(bought).size).toBe(bought.length);
    expect(paper(s).openPositions.length).toBeLessThanOrEqual(50);
    expect(s.perf.total('lost')).toBe(0);
  }, 30_000);

  it('a queue ten times too small loses nobody', async () => {
    const s = await boot({ ...fastRpc, engine: { rpcPerSecond: 200, workers: 2, queueLimit: 10 } }, roomy);
    const coins = Array.from({ length: 100 }, () => world.launch());
    expect(s.perf.total('parked')).toBeGreaterThan(50);
    expect(await until(() => answered(s, coins) === 100, 15_000)).toBe(true);
    expect(s.perf.total('lost')).toBe(0);
    expect(await until(() => s.engine.toJSON().length === 0, 5_000)).toBe(true);
  }, 30_000);

  it('a dangerous token is refused on the first bad answer, and never costs a full report', async () => {
    const s = await boot();
    s.startBot('paper');
    const bad = world.launch({ mintAuthority: 'SOMEONE' });
    const pullable = world.launch({ lpLocked: 0 });
    const good = world.launch();
    expect(await until(() => !!paper(s).openPosition(good.mint), 6_000)).toBe(true);
    for (const c of [bad, pullable]) expect(s.detections.get(c.mint)).toMatchObject({ status: 'rejected' });
    expect(s.detections.get(bad.mint)!.reason).toMatch(/mint authority/);
    expect(world.calls.rugcheck).toBe(1);
    expect(paper(s).positions.length).toBe(1);
  }, 20_000);

  it('buys from the trades of the pool itself before any market site lists it', async () => {
    const s = await boot();
    s.startBot('paper');
    const c = world.launch({ hidden: true });
    await new Promise((r) => setTimeout(r, 300));
    for (let i = 0; i < 30; i++) world.trade(c, i % 4 === 3 ? 'sell' : 'buy', i % 4 === 3 ? 0.3 : 2);
    expect(await until(() => !!paper(s).openPosition(c.mint), 5_000)).toBe(true);
    const t = s.market.token(c.mint)!;
    expect(t.priceSOL / c.priceSOL).toBeCloseTo(1, 2);
    expect(t.liquidityUSD / c.liquidityUSD).toBeCloseTo(1, 1);
    c.hidden = false; // the market site takes over
    expect(await until(() => s.market.token(c.mint)!.txns5m.buys === 90, 8_000)).toBe(true);
  }, 20_000);
});

describe('price of the market site a few seconds behind', () => {
  it('never buys at a price the pool no longer has', async () => {
    const s = await boot(fastRpc, roomy);
    // An older token, not followed since its opening. The site still shows yesterday's bargain.
    const c = world.coin();
    const stale = c.priceSOL;
    c.shownPriceSOL = stale;
    c.priceSOL = stale * 1.3;
    s.market.suggest([c.mint]);
    s.startBot('paper');
    expect(await until(() => !!paper(s).openPosition(c.mint), 10_000)).toBe(true);
    const t = paper(s).trades[0];
    expect(t.marketPriceSOL / c.priceSOL).toBeCloseTo(1, 1);
    // Nor does it take the difference for a profit afterwards.
    expect(paper(s).trades.length).toBe(1);
  }, 20_000);
});

describe('a pool whose trades cannot be read', () => {
  it('its price is never taken for frozen: a fall shown by the market site is sold within seconds', async () => {
    const s = await boot(fastRpc, roomy);
    const c = world.coin({ dexId: 'raydium' });
    world.trade = () => {}; // nothing to hear
    s.market.suggest([c.mint]);
    s.startBot('paper');
    expect(await until(() => !!paper(s).openPosition(c.mint), 10_000)).toBe(true);
    c.priceSOL *= 0.7;
    expect(await until(() => !paper(s).openPosition(c.mint), 14_000)).toBe(true);
    const t = paper(s).trades.at(-1)!;
    expect(t.reason).toBe('stopLoss');
    expect(t.marketPriceSOL / c.priceSOL).toBeCloseTo(1, 1);
  }, 30_000);
});

describe('without a private RPC', () => {
  it('the price is confirmed by a real quote before a paper purchase', async () => {
    const s = await boot({ live: { rpcURL: 'https://api.mainnet-beta.solana.com' }, security: { requireReport: true } }, roomy, false, false);
    expect(s.stream.state).toBe('off');
    s.startBot('paper');
    const c = world.coin();
    c.shownPriceSOL = c.priceSOL;
    c.priceSOL *= 1.2;
    s.market.suggest([c.mint]);
    expect(await until(() => !!paper(s).openPosition(c.mint), 15_000)).toBe(true);
    expect(paper(s).trades[0].marketPriceSOL / c.priceSOL).toBeCloseTo(1, 1);
    expect(world.sent).toEqual([]);
  }, 25_000);
});

describe('failures', () => {
  it('RPC down: the tokens still get their verdict elsewhere, the fault is logged, and nothing crashes', async () => {
    const s = await boot({ engine: { retries: 1, timeoutSeconds: 2 } });
    world.down.add('rpc');
    const c = world.launch();
    expect(await until(() => answered(s, [c]) === 1, 12_000)).toBe(true);
    expect(s.verdict(s.market.token(c.mint)!).reject).toBeUndefined();
    world.down.clear();
    const next = world.launch();
    expect(await until(() => answered(s, [next]) === 1, 8_000)).toBe(true);
  }, 30_000);

  it('everything down: no token is bought on missing information, errors carry a code', async () => {
    const s = await boot({ engine: { retries: 0, timeoutSeconds: 2 } });
    s.startBot('paper');
    for (const k of ['rpc', 'dex', 'jupiter', 'rugcheck']) world.down.add(k);
    const c = world.launch();
    expect(await until(() => s.bot.log.some((l) => l.code === 'analyse.failed'), 12_000)).toBe(true);
    expect(s.detections.get(c.mint)).toBeDefined();
    expect(paper(s).positions).toEqual([]);
    expect(s.perf.total('failed')).toBeGreaterThan(0);
  }, 20_000);

  it('connection cut: launches missed meanwhile are read again', async () => {
    const s = await boot();
    const before = world.launch();
    await until(() => known(s, [before]) === 1, 1_000);
    for (const w of [...world.sockets]) w.cut();
    const missed = Array.from({ length: 5 }, () => world.launch({}, false));
    expect(known(s, missed)).toBe(0);
    expect(await until(() => known(s, missed) === 5, 10_000)).toBe(true);
    expect(s.perf.total('recovered')).toBe(5);
    expect(s.bot.log.map((l) => l.code)).toEqual(expect.arrayContaining(['stream.lost', 'stream.recovered']));
  }, 20_000);

  it('closed while tokens wait: they are analysed after the restart', async () => {
    const s = await boot({ engine: { workers: 1 } }, (w) => { roomy(w); w.latency.rpc = 300; });
    const coins = Array.from({ length: 8 }, () => world.launch());
    s.shutdown();
    expect(JSON.parse(disk.get('ms.queue')!).length).toBe(8);
    world.latency.rpc = 40;
    const again = await boot({}, undefined, true);
    expect(await until(() => answered(again, coins) === 8, 12_000)).toBe(true);
  }, 25_000);
});

describe('positions side by side', () => {
  it('a position is followed from the moment it is opened, not from the next second', async () => {
    const s = await boot(fastRpc, roomy);
    const coins = Array.from({ length: 8 }, () => world.launch()); // more than the pools followed at launch
    await until(() => answered(s, coins) === 8, 8_000);
    const c = coins.find((x) => !world.watched(x))!;
    expect(c).toBeDefined();
    s.paperBuy(s.market.token(c.mint)!, 0.05);
    await new Promise((r) => setTimeout(r, 30));
    expect(world.watched(c)).toBe(true);
  }, 20_000);

  it('30 pools collapse together: each position is sold on its own event, a faulty one stops nobody', async () => {
    const s = await boot(fastRpc, roomy);
    const coins = Array.from({ length: 30 }, () => world.launch());
    await until(() => answered(s, coins) === 30, 10_000);
    for (const c of coins) s.paper.buy({ address: c.mint, symbol: c.symbol, name: c.symbol }, 0.05, c.priceSOL, 'strategyEntry', `entry:${c.mint}`, Date.now());
    await until(() => coins.every((c) => world.watched(c)), 5_000);
    s.startBot('paper');
    // One position whose data is damaged.
    const broken = paper(s).openPosition(coins[7].mint)!;
    Object.defineProperty(broken, 'costBasisSOL', { get() { throw new Error('donnée abîmée'); } });
    const start = performance.now();
    for (const c of coins) world.trade(c, 'sell', c.liquidityUSD / 2 / world.solUSD * 0.3);
    const ok = await until(() => coins.filter((c) => !paper(s).openPosition(c.mint)).length >= 29, 5_000);
    const ms = performance.now() - start;
    expect(ok).toBe(true);
    expect(ms).toBeLessThan(900); // before the next second of the clock
    expect(s.perf.latency('watch')!.count).toBeGreaterThanOrEqual(29);
    expect(s.bot.log.some((l) => /Position non vérifiée|Erreur interne/.test(l.text))).toBe(true);
    // The general check of every second goes on too, whatever the damaged position does to the total.
    const from = Date.now();
    expect(await until(() => (s.bot.lastCycle ?? 0) > from, 2_500)).toBe(true);
  }, 30_000);
});

describe('real orders', () => {
  const live = { isEnabled: true, riskAcknowledged: true, allowBot: true, maxTradeSOL: 0.1, maxDailySpendSOL: 5, jupiterApiKey: 'KEY' };
  const kp = new SolanaKeypair(new Uint8Array(32).fill(7));
  const withWallet = async (l: object = live, strategy: object = {}) => {
    const s = await boot({ live: l, strategy }, (w) => {
      roomy(w);
      w.wallet = { address: kp.address, publicKey: kp.publicKey, lamports: 5e9, units: new Map() };
    });
    await s.live.importWallet(kp, 'password-123');
    await s.live.unlock('password-123');
    await s.live.refreshBalances();
    return s;
  };

  it('buys one at a time, sells side by side, and every amount matches the chain', async () => {
    const s = await withWallet(live, { maxOpenPositions: 4, quickProfitPercent: 1_000 });
    s.startBot('live');
    expect(s.bot.running).toBe(true);
    const coins = Array.from({ length: 6 }, () => world.launch());
    let buying = 0, mostBuying = 0, mostSelling = 0;
    const watch = () => {
      const l = [...(s as unknown as { liveOrders: Map<string, string> }).liveOrders.values()];
      buying = l.filter((x) => x === 'buy').length;
      mostBuying = Math.max(mostBuying, buying);
      mostSelling = Math.max(mostSelling, l.length - buying);
    };
    expect(await until(() => { watch(); return s.live.ledger.openPositions.length === 4 && !buying; }, 25_000)).toBe(true);
    expect(mostBuying).toBe(1);
    expect(s.live.ledger.trades.length).toBe(4); // never above the limit of positions, never twice the same
    expect(world.sent.length).toBe(4);
    await until(() => s.live.solBalance === world.wallet!.lamports / 1e9, 3_000);
    expect(s.live.solBalance).toBeCloseTo(world.wallet!.lamports / 1e9, 9);

    // All four collapse at the same moment. New purchases off: only the sales move the wallet.
    s.updateSettings((x) => { x.strategy.isEnabled = false; });
    await until(() => !s.live.isBusy, 5_000);
    const held = coins.filter((c) => s.live.ledger.openPosition(c.mint));
    await until(() => held.every((c) => world.watched(c)), 3_000);
    const lamports = world.wallet!.lamports;
    for (const c of held) world.trade(c, 'sell', c.liquidityUSD / 2 / world.solUSD * 0.3);
    expect(await until(() => { watch(); return s.live.ledger.openPositions.filter((p) => held.some((c) => c.mint === p.token.address)).length === 0; }, 20_000)).toBe(true);
    expect(mostSelling).toBe(3); // the setting's default
    const sales = s.live.ledger.trades.filter((t) => t.side === 'sell');
    expect(new Set(sales.map((t) => t.txSignature)).size).toBe(4);
    expect(new Set(world.sent).size).toBe(world.sent.length);
    // What the ledger says came in is what the wallet received, although the sales overlapped.
    expect(sales.reduce((x, t) => x + t.netSOL, 0)).toBeCloseTo((world.wallet!.lamports - lamports) / 1e9, 6);
    for (const c of held) expect(world.wallet!.units.get(c.mint)).toBe(0);
    expect(s.perf.latency('confirm')!.count).toBeGreaterThanOrEqual(8);
    expect(s.perf.total('orderFailures')).toBe(0);
  }, 60_000);

  it('four sales at once on an ordinary RPC: no order is refused for asking too much, each leaves once', async () => {
    const s = await withWallet(live, { maxOpenPositions: 4, quickProfitPercent: 1_000 });
    s.startBot('live');
    const coins = Array.from({ length: 4 }, () => world.launch());
    expect(await until(() => s.live.ledger.openPositions.length === 4 && !s.live.isBusy, 25_000)).toBe(true);
    s.updateSettings((x) => { x.strategy.isEnabled = false; });
    world.limits.rpc = [10, 1_000]; // from here on, what a free RPC allows
    await until(() => coins.every((c) => world.watched(c)), 3_000);
    await new Promise((r) => setTimeout(r, 1_200));
    const sent = world.sent.length;
    const start = performance.now();
    for (const c of coins) world.trade(c, 'sell', c.liquidityUSD / 2 / world.solUSD * 0.3);
    expect(await until(() => s.live.ledger.openPositions.length === 0, 12_000)).toBe(true);
    expect(performance.now() - start).toBeLessThan(5_000); // not one attempt had to start again after its five-second pause
    expect(world.sent.length - sent).toBe(4);
    expect(s.perf.total('orderFailures')).toBe(0);
    for (const c of coins) expect(world.wallet!.units.get(c.mint)).toBe(0);
  }, 45_000);

  it('NEVER sends anything real in simulation on the real market, even with an unlocked wallet and every switch on', async () => {
    const s = await withWallet();
    s.startBot('paper');
    const coins = Array.from({ length: 10 }, () => world.launch());
    expect(await until(() => paper(s).positions.length === 10, 15_000)).toBe(true);
    for (const c of coins) world.trade(c, 'sell', c.liquidityUSD / 2 / world.solUSD * 0.3);
    expect(await until(() => paper(s).openPositions.length === 0, 8_000)).toBe(true);
    expect(world.sent).toEqual([]);
    expect(Object.keys(world.calls).filter((k) => /send|simulate/.test(k))).toEqual([]);
    expect(world.calls.keyed ?? 0).toBe(0);
    expect(s.live.ledger.trades).toEqual([]);
    expect(world.wallet!.lamports).toBe(5e9);
  }, 40_000);

  it('NEVER trades for real unless each switch was turned on by the user', async () => {
    for (const off of ['isEnabled', 'riskAcknowledged', 'allowBot']) {
      const s = await withWallet({ ...live, [off]: false });
      s.startBot('live');
      expect(s.bot.running).toBe(false);
      const c = world.launch();
      await until(() => answered(s, [c]) === 1, 6_000);
      if (off !== 'allowBot') await expect(s.live.prepareBuy(s.market.token(c.mint)!, 0.05, false)).rejects.toThrow();
      await expect(s.live.prepareBuy(s.market.token(c.mint)!, 0.05, true)).rejects.toThrow();
      expect(world.sent).toEqual([]);
      s.shutdown();
    }
  }, 40_000);

  it('emergency: everything is sold side by side, and nothing is bought again', async () => {
    const s = await withWallet(live, { maxOpenPositions: 3, quickProfitPercent: 1_000 });
    s.startBot('live');
    for (let i = 0; i < 5; i++) world.launch();
    expect(await until(() => s.live.ledger.openPositions.length === 3 && !s.live.isBusy, 25_000)).toBe(true);
    s.emergencyStop(true);
    const sent = world.sent.length;
    expect(await until(() => s.live.ledger.openPositions.length === 0 && !s.sellingAll, 15_000)).toBe(true);
    for (let i = 0; i < 3; i++) world.launch();
    await new Promise((r) => setTimeout(r, 1_500));
    expect(world.sent.length).toBe(sent + 3);
  }, 50_000);
});
