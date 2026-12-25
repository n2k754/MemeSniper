import type { Token } from '../core/types';
import { defaultFetcher, getJSON, HttpError, RateGate, type Fetcher } from '../wallet/http';

export const WSOL_MINT = 'So11111111111111111111111111111111111111112';

export interface DexPair {
  chainId: string;
  dexId?: string;
  pairAddress?: string;
  baseToken: { address: string; name?: string; symbol?: string };
  quoteToken: { address: string; name?: string; symbol?: string };
  priceNative?: string;
  priceUsd?: string;
  txns?: Record<string, { buys?: number; sells?: number }>;
  volume?: Record<string, number>;
  priceChange?: Record<string, number>;
  liquidity?: { usd?: number };
  fdv?: number;
  marketCap?: number;
  pairCreatedAt?: number;
  info?: { imageUrl?: string };
}

/** DexScreener allows 300 requests per minute. */
export const dexGate = new RateGate(280, 60_000);

/** Public, keyless DexScreener API. Read-only market data for Solana pairs. */
export class DexScreenerClient {
  constructor(public baseURL = 'https://api.dexscreener.com', private fetcher: Fetcher = defaultFetcher) {}

  /** Latest token profiles on Solana (new and promoted tokens). */
  async latestSolanaTokenAddresses(): Promise<string[]> {
    const profiles = await getJSON<{ chainId: string; tokenAddress: string }[]>(this.fetcher, `${this.baseURL}/token-profiles/latest/v1`);
    const seen = new Set<string>();
    return profiles.filter((p) => p.chainId === 'solana' && !seen.has(p.tokenAddress) && seen.add(p.tokenAddress)).map((p) => p.tokenAddress);
  }

  /** Pairs for token addresses, 30 per request, the requests side by side. */
  async pairs(addresses: string[]): Promise<DexPair[]> {
    const chunks: string[][] = [];
    for (let i = 0; i < addresses.length; i += 30) chunks.push(addresses.slice(i, i + 30));
    return (await Promise.all(chunks.map(async (c) => {
      await dexGate.take();
      return getJSON<DexPair[]>(this.fetcher, `${this.baseURL}/tokens/v1/solana/${c.join(',')}`);
    }))).flat();
  }

  async search(query: string): Promise<DexPair[]> {
    const r = await getJSON<{ pairs?: DexPair[] }>(this.fetcher, `${this.baseURL}/latest/dex/search?q=${encodeURIComponent(query)}`);
    return r.pairs ?? [];
  }

  /** SOL price in USD from the most liquid SOL pair. */
  async solPriceUSD(): Promise<number> {
    const pairs = (await this.pairs([WSOL_MINT])).filter(
      (p) => p.chainId === 'solana' && p.baseToken.address === WSOL_MINT && Number(p.priceUsd) > 0,
    );
    pairs.sort((a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0));
    const price = Number(pairs[0]?.priceUsd);
    if (!(price > 0)) throw new HttpError(0, 'Prix du SOL indisponible.');
    return price;
  }
}

export function tokenFromPair(p: DexPair, solPriceUSD: number, detectedAt: number): Token | undefined {
  const priceUSD = Number(p.priceUsd);
  if (!(priceUSD > 0) || !(solPriceUSD > 0)) return undefined;
  const native = Number(p.priceNative);
  const priceSOL = p.quoteToken.address === WSOL_MINT && native > 0 ? native : priceUSD / solPriceUSD;
  const txn = (k: string) => ({ buys: p.txns?.[k]?.buys ?? 0, sells: p.txns?.[k]?.sells ?? 0 });
  return {
    address: p.baseToken.address,
    name: p.baseToken.name ?? 'Inconnu',
    symbol: p.baseToken.symbol ?? '???',
    imageUrl: p.info?.imageUrl,
    pairAddress: p.pairAddress,
    dexId: p.dexId,
    createdAt: p.pairCreatedAt ?? detectedAt,
    detectedAt,
    priceSOL,
    priceUSD,
    marketCapUSD: p.marketCap ?? p.fdv ?? 0,
    liquidityUSD: p.liquidity?.usd ?? 0,
    volume24hUSD: p.volume?.h24 ?? 0,
    volume5mUSD: p.volume?.m5 ?? 0,
    priceChange5m: p.priceChange?.m5 ?? 0,
    priceChange1h: p.priceChange?.h1 ?? 0,
    priceChange24h: p.priceChange?.h24 ?? 0,
    txns5m: txn('m5'),
    txns24h: txn('h24'),
    source: 'dexscreener',
  };
}

/** Keeps, for each token, its most liquid Solana pair. */
export function tokensFromPairs(pairs: DexPair[], solPriceUSD: number, detectedAt: number, previous: Map<string, Token> = new Map()): Token[] {
  const best = new Map<string, DexPair>();
  for (const p of pairs) {
    if (p.chainId !== 'solana' || p.baseToken.address === WSOL_MINT) continue;
    const cur = best.get(p.baseToken.address);
    if (cur && (cur.liquidity?.usd ?? 0) >= (p.liquidity?.usd ?? 0)) continue;
    best.set(p.baseToken.address, p);
  }
  const out: Token[] = [];
  for (const p of best.values()) {
    const t = tokenFromPair(p, solPriceUSD, previous.get(p.baseToken.address)?.detectedAt ?? detectedAt);
    if (t) out.push(t);
  }
  return out;
}
