import { SeededRandom } from './rng';
import type { PricePoint, Token } from './types';

export type MarketEvent = { kind: 'newToken'; token: Token } | { kind: 'rugPull'; token: Token };

type Regime = 'launch' | 'accumulation' | 'pump' | 'distribution' | 'bleed' | 'dead';

/** drift and volatility per second */
const dynamics: Record<Regime, [number, number]> = {
  launch: [0.003, 0.03],
  pump: [0.004, 0.025],
  accumulation: [0.0002, 0.012],
  distribution: [-0.0025, 0.02],
  bleed: [-0.0008, 0.01],
  dead: [-0.0003, 0.004],
};

const activity: Record<Regime, number> = { launch: 6, pump: 5, accumulation: 2.5, distribution: 4, bleed: 1.5, dead: 0.3 };

interface Tick {
  t: number;
  priceSOL: number;
  volumeUSD: number;
  buys: number;
  sells: number;
}

interface SimToken {
  /** Published snapshot, replaced (never mutated) by refreshMetrics. */
  token: Token;
  price: number;
  liquidity: number;
  regime: Regime;
  regimeSecondsLeft: number;
  launchPriceSOL: number;
  launchLiquidityUSD: number;
  ticks: Tick[];
  lastTick: number;
  totalVolumeUSD: number;
  totalBuys: number;
  totalSells: number;
  rugged: boolean;
}

export const SIM_SUPPLY = 1_000_000_000;
export const SIM_PREFIX = 'SIM';
const MAX_TICKS = 3_600;
const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

const adjectives = ['Quantum', 'Neon', 'Cosmic', 'Laser', 'Turbo', 'Hyper', 'Pixel', 'Velvet', 'Atomic', 'Lunar', 'Solar', 'Glitch',
  'Crystal', 'Thunder', 'Shadow', 'Golden', 'Rapid', 'Frosty', 'Chrome', 'Electric', 'Silent', 'Wild', 'Tiny', 'Mega', 'Stealth'];
const nouns = ['Hamster', 'Otter', 'Toad', 'Llama', 'Walrus', 'Gecko', 'Penguin', 'Ferret', 'Koala', 'Badger', 'Lobster', 'Mantis',
  'Narwhal', 'Raccoon', 'Panda', 'Falcon', 'Bison', 'Moth', 'Yak', 'Sloth', 'Squid', 'Puffin', 'Weasel', 'Beetle', 'Marmot'];

/**
 * Synthetic memecoin market: launches, pumps, distributions and rug pulls.
 * Every token is marked 'simulated' and its address starts with "SIM" ("I" is not base58),
 * so it can never be confused with or traded as a real mint.
 */
export class MarketSimulator {
  solPriceUSD = 180;
  launchProbability = 0.05;
  maxTokens = 60;
  private rng: SeededRandom;
  /** Separate draws, so the extra safety facts do not change the simulated prices. */
  private factRng: SeededRandom;
  private sims = new Map<string, SimToken>();
  private order: string[] = [];
  private lastTick: number;

  constructor(seed: number, now: number, initialTokenCount = 16) {
    this.rng = new SeededRandom(seed);
    this.factRng = new SeededRandom(seed ^ 0x5eed);
    // Whole seconds so ticks line up.
    this.lastTick = Math.floor(now / 1000) * 1000;
    for (let i = 0; i < initialTokenCount; i++) {
      const ageSec = Math.floor(this.rng.range(20, 6_000));
      this.spawn(this.lastTick - ageSec * 1000, this.lastTick, this.lastTick);
    }
  }

  get tokens(): Token[] {
    return this.order.map((a) => this.sims.get(a)!.token);
  }

  token(address: string) {
    return this.sims.get(address)?.token;
  }

  history(address: string): PricePoint[] {
    return this.sims.get(address)?.ticks.map((k) => ({ t: k.t, priceSOL: k.priceSOL, volumeUSD: k.volumeUSD })) ?? [];
  }

  /** Advances to `now` in one-second steps (at most 300 per call). */
  tick(now: number): MarketEvent[] {
    const elapsed = Math.floor((now - this.lastTick) / 1000);
    if (elapsed < 1) return [];
    const steps = Math.min(elapsed, 300);
    const end = this.lastTick + elapsed * 1000;
    const events: MarketEvent[] = [];
    for (let step = 1; step <= steps; step++) {
      const t = end - (steps - step) * 1000;
      this.solPriceUSD = Math.min(Math.max(this.solPriceUSD * Math.exp(this.rng.gaussian() * 0.0004), 60), 600);
      for (const address of this.order) {
        const ev = this.advance(this.sims.get(address)!, t);
        if (ev) events.push(ev);
      }
      if (this.rng.chance(this.launchProbability)) events.push({ kind: 'newToken', token: this.spawn(t, t, t) });
    }
    for (const address of this.order) this.refreshMetrics(address, end);
    this.lastTick = end;
    return events;
  }

  /** Removes the oldest tokens beyond maxTokens, never those in `keeping`. */
  prune(keeping: Set<string>) {
    if (this.order.length <= this.maxTokens) return;
    const removable = this.order
      .filter((a) => !keeping.has(a))
      .sort((x, y) => this.sims.get(x)!.token.createdAt - this.sims.get(y)!.token.createdAt);
    for (const a of removable.slice(0, this.order.length - this.maxTokens)) {
      this.sims.delete(a);
      this.order = this.order.filter((o) => o !== a);
    }
  }

  private spawn(createdAt: number, now: number, detectedAt: number): Token {
    const r = this.rng;
    const adj = r.pick(adjectives);
    const noun = r.pick(nouns);
    const symbol = (adj[0] + noun.slice(0, r.int(2, 4))).toUpperCase();
    const mcap = r.range(4_000, 60_000);
    const priceSOL = mcap / SIM_SUPPLY / this.solPriceUSD;
    const liquidity = mcap * r.range(0.25, 0.6);
    let address = SIM_PREFIX;
    for (let i = 0; i < 41; i++) address += BASE58[Math.floor(r.next() * BASE58.length)];
    const token: Token = {
      address, name: `${adj} ${noun}`, symbol, dexId: 'sim-amm', createdAt, detectedAt,
      priceSOL, priceUSD: priceSOL * this.solPriceUSD, marketCapUSD: mcap, liquidityUSD: liquidity,
      volume24hUSD: 0, volume5mUSD: 0, priceChange5m: 0, priceChange1h: 0, priceChange24h: 0,
      txns5m: { buys: 0, sells: 0 }, txns24h: { buys: 0, sells: 0 }, source: 'simulated',
      topHoldersPercent: r.range(12, 55), mintAuthorityRevoked: r.chance(0.85), freezeAuthorityRevoked: r.chance(0.9), lpBurned: r.chance(0.7),
    };
    const q = this.factRng;
    token.security = {
      checkedAt: createdAt, deepAt: createdAt, sources: ['simulator'], mintAuthorityRevoked: token.mintAuthorityRevoked, freezeAuthorityRevoked: token.freezeAuthorityRevoked,
      lpLockedPercent: token.lpBurned ? 100 : q.range(0, 60), topHoldersPercent: token.topHoldersPercent, topHolderPercent: token.topHoldersPercent! * q.range(0.12, 0.45),
      holderCount: q.int(40, 1_500), devPercent: q.chance(0.6) ? q.range(0, 2) : q.range(2, 25), devMints: q.chance(0.7) ? q.int(1, 5) : q.int(6, 200),
      devRugged: q.chance(0.08), traps: q.chance(0.05) ? ['le créateur peut bloquer tous les transferts'] : [], transferFeePercent: 0, sellable: true,
    };
    const sim: SimToken = {
      token, price: priceSOL, liquidity, regime: 'launch', regimeSecondsLeft: r.int(30, 120), launchPriceSOL: priceSOL, launchLiquidityUSD: liquidity,
      ticks: [{ t: createdAt, priceSOL, volumeUSD: 0, buys: 0, sells: 0 }], lastTick: createdAt,
      totalVolumeUSD: 0, totalBuys: 0, totalSells: 0, rugged: false,
    };
    for (let t = createdAt + 1000; t <= now; t += 1000) this.advance(sim, t);
    this.sims.set(address, sim);
    this.order.push(address);
    this.refreshMetrics(address, now);
    return sim.token;
  }

  private advance(sim: SimToken, t: number): MarketEvent | undefined {
    if (t <= sim.lastTick) return undefined;
    sim.lastTick = t;
    const r = this.rng;
    let event: MarketEvent | undefined;

    if (--sim.regimeSecondsLeft <= 0) {
      if (!sim.rugged && this.nextIsRug(sim.regime)) {
        sim.rugged = true;
        sim.price *= r.range(0.04, 0.25);
        sim.regime = 'dead';
        sim.regimeSecondsLeft = r.int(600, 3_600);
        event = { kind: 'rugPull', token: { ...sim.token, priceSOL: sim.price } };
      } else {
        sim.regime = this.nextRegime(sim.regime, sim.rugged);
        sim.regimeSecondsLeft = this.duration(sim.regime);
      }
    }

    const [drift, vol] = dynamics[sim.regime];
    const ret = drift + vol * r.gaussian();
    const price = Math.max(sim.price * Math.exp(ret), 1e-15);
    // Constant-product pool: pool value grows with sqrt(price).
    const liq = Math.max(50, sim.launchLiquidityUSD * Math.sqrt(price / sim.launchPriceSOL) * (sim.rugged ? 0.03 : 1));
    const lambda = activity[sim.regime] * (0.5 + Math.min(liq / 50_000, 2));
    const count = Math.floor(r.range(0, lambda * 2));
    const buyShare = Math.min(Math.max(0.5 + ret * 15, 0.12), 0.88);
    let buys = 0;
    for (let i = 0; i < count; i++) if (r.chance(buyShare)) buys++;
    const sells = count - buys;
    const volume = count * Math.max(5, liq * 0.004 * r.range(0.3, 1.7));

    sim.price = price;
    sim.liquidity = liq;
    sim.totalVolumeUSD += volume;
    sim.totalBuys += buys;
    sim.totalSells += sells;
    sim.ticks.push({ t, priceSOL: price, volumeUSD: volume, buys, sells });
    if (sim.ticks.length > MAX_TICKS) sim.ticks.splice(0, sim.ticks.length - MAX_TICKS);
    return event;
  }

  private refreshMetrics(address: string, now: number) {
    const sim = this.sims.get(address);
    if (!sim || sim.ticks.length === 0) return;
    const ticks = sim.ticks;
    const price = ticks[ticks.length - 1].priceSOL;
    const firstAtOrAfter = (cutoff: number) => {
      let lo = 0;
      let hi = ticks.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (ticks[mid].t < cutoff) lo = mid + 1;
        else hi = mid;
      }
      return Math.min(lo, ticks.length - 1);
    };
    const change = (sec: number) => {
      const ref = ticks[firstAtOrAfter(now - sec * 1000)].priceSOL;
      return ref > 0 ? (price / ref - 1) * 100 : 0;
    };
    let vol5 = 0;
    let b5 = 0;
    let s5 = 0;
    for (let i = firstAtOrAfter(now - 300_000); i < ticks.length; i++) {
      vol5 += ticks[i].volumeUSD;
      b5 += ticks[i].buys;
      s5 += ticks[i].sells;
    }
    const priceUSD = price * this.solPriceUSD;
    // New object each refresh so UI memoization sees the change.
    sim.token = {
      ...sim.token,
      priceSOL: price,
      priceUSD,
      marketCapUSD: priceUSD * SIM_SUPPLY,
      liquidityUSD: sim.liquidity,
      priceChange5m: change(300),
      priceChange1h: change(3_600),
      priceChange24h: sim.launchPriceSOL > 0 ? (price / sim.launchPriceSOL - 1) * 100 : 0,
      volume5mUSD: vol5,
      volume24hUSD: sim.totalVolumeUSD,
      txns5m: { buys: b5, sells: s5 },
      txns24h: { buys: sim.totalBuys, sells: sim.totalSells },
    };
  }

  private nextIsRug(regime: Regime) {
    const p: Record<Regime, number> = { launch: 0.08, pump: 0.05, distribution: 0.1, bleed: 0.08, accumulation: 0.04, dead: 0 };
    return p[regime] > 0 && this.rng.chance(p[regime]);
  }

  private nextRegime(regime: Regime, rugged: boolean): Regime {
    if (rugged) return this.rng.chance(0.02) ? 'bleed' : 'dead';
    const tables: Record<Regime, [Regime, number][]> = {
      launch: [['pump', 0.5], ['accumulation', 0.3], ['distribution', 0.2]],
      accumulation: [['pump', 0.35], ['accumulation', 0.25], ['distribution', 0.25], ['bleed', 0.15]],
      pump: [['distribution', 0.45], ['accumulation', 0.35], ['pump', 0.2]],
      distribution: [['bleed', 0.35], ['accumulation', 0.4], ['pump', 0.25]],
      bleed: [['accumulation', 0.4], ['dead', 0.35], ['pump', 0.25]],
      dead: [['dead', 0.9], ['accumulation', 0.1]],
    };
    const table = tables[regime];
    let roll = this.rng.next();
    for (const [next, p] of table) {
      if (roll < p) return next;
      roll -= p;
    }
    return table[table.length - 1][0];
  }

  private duration(regime: Regime) {
    const d: Record<Regime, [number, number]> = {
      launch: [30, 120], pump: [20, 180], accumulation: [30, 300], distribution: [20, 150], bleed: [60, 400], dead: [300, 1_800],
    };
    return this.rng.int(d[regime][0], d[regime][1]);
  }
}
