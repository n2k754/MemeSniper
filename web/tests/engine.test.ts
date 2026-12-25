import { base64 } from '@scure/base';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { judge } from '../src/core/guardian';
import { Perf, latencyOf } from '../src/core/perf';
import { AnalysisQueue, priorityOf } from '../src/core/queue';
import { assessRisk } from '../src/core/security';
import { defaultSecurity, defaultSettings, mergeSettings } from '../src/core/settings';
import { TrendTracker } from '../src/core/trend';
import { lockedPercent, lpMintOf, parsePool } from '../src/data/chainChecks';
import { PUMP_AMM_PROGRAM, readEvents } from '../src/data/chainEvents';
import { FreshPools } from '../src/data/freshPools';
import { PriceCheck } from '../src/data/priceCheck';
import { recover } from '../src/data/recovery';
import { Batcher, TimeoutError, WorkerPool } from '../src/data/workers';
import { checkDrift } from '../src/wallet/guard';
import { clock, HttpError, RateGate } from '../src/wallet/http';
import { NOW, token } from './fixtures';
import pools from './real-pools.json';
import { until } from './world';

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

describe('measurements', () => {
  it('computes exact percentiles, and nothing when nothing was measured', () => {
    expect(latencyOf([])).toBeUndefined();
    expect(latencyOf(Array.from({ length: 100 }, (_, i) => 100 - i))).toEqual({ count: 100, avg: 50.5, p50: 50, p95: 95, p99: 99 });
    expect(latencyOf([7])).toMatchObject({ p50: 7, p99: 7 });
    expect(new Perf(NOW).latency('confirm')).toBeUndefined();
  });

  it('gives a rate over the last minute, and keeps a bounded memory', () => {
    const p = new Perf(NOW);
    for (let i = 0; i < 120; i++) p.count('detected', 2, NOW + i * 1000);
    expect(p.rate('detected', NOW + 119_000)).toBeCloseTo(2, 1);
    expect(p.rate('detected', NOW + 400_000)).toBe(0);
    expect(p.total('detected')).toBe(240);
    for (let i = 0; i < 5_000; i++) p.time('analysis', i);
    expect(p.latency('analysis')).toMatchObject({ count: 1_000, p50: 4_499 });
    p.time('analysis', NaN);
    expect(p.latency('analysis')!.count).toBe(1_000);
  });
});

describe('priority queue', () => {
  it('takes the most promising first, and each token once', () => {
    const q = new AnalysisQueue(() => 100);
    expect(q.push('low', 10, NOW)).toBe(true);
    expect(q.push('high', 90, NOW)).toBe(true);
    expect(q.push('mid', 50, NOW)).toBe(true);
    expect(q.push('low', 95, NOW)).toBe(false); // raised, not doubled
    expect(q.size).toBe(3);
    expect(['1', '2', '3'].map(() => q.pop(NOW)!.address)).toEqual(['low', 'high', 'mid']);
    expect(q.pop(NOW)).toBeUndefined();
  });

  it('never starves a modest token behind a flow of better ones', () => {
    const q = new AnalysisQueue(() => 1_000);
    q.push('modest', 1, NOW);
    let picks = 0;
    for (let i = 0; i < 200; i++) {
      q.push(`good${i}`, 90, NOW + i * 10);
      picks++;
      if (q.pop(NOW + i * 10)!.address === 'modest') break;
    }
    expect(picks).toBeLessThanOrEqual(4);
  });

  it('full, sets the least promising aside, then takes them back: none is lost', () => {
    const q = new AnalysisQueue(() => 10);
    let parked = 0, lost = 0;
    q.onParked = () => parked++;
    q.onLost = () => lost++;
    for (let i = 0; i < 100; i++) q.push(`t${i}`, i, NOW);
    expect([q.size, q.parkedSize, parked]).toEqual([10, 90, 90]);
    expect(q.has('t0')).toBe(true);
    expect(q.push('t0', 0, NOW)).toBe(false); // known, even set aside
    const out = new Set<string>();
    for (let j = q.pop(NOW); j; j = q.pop(NOW)) out.add(j.address);
    expect([out.size, lost]).toEqual([100, 0]);
  });

  it('says so in the only case where a token is given up', () => {
    const q = new AnalysisQueue(() => 1);
    const lost: string[] = [];
    q.onLost = (a) => lost.push(a);
    for (let i = 0; i < 5_010; i++) q.push(`t${i}`, 1, NOW);
    expect(lost.length).toBe(9);
    expect(q.size + q.parkedSize + lost.length).toBe(5_010);
  });

  it('survives a restart, damaged or outdated entries aside', () => {
    const q = new AnalysisQueue(() => 10);
    q.push('a', 5, NOW, NOW - 1_000, 'POOL');
    q.push('old', 5, NOW, NOW - 3_600_000);
    const next = new AnalysisQueue(() => 10);
    expect(next.restore([...JSON.parse(JSON.stringify(q)), null, { address: 5 }, 'x'], NOW + 10, 900_000)).toBe(1);
    expect(next.pop(NOW + 10)).toMatchObject({ address: 'a', detectedAt: NOW - 1_000, pool: 'POOL' });
    expect(next.restore({ broken: true }, NOW, 1)).toBe(0);
  });

  it('ranks a fresh, liquid and active token above a stale one; a critical one last, a held one first', () => {
    const base = { now: NOW, minLiquidityUSD: 8_000 };
    const good = priorityOf({ ...base, createdAt: NOW - 30_000, liquidityUSD: 40_000, txns5m: 200, risk: 10, opportunity: 80, topHoldersPercent: 12 });
    const stale = priorityOf({ ...base, createdAt: NOW - 3_600_000, liquidityUSD: 5_000, txns5m: 3, risk: 60, opportunity: 20, topHoldersPercent: 55 });
    const unknown = priorityOf({ ...base, createdAt: NOW });
    expect(good).toBeGreaterThan(unknown);
    expect(unknown).toBeGreaterThan(stale);
    expect(priorityOf({ ...base, critical: true, liquidityUSD: 1e6 })).toBe(0);
    expect(priorityOf({ ...base, held: true })).toBe(100);
  });
});

describe('workers', () => {
  it('works side by side, never more than allowed, and a slow token blocks nobody', async () => {
    let now = 0, most = 0;
    const done: string[] = [];
    const pool = new WorkerPool(new AnalysisQueue(() => 100), () => ({ workers: 4, timeoutMs: 5_000, retries: 0 }), async (j) => {
      most = Math.max(most, ++now);
      await wait(j.address === 'slow' ? 200 : 5);
      now--;
      done.push(j.address);
    });
    pool.add('slow', 99);
    for (let i = 0; i < 40; i++) pool.add(`t${i}`, 10);
    expect(pool.add('slow', 99)).toBe(false); // already at work
    await until(() => done.length === 41, 3_000);
    expect(most).toBe(4);
    expect(done.at(-1)).toBe('slow');
  });

  it('gives a stuck token back its place after the delay, tries again, then reports it', async () => {
    const failed: Error[] = [];
    let tries = 0, retried = 0;
    const pool = new WorkerPool(new AnalysisQueue(() => 10), () => ({ workers: 1, timeoutMs: 20, retries: 1 }), () => { tries++; return new Promise(() => {}); }, { failed: (_, e) => failed.push(e), retried: () => retried++ });
    pool.add('stuck', 5);
    await until(() => failed.length > 0, 3_000);
    expect([tries, retried]).toEqual([2, 1]);
    expect(failed[0]).toBeInstanceOf(TimeoutError);
    expect(pool.running.size).toBe(0);
  });

  it('waits as long as the service asks', async () => {
    const at: number[] = [];
    const pool = new WorkerPool(new AnalysisQueue(() => 10), () => ({ workers: 1, timeoutMs: 1_000, retries: 1 }), async () => {
      at.push(performance.now());
      if (at.length === 1) throw new HttpError(429, 'doucement', 700);
    });
    pool.add('a', 1);
    await until(() => at.length === 2, 3_000);
    expect(at[1] - at[0]).toBeGreaterThanOrEqual(690);
  });

  it('groups questions, answers each one, and passes a failure on to all of them', async () => {
    const asked: string[][] = [];
    let fail = false;
    const b = new Batcher<string, string>(async (k) => { asked.push(k); if (fail) throw new Error('panne'); return new Map(k.filter((x) => x !== 'none').map((x) => [x, x.toUpperCase()])); }, 3);
    expect(await Promise.all(['a', 'b', 'a', 'none', 'c'].map((k) => b.get(k)))).toEqual(['A', 'B', 'A', undefined, 'C']);
    expect(asked).toEqual([['a', 'b', 'none'], ['c']]);
    fail = true;
    expect((await Promise.allSettled([b.get('x'), b.get('y')])).map((r) => r.status)).toEqual(['rejected', 'rejected']);
  });

  it('serves the allowance in order, urgent ones first, never above the limit', async () => {
    const g = new RateGate(3, 100);
    const order: string[] = [];
    const t0 = performance.now();
    const at: number[] = [];
    const ask = (n: string, first = false) => g.take(first).then(() => { order.push(n); at.push(performance.now() - t0); });
    await Promise.all([ask('1'), ask('2'), ask('3'), ask('4'), ask('5'), ask('urgent', true)]);
    expect(order.indexOf('urgent')).toBeLessThan(order.indexOf('4'));
    expect(at.filter((x) => x < 90).length).toBeLessThanOrEqual(3);
  });
});

describe('checks read on the chain (accounts and trades captured on mainnet)', () => {
  const logs = (data: string) => [`Program ${PUMP_AMM_PROGRAM} invoke [1]`, `Program data: ${data}`, `Program ${PUMP_AMM_PROGRAM} success`];

  it('reads a real pool, and computes the address of its liquidity shares', () => {
    for (const p of pools) {
      const x = parsePool(base64.decode(p.account))!;
      expect(x.baseMint).toBe(p.mint);
      expect(x.lpMint).toBe(lpMintOf(p.pool));
    }
    expect(parsePool(new Uint8Array(300))).toBeUndefined();
    expect(parsePool(new Uint8Array(5))).toBeUndefined();
  });

  it('counts burned shares as locked, and an empty answer as unknown', () => {
    expect(lockedPercent(4_193_388n, 0n)).toBe(100);
    expect(lockedPercent(1_000n, 250n)).toBe(75);
    expect(lockedPercent(0n, 0n)).toBeUndefined();
  });

  it('finds the price left by each real trade: it matches what the next one paid', () => {
    let compared = 0;
    for (const p of pools) {
      const trades = p.trades.flatMap((d) => readEvents(logs(d))).filter((e) => e.kind === 'trade' && e.priceAfter);
      for (let i = 1; i < trades.length; i++) {
        const [a, b] = [trades[i - 1], trades[i]];
        if (a.kind !== 'trade' || b.kind !== 'trade') continue;
        const paid = (b.sol * 1e9) / Number(b.tokens);
        // Between the two marginal prices of the trade, within the fees.
        const lo = Math.min(a.priceAfter!, b.priceAfter!), hi = Math.max(a.priceAfter!, b.priceAfter!);
        expect(paid).toBeGreaterThan(lo * 0.97);
        expect(paid).toBeLessThan(hi * 1.03);
        compared++;
      }
    }
    expect(compared).toBeGreaterThan(20);
  });

  it('builds the market data of a new pool from its own trades only', () => {
    const f = new FreshPools();
    const p = pools[0];
    const trades = p.trades.flatMap((d) => readEvents(logs(d))).flatMap((e) => (e.kind === 'trade' ? [e] : []));
    f.open(p.pool, p.mint, 80, NOW, NOW);
    const id = { symbol: 'T', name: 'T', detectedAt: NOW };
    expect(f.token(p.pool, 200, 1e9, id)).toBeUndefined(); // no trade, no price
    for (const t of trades) f.trade(t, 1e6 / 1e9);
    const t = f.token(p.pool, 200, 1e9, id)!;
    expect(t.txns5m.buys + t.txns5m.sells).toBe(trades.length);
    expect(t.volume5mUSD).toBeCloseTo(trades.reduce((s, x) => s + x.sol, 0) * 200, 3);
    expect(t.priceSOL).toBeGreaterThan(0);
    expect(f.isYoung(p.mint, NOW + 59_000)).toBe(true);
    expect(f.isYoung(p.mint, NOW + 61_000)).toBe(false);
    f.open('late', 'late', 80, NOW - 600_000, NOW); // read again after a long cut: no longer new
    expect(f.entries(NOW).length).toBe(1);
    expect(f.entries(NOW + 200_000)).toEqual([]);
  });
});

describe('price confirmed before acting', () => {
  const setup = (o: { hears?: boolean; free?: boolean } = {}) => {
    const real = new Set<string>();
    const asked: string[] = [];
    const c = new PriceCheck((a) => real.has(a), () => o.hears ?? true, () => o.free ?? true, async (a) => { asked.push(a); });
    return { c, real, asked };
  };

  it('an unconfirmed price is never good enough to buy or take a profit; a loss waits eight seconds at most', () => {
    const { c, real } = setup();
    expect(c.ready('a', NOW)).toBe(false);
    expect(c.ready('a', NOW + 25_000)).toBe(false);
    expect(c.ready('b', NOW, true)).toBe(false);
    expect(c.ready('b', NOW + 7_900, true)).toBe(false);
    expect(c.ready('b', NOW + 8_000, true)).toBe(true);
    real.add('a');
    expect(c.ready('a', NOW + 26_000)).toBe(true);
  });

  it('listens first, then asks for a quote; at once where nothing can be heard; never without allowance', async () => {
    const heard = setup();
    heard.c.ready('a', NOW);
    await heard.c.step(NOW + 1_000);
    expect(heard.asked).toEqual([]);
    await heard.c.step(NOW + 3_000);
    await heard.c.step(NOW + 4_000);
    expect(heard.asked).toEqual(['a']);
    const deaf = setup({ hears: false });
    deaf.c.ready('a', NOW);
    await deaf.c.step(NOW);
    expect(deaf.asked).toEqual(['a']);
    const poor = setup({ hears: false, free: false });
    poor.c.ready('a', NOW);
    await poor.c.step(NOW);
    expect(poor.asked).toEqual([]);
  });

  it('forgets the tokens nobody wants any more, and never follows more than eight to buy', () => {
    const { c } = setup();
    for (let i = 0; i < 20; i++) c.ready(`t${i}`, NOW);
    expect(c.wanted(NOW).length).toBe(8);
    expect(c.ready('held', NOW, true)).toBe(false);
    expect(c.wanted(NOW)).toContain('held');
    expect(c.wanted(NOW + 31_000)).toEqual([]);
  });

  it('a real quote far above the decided price is refused', () => {
    const q = (out: number) => ({ inAmount: 50_000_000n, outAmount: BigInt(out) }) as never;
    expect(checkDrift(q(5e10), 6, 1e-6, defaultSettings.live)).toBeUndefined();
    expect(checkDrift(q(4e10), 6, 1e-6, defaultSettings.live)).toMatch(/25 % au-dessus/);
  });
});

describe('events missed during a cut', () => {
  const sleep = clock.sleep;
  beforeEach(() => { clock.sleep = async () => {}; });
  afterEach(() => { clock.sleep = sleep; });
  const slot = async () => {};
  const list = (n: number) => Array.from({ length: n }, (_, i) => ({ signature: `s${i}`, err: i === 1 ? { failed: 1 } : null, blockTime: 1_000 - i }));

  it('are read again, oldest first; what could not be is counted', async () => {
    const got: string[] = [];
    const stream = { has: (s: string) => s === 's0', inject: (s: string) => { got.push(s); return true; } };
    const rpc = { signatures: async () => list(6), logs: async (s: string) => (s === 's4' ? undefined : []) };
    expect(await recover(rpc as never, stream, 'A', { until: 'x', since: 0 }, 3, slot)).toEqual({ recovered: 2, missed: 2 });
    expect(got).toEqual(['s3', 's2']); // s0 known, s1 failed on chain, s4 unreadable, s5 over the limit
  });

  it('without a last known transaction, only those since the cut are read', async () => {
    const stream = { has: () => false, inject: vi.fn(() => true) };
    const rpc = { signatures: async () => list(10), logs: async () => [] };
    expect((await recover(rpc as never, stream, 'A', { since: 999_000 }, 50, slot)).recovered).toBe(3);
  });
});

describe('mandatory limits', () => {
  const facts = { checkedAt: NOW, sources: ['rugcheck' as const], topHoldersPercent: 20, topHolderPercent: 4, devPercent: 0, devMints: 3 };
  const quiet = { score: 10, band: 'low' as const, findings: [], critical: [], missing: [] };
  const good = { score: 80, reasons: [] } as never;
  const s = { ...defaultSecurity, maxDevTokens: 5 };

  it('refuse a token above any of them', () => {
    expect(judge(s, quiet, good, facts).reject).toBeUndefined();
    expect(judge(s, quiet, good, { ...facts, topHoldersPercent: 51 }).reject).toMatch(/top 10 : 51 %, maximum 50 %/);
    expect(judge(s, quiet, good, { ...facts, topHolderPercent: 16 }).reject).toMatch(/plus gros porteur/);
    expect(judge(s, quiet, good, { ...facts, devPercent: 11 }).reject).toMatch(/développeur/);
    expect(judge(s, quiet, good, { ...facts, devMints: 6 }).reject).toMatch(/déjà créés/);
    expect(judge({ ...s, maxDevTokens: 0 }, quiet, good, { ...facts, devMints: 600 }).reject).toBeUndefined();
  });

  it('an unknown value does not pass', () => {
    expect(judge(s, quiet, good, { ...facts, devPercent: undefined })).toMatchObject({ waiting: true });
    expect(judge({ ...s, requireFullCheck: false }, quiet, good, { ...facts, devPercent: undefined }).reject).toBeUndefined();
  });

  it('settings that would stop the engine or flood a service are brought back in range', () => {
    expect(mergeSettings({ engine: { workers: 0, queueLimit: -5, timeoutSeconds: 1e9, retries: 99, rpcPerSecond: 0, parallelOrders: 50 } }).engine)
      .toEqual({ workers: 1, queueLimit: 10, timeoutSeconds: 60, retries: 10, rpcPerSecond: 1, parallelOrders: 10 });
  });

  it('two sources counting holders differently are not taken for holders leaving', () => {
    const t = new TrendTracker();
    const x = token('A', { address: 'A' });
    t.observe([x], () => ({ checkedAt: NOW, sources: ['rpc'], holdersFrom: 'rpc', devPercent: 8, topHoldersPercent: 10, holderCount: 900 }), NOW);
    t.observe([x], () => ({ checkedAt: NOW, sources: ['jupiter'], holdersFrom: 'jupiter', devPercent: 0, topHoldersPercent: 30, holderCount: 400 }), NOW + 5_000);
    expect(t.get('A', NOW + 5_000)).toMatchObject({ devSoldPercent: 0, topHoldersRise: 0, holderDropPercent: 0 });
    t.observe([x], () => ({ checkedAt: NOW, sources: ['jupiter'], holdersFrom: 'jupiter', devPercent: 0, topHoldersPercent: 45, holderCount: 200 }), NOW + 10_000);
    expect(t.get('A', NOW + 10_000)).toMatchObject({ topHoldersRise: 15, holderDropPercent: 50 });
    expect(assessRisk(x, NOW).score).toBeGreaterThan(0);
  });
});
