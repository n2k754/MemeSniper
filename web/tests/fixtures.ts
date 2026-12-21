import type { Token } from '../src/core/types';

export const NOW = new Date(2026, 5, 15, 14, 0, 0).getTime();

export function token(symbol: string, o: Partial<Token> = {}): Token {
  return {
    address: o.address ?? `SIM${symbol}xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx`,
    name: `${symbol} Token`,
    symbol,
    createdAt: NOW - 10 * 60_000,
    detectedAt: NOW - 10 * 60_000,
    priceSOL: 1e-6,
    priceUSD: 1.8e-4,
    marketCapUSD: 180_000,
    liquidityUSD: 40_000,
    volume24hUSD: 50_000,
    volume5mUSD: 8_000,
    priceChange5m: 20,
    priceChange1h: 40,
    priceChange24h: 80,
    txns5m: { buys: 60, sells: 30 },
    txns24h: { buys: 600, sells: 400 },
    source: 'simulated',
    ...o,
  };
}

export const close = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps * Math.max(1, Math.abs(a), Math.abs(b));
