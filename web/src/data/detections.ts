import type { Token } from '../core/types';

export type Via = 'websocket' | 'jupiter' | 'trending' | 'dexscreener' | 'simulator';
export const viaTitle: Record<Via, string> = {
  websocket: 'Blockchain en direct', jupiter: 'Jupiter', trending: 'Tendance Jupiter', dexscreener: 'DexScreener', simulator: 'Simulateur',
};

export type DetectionStatus = 'watching' | 'candidate' | 'rejected' | 'bought';

/** One token seen by the bot, and what became of it. */
export interface Detection {
  address: string;
  symbol: string;
  name: string;
  via: Via;
  detectedAt: number;
  createdAt: number;
  launchpad?: string;
  dev?: string;
  initialLiquidityUSD?: number;
  liquidityUSD?: number;
  marketCapUSD?: number;
  volume5mUSD?: number;
  risk?: number;
  opportunity?: number;
  status: DetectionStatus;
  /** Why it was rejected, or is not a candidate yet. */
  reason?: string;
  updatedAt: number;
}

const MAX_SAVED = 600;

/** Database of every detected token, kept on this device across restarts. Simulated tokens are never saved. */
export class DetectionStore {
  private map = new Map<string, Detection>();
  dirty = false;
  /** Since the app started. */
  session = { detected: 0, rejected: 0 };

  constructor(saved?: unknown) {
    if (!Array.isArray(saved)) return;
    for (const d of saved as Detection[])
      if (d && typeof d.address === 'string' && typeof d.symbol === 'string' && Number.isFinite(d.detectedAt) && d.via !== 'simulator') this.map.set(d.address, d);
  }

  get size() {
    return this.map.size;
  }

  get(address: string) {
    return this.map.get(address);
  }

  /** Most recent first. */
  get all() {
    return [...this.map.values()].sort((a, b) => b.detectedAt - a.detectedAt);
  }

  toJSON() {
    // What was bought stays longest; then the most recent.
    const real = this.all.filter((d) => d.via !== 'simulator');
    return [...real.filter((d) => d.status === 'bought'), ...real.filter((d) => d.status !== 'bought')].slice(0, MAX_SAVED);
  }

  /** Returns true if the token was never seen before. */
  add(d: Pick<Detection, 'address' | 'symbol' | 'name' | 'via' | 'createdAt'> & Partial<Detection>, now: number): boolean {
    const old = this.map.get(d.address);
    if (old) {
      for (const k of ['launchpad', 'dev', 'initialLiquidityUSD'] as const) if (old[k] === undefined && d[k] !== undefined) (old as unknown as Record<string, unknown>)[k] = d[k];
      return false;
    }
    this.map.set(d.address, { status: 'watching', detectedAt: now, updatedAt: now, ...d });
    this.session.detected++;
    this.dirty = true;
    if (this.map.size > MAX_SAVED * 2) for (const x of this.all.slice(MAX_SAVED)) if (x.status !== 'bought') this.map.delete(x.address);
    return true;
  }

  update(t: Token, v: { risk?: number; opportunity?: number; status: DetectionStatus; reason?: string }, now: number) {
    const d = this.map.get(t.address);
    if (!d) return;
    if (v.status === 'rejected' && d.status !== 'rejected') this.session.rejected++;
    const status = d.status === 'bought' ? 'bought' : v.status;
    if (d.status !== status || d.reason !== v.reason) this.dirty = true;
    if (d.initialLiquidityUSD === undefined && t.liquidityUSD > 0) d.initialLiquidityUSD = t.liquidityUSD;
    Object.assign(d, { symbol: t.symbol, name: t.name, liquidityUSD: t.liquidityUSD, marketCapUSD: t.marketCapUSD, volume5mUSD: t.volume5mUSD, risk: v.risk, opportunity: v.opportunity, status, reason: status === 'bought' ? undefined : v.reason, updatedAt: now });
  }

  bought(address: string) {
    const d = this.map.get(address);
    if (d) Object.assign(d, { status: 'bought', reason: undefined });
    this.dirty = true;
  }

  dropSimulated() {
    for (const [a, d] of this.map) if (d.via === 'simulator') this.map.delete(a);
  }

  clear() {
    this.map.clear();
    this.dirty = true;
  }
}
