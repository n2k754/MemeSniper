import type { SecurityFacts, Token } from './types';
import { txnTotal } from './types';

interface Sample {
  t: number;
  priceSOL: number;
  liquidityUSD: number;
  volume5mUSD: number;
  holders?: number;
  topHolders?: number;
  dev?: number;
  /** Who counted the three values above. */
  from?: string;
}

/** What happened on chain to one pool, seen live over the WebSocket. */
export type PoolEvent =
  | { kind: 'sell'; at: number; wallet: string; sol: number; poolPercent: number }
  /** The developer sold this share of the whole supply. */
  | { kind: 'devSell'; at: number; supplyPercent: number }
  | { kind: 'withdraw'; at: number; wallet: string; poolPercent: number };

export interface Trend {
  /** How long the token has been watched. */
  observedMs: number;
  /** Liquidity taken out in the last 5 minutes, the effect of price moves removed. */
  liquidityRemovedPercent: number;
  volumeDropPercent: number;
  holderDropPercent: number;
  /** Points gained by the top holders. */
  topHoldersRise: number;
  /** Share of its tokens the developer has sold while being watched. */
  devSoldPercent: number;
  /** Largest single sale of the last 2 minutes, percent of the pool. */
  largestSellPercent: number;
  /** Liquidity withdrawals of the last 5 minutes, percent of the pool. */
  withdrawnPercent: number;
}

export const quietTrend: Trend = {
  observedMs: 0, liquidityRemovedPercent: 0, volumeDropPercent: 0, holderDropPercent: 0, topHoldersRise: 0, devSoldPercent: 0, largestSellPercent: 0, withdrawnPercent: 0,
};

const WINDOW_MS = 10 * 60_000;
const LIQUIDITY_WINDOW_MS = 5 * 60_000;
const MIN_STEP_MS = 2_000;

/**
 * Share of the pool removed between two samples. In a constant-product pool the dollar value moves with the
 * square root of the price, so a plain sell-off is not mistaken for liquidity being pulled.
 */
const removed = (from: Sample, to: Sample) => {
  if (!(from.liquidityUSD > 0) || !(from.priceSOL > 0) || !(to.priceSOL > 0)) return 0;
  const expected = from.liquidityUSD * Math.sqrt(to.priceSOL / from.priceSOL);
  return Math.max(0, 1 - to.liquidityUSD / expected) * 100;
};

interface Track {
  pair?: string;
  since: number;
  samples: Sample[];
  events: PoolEvent[];
}

/** Short memory of every watched token: detects liquidity being pulled, sales by the developer, holders leaving. */
export class TrendTracker {
  private tracks = new Map<string, Track>();

  observe(tokens: Token[], facts: (address: string) => SecurityFacts | undefined, now: number) {
    for (const t of tokens) {
      let k = this.tracks.get(t.address);
      // The main pool changed (migration): its liquidity cannot be compared with the previous one.
      if (!k || k.pair !== t.pairAddress) this.tracks.set(t.address, (k = { pair: t.pairAddress, since: k?.since ?? now, samples: [], events: k?.events ?? [] }));
      const last = k.samples[k.samples.length - 1];
      if (last && now - last.t < MIN_STEP_MS) continue;
      const f = facts(t.address);
      k.samples.push({
        t: now, priceSOL: t.priceSOL, liquidityUSD: t.liquidityUSD, volume5mUSD: t.volume5mUSD,
        holders: f?.holderCount, topHolders: f?.topHoldersPercent, dev: f?.devPercent, from: f?.holdersFrom ?? f?.sources[0],
      });
      while (k.samples.length > 2 && now - k.samples[0].t > WINDOW_MS) k.samples.shift();
    }
  }

  addEvent(address: string, e: PoolEvent) {
    const k = this.tracks.get(address);
    if (!k) return;
    k.events.push(e);
    if (k.events.length > 200) k.events.splice(0, k.events.length - 200);
  }

  keepOnly(addresses: Set<string>) {
    for (const a of this.tracks.keys()) if (!addresses.has(a)) this.tracks.delete(a);
  }

  get(address: string, now: number): Trend {
    const k = this.tracks.get(address);
    const n = k?.samples.length ?? 0;
    if (!k || n === 0) return quietTrend;
    const s = k.samples;
    const last = s[n - 1];
    const prev = s[Math.max(0, n - 2)];
    // Two samples must agree: one odd answer from the feed is not an alarm.
    let gone = 0;
    if (n >= 3) for (const x of s) if (now - x.t <= LIQUIDITY_WINDOW_MS) gone = Math.max(gone, Math.min(removed(x, last), removed(x, prev)));
    const most = (l: Sample[], f: (x: Sample) => number | undefined) => l.reduce((m, x) => Math.max(m, f(x) ?? 0), 0);
    // Holders are compared with the counts of the same source only.
    const same = s.filter((x) => x.from === last.from);
    const drop = (peak: number, v: number | undefined) => (peak > 0 && v !== undefined ? Math.max(0, 1 - v / peak) * 100 : 0);
    const tops = same.map((x) => x.topHolders).filter((v): v is number => v !== undefined);
    const devPeak = most(same, (x) => x.dev);
    const recent = (ms: number) => k.events.filter((e) => now - e.at <= ms);
    return {
      observedMs: now - k.since,
      liquidityRemovedPercent: gone,
      volumeDropPercent: drop(most(s, (x) => x.volume5mUSD), last.volume5mUSD),
      holderDropPercent: drop(most(same, (x) => x.holders), last.holders),
      topHoldersRise: tops.length ? Math.max(0, tops[tops.length - 1] - Math.min(...tops)) : 0,
      // Below 1 % of the supply there is nothing left to dump.
      devSoldPercent: devPeak >= 1
        ? Math.max(drop(devPeak, last.dev), Math.min(100, (recent(WINDOW_MS).reduce((m, e) => (e.kind === 'devSell' ? m + e.supplyPercent : m), 0) / devPeak) * 100))
        : 0,
      largestSellPercent: recent(2 * 60_000).reduce((m, e) => (e.kind === 'sell' ? Math.max(m, e.poolPercent) : m), 0),
      withdrawnPercent: Math.min(100, recent(5 * 60_000).reduce((m, e) => (e.kind === 'withdraw' ? m + e.poolPercent : m), 0)),
    };
  }
}

/** Share of the active tokens that are collapsing, 0 when too few are active to tell. */
export function collapsingShare(tokens: Token[], trend: (address: string) => Trend): number {
  const active = tokens.filter((t) => txnTotal(t.txns5m) >= 10 && t.liquidityUSD > 0);
  if (active.length < 8) return 0;
  const bad = active.filter((t) => t.priceChange5m <= -45 || trend(t.address).liquidityRemovedPercent >= 40).length;
  return (bad / active.length) * 100;
}
