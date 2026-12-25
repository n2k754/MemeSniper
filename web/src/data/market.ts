import { MarketSimulator, type MarketEvent } from '../core/simulator';
import type { DataSource, PricePoint, Token } from '../core/types';
import { isValidSolanaAddress } from '../wallet/keypair';
import { DexScreenerClient, tokensFromPairs, type DexPair } from './dexscreener';
import { Batcher } from './workers';

/** Discovery of new tokens and refresh of the whole list. */
const LIVE_POLL_MS = 5_000;
/** Prices of open positions: exits depend on them. Well under DexScreener's 300 requests per minute. */
const PINNED_POLL_MS = 1_500;
const ERROR_BACKOFF_MS = 15_000;
const MAX_LIVE_HISTORY = 2_000;
/** Tokens suggested by the other detectors are followed this long, then only if they still stand out. */
const SUGGESTED_TTL_MS = 20 * 60_000;
const MAX_SUGGESTED = 90;
const MAX_LIVE_TOKENS = 150;
/** A price read in the pool itself beats DexScreener's for this long. */
const POOL_PRICE_MS = 15_000;
/** Heard this recently, a price is the real one. */
const REAL_PRICE_MS = 5_000;
/** While listening without a break, no news means no trade: the last price still stands, up to this long. */
const STANDING_PRICE_MS = 60_000;

/**
 * One source of market data, two providers: the simulator (ticked every second, every token labeled
 * SIMULATED) and DexScreener (polled every 5 s, open positions every 1.5 s, real Solana tokens labeled LIVE).
 */
export class MarketService {
  tokens: Token[] = [];
  prices: Record<string, number> = {};
  solPriceUSD = 180;
  lastUpdate?: number;
  isLoading = false;
  lastError?: string;
  revision = 0;

  private simulator: MarketSimulator;
  private liveTokens = new Map<string, Token>();
  private liveHistory = new Map<string, PricePoint[]>();
  private tracked = new Set<string>();
  private suggested = new Map<string, number>();
  private lastSolRefresh = 0;
  private lastPoll = 0;
  private lastPinnedPoll = 0;
  private pinnedBusy = false;
  private lastPinnedOk = 0;
  private dex = new DexScreenerClient();
  private loads = new Batcher<string, DexPair[]>(async (keys) => {
    const out = new Map<string, DexPair[]>();
    for (const p of await this.dex.pairs(keys)) out.set(p.baseToken.address, [...(out.get(p.baseToken.address) ?? []), p]);
    return out;
  }, 30);
  private solLoad?: Promise<number>;
  private poolPrices = new Map<string, { priceSOL: number; at: number; keepMs: number }>();

  pinned: () => Set<string> = () => new Set();
  onEvents: (e: MarketEvent[]) => void = () => {};
  onChange: () => void = () => {};
  /** Since when the trades of this token are all heard, if they are. */
  hearingSince: (address: string) => number | undefined = () => undefined;
  /** The pool that just opened for this token, while it is followed directly. */
  freshPool: (address: string) => string | undefined = () => undefined;
  /** A market site now lists that pool: it takes over. */
  onListed: (address: string, t: Token) => void = () => {};
  /** Completes a real token with what is known about it, before anyone sees it. */
  decorate: (t: Token) => void = () => {};

  constructor(public source: DataSource, now = Date.now()) {
    this.simulator = new MarketSimulator(now % 2 ** 31, now);
    if (source === 'simulated') this.publishSimulated(now);
  }

  setSource(next: DataSource) {
    if (next === this.source) return;
    this.source = next;
    this.lastError = undefined;
    this.tokens = [];
    this.prices = {};
    this.poolPrices.clear();
    this.lastPoll = 0;
    this.lastUpdate = undefined;
    if (next === 'simulated') this.publishSimulated(Date.now());
    this.onChange();
  }

  token(address: string) {
    return this.source === 'simulated' ? this.simulator.token(address) : this.liveTokens.get(address);
  }

  history(address: string): PricePoint[] {
    return this.source === 'simulated' ? this.simulator.history(address) : this.liveHistory.get(address) ?? [];
  }

  track(t: Token) {
    if (t.source !== 'dexscreener') return;
    this.tracked.add(t.address);
    if (!this.liveTokens.has(t.address)) {
      this.liveTokens.set(t.address, t);
      this.appendHistory(t, undefined, Date.now());
      this.publishLive();
    }
  }

  /** Real tokens found by another detector: followed from the next refresh. */
  suggest(addresses: string[], now = Date.now()) {
    for (const a of addresses) if (isValidSolanaAddress(a)) this.suggested.set(a, Math.max(now, this.suggested.get(a) ?? 0));
    // The most recently suggested stay.
    if (this.suggested.size > MAX_SUGGESTED) this.suggested = new Map([...this.suggested].sort((a, b) => b[1] - a[1]).slice(0, MAX_SUGGESTED));
  }

  /** Market data of one token now, without waiting for the next refresh. undefined = no market lists it yet. */
  async load(address: string): Promise<Token | undefined> {
    const [pairs] = await Promise.all([this.loads.get(address), this.lastSolRefresh ? undefined : this.refreshSol(Date.now())]);
    if (this.source !== 'dexscreener') return undefined;
    // The regular refresh may have brought it meanwhile; open positions have their own.
    const known = this.liveTokens.get(address);
    if (known && this.pinned().has(address)) return known;
    const now = Date.now();
    const [t] = tokensFromPairs(pairs ?? [], this.solPriceUSD, now, this.liveTokens);
    if (!t) return known;
    this.keep(t, now);
    this.publishLive();
    return this.liveTokens.get(address);
  }

  /** A token followed from the trades of its own pool, until a market site lists it. */
  observe(t: Token, now: number) {
    if (this.source !== 'dexscreener' || !this.lastSolRefresh) return;
    const isNew = !this.liveTokens.has(t.address);
    const h = this.liveHistory.get(t.address);
    if (!h || now - (h[h.length - 1]?.t ?? 0) >= 500) this.appendHistory(t, this.liveTokens.get(t.address), now);
    this.decorate(t);
    this.liveTokens.set(t.address, t);
    this.publishLive();
    if (isNew) this.onEvents([{ kind: 'newToken', token: t }]);
  }

  private async refreshSol(now: number) {
    this.solLoad ??= this.dex.solPriceUSD().finally(() => { this.solLoad = undefined; });
    this.solPriceUSD = await this.solLoad;
    this.lastSolRefresh = now;
  }

  private keep(t: Token, now: number) {
    const prev = this.liveTokens.get(t.address);
    const fresh = this.freshPool(t.address);
    if (fresh) {
      const same = fresh === t.pairAddress;
      this.onListed(t.address, t);
      // Market sites still show the launch curve, empty since the real pool opened: only its name is of use.
      if (!same) return prev;
    }
    const pool = this.poolPrices.get(t.address);
    if (pool && (now - pool.at < pool.keepMs || this.stands(t.address, pool.at, now))) this.reprice(t, pool.priceSOL);
    this.appendHistory(t, prev, now);
    this.decorate(t);
    this.liveTokens.set(t.address, t);
    return prev;
  }

  private stands(address: string, at: number, now: number) {
    return now - at < STANDING_PRICE_MS && (this.hearingSince(address) ?? Infinity) <= at;
  }

  /** Is this the pool's price, or only what a market site showed some seconds ago? */
  isReal(address: string, now: number) {
    if (this.source === 'simulated') return true;
    const at = this.poolPrices.get(address)?.at;
    return at !== undefined && (now - at <= REAL_PRICE_MS || this.stands(address, at, now));
  }

  /** In a pool the dollar value moves with the square root of the price: both change together, or it would look like a withdrawal. */
  private reprice(t: Token, priceSOL: number) {
    if (t.priceSOL > 0) t.liquidityUSD *= Math.sqrt(priceSOL / t.priceSOL);
    if (t.priceSOL > 0) t.marketCapUSD *= priceSOL / t.priceSOL;
    t.priceSOL = priceSOL;
    t.priceUSD = priceSOL * this.solPriceUSD;
  }

  /**
   * Price left by a trade, read in the pool itself, or paid by a quote. Returns false when it cannot be the same
   * token's price. A quote is a single picture: it steps aside for the market site after a few seconds.
   */
  livePrice(address: string, priceSOL: number, now: number, from: 'trade' | 'quote' = 'trade'): boolean {
    const keepMs = from === 'trade' ? POOL_PRICE_MS : REAL_PRICE_MS;
    const old = this.liveTokens.get(address);
    // A pool just opened: its market data is about to be made from the same trades.
    if (!old && priceSOL > 0 && Number.isFinite(priceSOL)) this.poolPrices.set(address, { priceSOL, at: now, keepMs });
    if (!old || !(priceSOL > 0) || !Number.isFinite(priceSOL) || priceSOL > old.priceSOL * 50 || priceSOL < old.priceSOL / 1_000) return false;
    this.poolPrices.set(address, { priceSOL, at: now, keepMs });
    const t = { ...old };
    this.reprice(t, priceSOL);
    const h = this.liveHistory.get(address);
    if (!h || now - (h[h.length - 1]?.t ?? 0) >= 500) this.appendHistory(t, old, now);
    this.liveTokens.set(address, t);
    const i = this.tokens.indexOf(old);
    if (i >= 0) this.tokens = [...this.tokens.slice(0, i), t, ...this.tokens.slice(i + 1)];
    this.prices = { ...this.prices, [address]: priceSOL };
    this.revision++;
    return true;
  }

  /** Age of the prices of the current source. */
  feedAge(now: number) {
    return this.lastUpdate === undefined ? 0 : Math.max(0, now - this.lastUpdate);
  }

  async search(query: string): Promise<Token[]> {
    const q = query.trim();
    if (!q) return this.tokens;
    const local = () => {
      const l = q.toLowerCase();
      return this.tokens.filter((t) => t.name.toLowerCase().includes(l) || t.symbol.toLowerCase().includes(l) || t.address.toLowerCase().startsWith(l));
    };
    if (this.source === 'simulated') return local();
    try {
      return tokensFromPairs(await this.dex.search(q), this.solPriceUSD, Date.now(), this.liveTokens).sort((a, b) => b.liquidityUSD - a.liquidityUSD);
    } catch (e) {
      this.lastError = (e as Error).message;
      return local();
    }
  }

  /** Called every second by the app loop. */
  tick(now: number) {
    if (this.source === 'simulated') {
      const events = this.simulator.tick(now);
      this.simulator.prune(this.pinned());
      this.publishSimulated(now);
      if (events.length) this.onEvents(events);
    } else if (now - this.lastPoll >= LIVE_POLL_MS && !this.isLoading) {
      this.lastPoll = now;
      void this.refreshLive();
    } else if (now - this.lastPinnedPoll >= PINNED_POLL_MS && !this.isLoading && !this.pinnedBusy && this.lastSolRefresh > 0 && this.pinned().size > 0) {
      this.lastPinnedPoll = now;
      void this.refreshPinned();
    }
  }

  private publishSimulated(now: number) {
    this.tokens = this.simulator.tokens;
    this.prices = Object.fromEntries(this.tokens.map((t) => [t.address, t.priceSOL]));
    this.solPriceUSD = this.simulator.solPriceUSD;
    this.lastUpdate = now;
    this.revision++;
  }

  async refreshLive() {
    if (this.source !== 'dexscreener') return;
    this.isLoading = true;
    this.onChange();
    try {
      const now = Date.now();
      const [latest] = await Promise.all([this.dex.latestSolanaTokenAddresses(), now - this.lastSolRefresh > 60_000 ? this.refreshSol(now) : undefined]);
      const wanted = latest.slice(0, 30);
      for (const [a, at] of this.suggested) if (now - at > SUGGESTED_TTL_MS) this.suggested.delete(a);
      for (const a of new Set([...this.pinned(), ...this.tracked, ...this.suggested.keys()])) if (!wanted.includes(a) && isValidSolanaAddress(a)) wanted.push(a);
      // DexScreener caches each request separately: the same token can come back with an older price here.
      // Open positions follow their own fast refresh only, so a stale price never triggers a sale.
      const fast = now - this.lastPinnedOk < 10_000 ? this.pinned() : new Set<string>();
      const fresh = tokensFromPairs(await this.dex.pairs(wanted), this.solPriceUSD, now, this.liveTokens).filter((t) => !fast.has(t.address) || !this.liveTokens.has(t.address));
      if (this.source !== 'dexscreener') return; // switched while awaiting
      const firstLoad = this.liveTokens.size === 0;
      const events: MarketEvent[] = [];
      for (const t of fresh) {
        if (!this.keep(t, now) && !firstLoad) events.push({ kind: 'newToken', token: t });
      }
      this.pruneLive(new Set(wanted));
      this.lastError = undefined;
      this.lastUpdate = now;
      this.publishLive();
      if (events.length) this.onEvents(events);
    } catch (e) {
      this.lastError = `Données live indisponibles : ${(e as Error).message}`;
      this.lastPoll = Date.now() + ERROR_BACKOFF_MS - LIVE_POLL_MS;
    } finally {
      this.isLoading = false;
      this.onChange();
    }
  }

  /** Fast price refresh of the open positions only. */
  private async refreshPinned() {
    this.pinnedBusy = true;
    try {
      const wanted = [...this.pinned()].filter(isValidSolanaAddress);
      if (!wanted.length) return;
      const pairs = await this.dex.pairs(wanted);
      if (this.source !== 'dexscreener') return;
      const now = Date.now();
      for (const t of tokensFromPairs(pairs, this.solPriceUSD, now, this.liveTokens)) {
        this.keep(t, now);
      }
      this.lastPinnedOk = now;
      this.lastUpdate = now;
      this.publishLive();
      this.onChange();
    } catch {
      this.lastPinnedPoll = Date.now() + ERROR_BACKOFF_MS / 3; // the full refresh reports errors
    } finally {
      this.pinnedBusy = false;
    }
  }

  private appendHistory(t: Token, prev: Token | undefined, now: number) {
    // Interval volume estimated from the change of the 24 h volume between two polls.
    const vol = prev ? Math.max(0, t.volume24hUSD - prev.volume24hUSD) : 0;
    const h = this.liveHistory.get(t.address) ?? [];
    h.push({ t: now, priceSOL: t.priceSOL, volumeUSD: vol });
    if (h.length > MAX_LIVE_HISTORY) h.splice(0, h.length - MAX_LIVE_HISTORY);
    this.liveHistory.set(t.address, h);
  }

  private pruneLive(wanted: Set<string>) {
    if (this.liveTokens.size <= MAX_LIVE_TOKENS) return;
    const keep = new Set([...wanted, ...this.pinned(), ...this.tracked]);
    const removable = [...this.liveTokens.values()].filter((t) => !keep.has(t.address)).sort((a, b) => a.detectedAt - b.detectedAt);
    for (const t of removable.slice(0, this.liveTokens.size - MAX_LIVE_TOKENS)) {
      this.liveTokens.delete(t.address);
      this.liveHistory.delete(t.address);
      this.poolPrices.delete(t.address);
    }
  }

  private publishLive() {
    this.tokens = [...this.liveTokens.values()].sort((a, b) => b.detectedAt - a.detectedAt);
    this.prices = Object.fromEntries(this.tokens.map((t) => [t.address, t.priceSOL]));
    this.revision++;
  }
}
