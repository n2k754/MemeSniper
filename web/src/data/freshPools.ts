import type { Token } from '../core/types';
import type { ChainEvent } from './chainEvents';

type Trade = Extract<ChainEvent, { kind: 'trade' }>;

interface Fresh {
  mint: string;
  openedAt: number;
  firstPrice?: number;
  price?: number;
  reserveSOL: number;
  buys: number;
  sells: number;
  volumeSOL: number;
}

/** Active pools send a lot of messages: only the latest ones are followed, and only until a market lists them. */
const MAX_POOLS = 6;
const MAX_MS = 3 * 60_000;
/** Before this age, too little activity is not an answer yet. */
const YOUNG_MS = 60_000;

/**
 * Market data of the pools that just opened, counted from their own trades. Market sites list a new pool
 * about half a minute after it opens; until then this is the only source. Everything here was really traded:
 * what happened before the app started listening is missing, never estimated.
 */
export class FreshPools {
  private pools = new Map<string, Fresh>();

  open(pool: string, mint: string, solLiquidity: number, openedAt: number, now: number) {
    if (now - openedAt > MAX_MS || this.pools.has(pool)) return;
    this.pools.set(pool, { mint, openedAt, reserveSOL: solLiquidity, buys: 0, sells: 0, volumeSOL: 0 });
    if (this.pools.size > MAX_POOLS) this.pools.delete(this.pools.keys().next().value!);
  }

  /** The pool of a token still too young to be refused for its activity. */
  isYoung(mint: string, now: number) {
    for (const f of this.pools.values()) if (f.mint === mint) return now - f.openedAt < YOUNG_MS;
    return false;
  }

  poolOf(mint: string) {
    for (const [pool, f] of this.pools) if (f.mint === mint) return pool;
    return undefined;
  }

  mintOf(pool: string) {
    return this.pools.get(pool)?.mint;
  }

  close(pool: string) {
    this.pools.delete(pool);
  }

  clear() {
    this.pools.clear();
  }

  entries(now: number): [string, string][] {
    for (const [pool, f] of this.pools) if (now - f.openedAt > MAX_MS) this.pools.delete(pool);
    return [...this.pools].map(([pool, f]) => [pool, f.mint]);
  }

  /** `scale`: lamports per unit → SOL per token. */
  trade(e: Trade, scale: number) {
    const f = this.pools.get(e.pool ?? '');
    if (!f) return;
    if (e.side === 'buy') f.buys++;
    else f.sells++;
    f.volumeSOL += e.sol;
    f.reserveSOL = Math.max(0, e.reserveSOL + (e.side === 'buy' ? e.sol : -e.sol));
    if (e.priceAfter) {
      f.price = e.priceAfter * scale;
      f.firstPrice ??= f.price;
    }
  }

  /** The same fields as a market site, over the time since the pool opened. */
  token(pool: string, solUSD: number, supply: number, name: { symbol: string; name: string; detectedAt: number }): Token | undefined {
    const f = this.pools.get(pool);
    if (!f?.price || !f.firstPrice || !(solUSD > 0)) return undefined;
    const change = (f.price / f.firstPrice - 1) * 100;
    const volume = f.volumeSOL * solUSD;
    const txns = { buys: f.buys, sells: f.sells };
    return {
      address: f.mint, name: name.name, symbol: name.symbol, pairAddress: pool, dexId: 'pumpswap', createdAt: f.openedAt, detectedAt: name.detectedAt,
      priceSOL: f.price, priceUSD: f.price * solUSD, marketCapUSD: f.price * solUSD * supply, liquidityUSD: f.reserveSOL * 2 * solUSD,
      volume24hUSD: volume, volume5mUSD: volume, priceChange5m: change, priceChange1h: change, priceChange24h: change, txns5m: { ...txns }, txns24h: { ...txns }, source: 'dexscreener',
    };
  }
}
