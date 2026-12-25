import { describe, expect, it } from 'vitest';
import { MarketSimulator } from '../src/core/simulator';
import { tokensFromPairs, WSOL_MINT, type DexPair } from '../src/data/dexscreener';
import { fmtPrice, fmtSignedSol, fmtPercent, fmtUsdCompact, fmtAge } from '../src/core/format';
import { assessRisk } from '../src/core/security';
import { mergeSettings, defaultSettings } from '../src/core/settings';
import { newPortfolio, PaperTradingEngine, withoutDemo } from '../src/core/paper';
import { NOW, token } from './fixtures';

describe('MarketSimulator', () => {
  it('is deterministic for a seed', () => {
    const a = new MarketSimulator(7, NOW);
    const b = new MarketSimulator(7, NOW);
    a.tick(NOW + 30_000);
    b.tick(NOW + 30_000);
    expect(a.tokens.map((t) => t.priceSOL)).toEqual(b.tokens.map((t) => t.priceSOL));
  });

  it('only creates simulated, non-base58 addresses', () => {
    const s = new MarketSimulator(1, NOW);
    s.tick(NOW + 120_000);
    for (const t of s.tokens) {
      expect(t.source).toBe('simulated');
      expect(t.address.startsWith('SIM')).toBe(true);
      expect(t.priceSOL).toBeGreaterThan(0);
    }
  });

  it('caps catch-up and history, and prunes', () => {
    const s = new MarketSimulator(3, NOW, 4);
    s.tick(NOW + 3_600_000);
    const h = s.history(s.tokens[0].address);
    expect(h.length).toBeLessThanOrEqual(3_600);
    s.maxTokens = 2;
    const keep = s.tokens[s.tokens.length - 1].address;
    s.prune(new Set([keep]));
    expect(s.tokens.length).toBe(2);
    expect(s.token(keep)).toBeDefined();
  });

  it('publishes new snapshots instead of mutating old ones', () => {
    const s = new MarketSimulator(5, NOW, 2);
    const before = s.tokens[0];
    const price = before.priceSOL;
    s.tick(NOW + 10_000);
    expect(before.priceSOL).toBe(price);
  });
});

describe('DexScreener mapping', () => {
  const pair = (o: Partial<DexPair>): DexPair => ({
    chainId: 'solana',
    baseToken: { address: 'MintA', name: 'A', symbol: 'A' },
    quoteToken: { address: WSOL_MINT },
    priceNative: '0.000002',
    priceUsd: '0.0004',
    liquidity: { usd: 1000 },
    txns: { m5: { buys: 5, sells: 2 } },
    volume: { h24: 100, m5: 10 },
    priceChange: { m5: 3 },
    pairCreatedAt: NOW - 1000,
    ...o,
  });

  it('keeps the most liquid Solana pair and labels it live', () => {
    const tokens = tokensFromPairs([pair({}), pair({ liquidity: { usd: 5000 }, priceNative: '0.000003' }), pair({ chainId: 'base' })], 200, NOW);
    expect(tokens.length).toBe(1);
    expect(tokens[0].priceSOL).toBe(0.000003);
    expect(tokens[0].source).toBe('dexscreener');
    expect(tokens[0].txns5m).toEqual({ buys: 5, sells: 2 });
    expect(tokens[0].topHoldersPercent).toBeUndefined();
  });

  it('converts USD price when the quote is not SOL, drops priceless pairs', () => {
    const t = tokensFromPairs([pair({ quoteToken: { address: 'USDC' }, priceUsd: '0.5' }), pair({ baseToken: { address: 'B' }, priceUsd: undefined })], 250, NOW);
    expect(t.length).toBe(1);
    expect(t[0].priceSOL).toBeCloseTo(0.002);
  });
});

describe('formatting, risk, settings, demo', () => {
  it('formats', () => {
    expect(fmtPrice(0.0000001234)).toBe('0.0₆1234');
    expect(fmtPrice(0.01234)).toBe('0.01234');
    expect(fmtPrice(12.5)).toBe('12.50');
    expect(fmtSignedSol(0.0001)).toBe('0.000');
    expect(fmtSignedSol(-1.5)).toBe('-1.500');
    expect(fmtPercent(12.345)).toBe('+12.3%');
    expect(fmtUsdCompact(12_400)).toBe('$12.4K');
    expect(fmtAge(125_000)).toBe('2m');
  });

  it('reports unknown risk inputs as unknown', () => {
    const live = token('L', { source: 'dexscreener' });
    expect(assessRisk(live, NOW).missing.length).toBe(5);
    expect(assessRisk(live, NOW).score).toBeGreaterThan(40);
    expect(assessRisk(token('X', { liquidityUSD: 500, createdAt: NOW - 60_000 }), NOW).score).toBeGreaterThan(60);
  });

  it('merges saved settings tolerantly', () => {
    const s = mergeSettings({ strategy: { buyAmountSOL: 0.7, bogus: 1, takeProfitPercent: 'x' }, dataSource: 'nope' });
    expect(s.strategy.buyAmountSOL).toBe(0.7);
    expect(s.strategy.takeProfitPercent).toBe(defaultSettings.strategy.takeProfitPercent);
    expect(s.dataSource).toBe('simulated');
    expect(s.live.isEnabled).toBe(false);
    expect(mergeSettings(null)).toEqual(defaultSettings);
  });

  it('removes the demo trades of older versions, with the profit they showed', () => {
    const e = new PaperTradingEngine(newPortfolio(10, NOW - 9e6), defaultSettings.execution);
    e.buy({ address: 'SIMdemo', symbol: 'D', name: 'D' }, 1, 1e-6, 'strategyEntry', 'demo:SIMdemo', NOW - 8e6);
    e.sellFraction(e.state.ledger.positions[0].id, 1, 3e-6, 'takeProfit', NOW - 7e6);
    e.buy({ address: 'SIMreal', symbol: 'R', name: 'R' }, 1, 1e-6, 'manual', undefined, NOW - 6e6);
    e.sellFraction(e.state.ledger.positions[1].id, 1, 0.9e-6, 'manual', NOW - 5e6);
    expect(e.state.cashSOL).toBeGreaterThan(11.5);
    const clean = withoutDemo(e.state);
    expect(clean.ledger.positions.map((p) => p.token.symbol)).toEqual(['R']);
    expect(clean.ledger.trades.length).toBe(2);
    expect(clean.cashSOL).toBeCloseTo(10 + clean.ledger.positions[0].realizedPNLSOL, 9);
    expect(withoutDemo(clean)).toBe(clean);
  });
});
