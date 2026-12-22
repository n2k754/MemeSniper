import { describe, expect, it } from 'vitest';
import { PaperTradingEngine, newPortfolio, portfolioFromJSON, portfolioToJSON, downsample } from '../src/core/paper';
import { computeMetrics } from '../src/core/metrics';
import { TradingError } from '../src/core/ledger';
import { entryPrice, exitPrice, tokenRef, unrealizedPNL } from '../src/core/types';
import { NOW, close, token } from './fixtures';

const engine = (fee = 0.001, slip = 1, bal = 10) => new PaperTradingEngine(newPortfolio(bal, NOW - 86_400_000), { feeSOL: fee, slippagePercent: slip });
const T = tokenRef(token('AAA'));

describe('PaperTradingEngine', () => {
  it('buys with slippage and fee', () => {
    const e = engine();
    const t = e.buy(T, 1, 1e-6, 'manual', undefined, NOW);
    expect(close(t.fillPriceSOL, 1.01e-6)).toBe(true);
    expect(close(t.quantity, 1 / 1.01e-6)).toBe(true);
    expect(close(t.netSOL, 1.001)).toBe(true);
    expect(close(e.state.cashSOL, 10 - 1.001)).toBe(true);
    const p = e.state.ledger.openPositions[0];
    expect(close(p.costBasisSOL, 1.001)).toBe(true);
    expect(close(entryPrice(p), 1.01e-6)).toBe(true);
  });

  it('sells fully with realized PNL = proceeds − cost', () => {
    const e = engine();
    const b = e.buy(T, 1, 1e-6, 'manual', undefined, NOW);
    const s = e.sellFraction(b.positionId, 1, 2e-6, 'takeProfit', NOW + 1000);
    const gross = b.quantity * 2e-6 * 0.99;
    expect(close(s.grossSOL, gross)).toBe(true);
    expect(close(s.realizedPNLSOL!, gross - 0.001 - 1.001)).toBe(true);
    const p = e.state.ledger.position(b.positionId)!;
    expect(p.status).toBe('closed');
    expect(p.closeReason).toBe('takeProfit');
    expect(close(exitPrice(p)!, 2e-6 * 0.99)).toBe(true);
    expect(close(e.state.cashSOL, 10 - 1.001 + gross - 0.001)).toBe(true);
  });

  it('partial sell releases proportional cost basis', () => {
    const e = engine(0, 0);
    const b = e.buy(T, 1, 1e-6, 'manual', undefined, NOW);
    const s = e.sellFraction(b.positionId, 0.25, 1e-6, 'manual', NOW);
    expect(close(s.realizedPNLSOL!, 0)).toBe(true);
    const p = e.state.ledger.position(b.positionId)!;
    expect(p.status).toBe('open');
    expect(close(p.costBasisSOL, 0.75)).toBe(true);
    expect(close(p.quantity, 750_000)).toBe(true);
  });

  it('adds to an existing position (average entry)', () => {
    const e = engine(0, 0);
    e.buy(T, 1, 1e-6, 'manual', undefined, NOW);
    e.buy(T, 1, 2e-6, 'manual', undefined, NOW + 1);
    expect(e.state.ledger.positions.length).toBe(1);
    const p = e.state.ledger.positions[0];
    expect(close(p.quantity, 1_500_000)).toBe(true);
    expect(close(entryPrice(p), 2 / 1_500_000)).toBe(true);
  });

  it('rejects bad orders', () => {
    const e = engine();
    expect(() => e.buy(T, 0, 1e-6, 'manual', undefined, NOW)).toThrow(TradingError);
    expect(() => e.buy(T, 1, 0, 'manual', undefined, NOW)).toThrow(TradingError);
    expect(() => e.buy(T, 20, 1e-6, 'manual', undefined, NOW)).toThrow(/Solde insuffisant/);
    const b = e.buy(T, 1, 1e-6, 'manual', 'sig', NOW);
    expect(() => e.buy(T, 1, 1e-6, 'manual', 'sig', NOW)).toThrow(/déjà/);
    e.sellFraction(b.positionId, 1, 1e-6, 'manual', NOW);
    expect(() => e.sellFraction(b.positionId, 1, 1e-6, 'manual', NOW)).toThrow(/fermée/);
    expect(() => e.sellFraction('nope', 1, 1e-6, 'manual', NOW)).toThrow(/introuvable/);
  });

  it('max buy spends exactly the balance', () => {
    const e = engine(0.0015, 1, 1);
    e.buy(T, e.maxBuyAmountSOL, 1e-6, 'manual', undefined, NOW);
    expect(e.state.cashSOL).toBeCloseTo(0, 12);
  });

  it('fee never exceeds proceeds', () => {
    const e = engine(0.3, 0);
    const b = e.buy(T, 0.01, 1e-6, 'manual', undefined, NOW);
    const s = e.sellFraction(b.positionId, 1, 1e-6, 'manual', NOW);
    expect(close(s.feeSOL, 0.01)).toBe(true);
    expect(s.netSOL).toBe(0);
  });

  it('metrics: equity, unrealized and win rate', () => {
    const e = engine(0, 0);
    const b1 = e.buy(T, 1, 1e-6, 'manual', undefined, NOW);
    const t2 = tokenRef(token('BBB'));
    const b2 = e.buy(t2, 1, 1e-6, 'manual', undefined, NOW);
    e.sellFraction(b2.positionId, 1, 2e-6, 'manual', NOW + 1);
    const m = computeMetrics(e.state, { [T.address]: 1.5e-6 }, NOW + 2);
    expect(close(m.positionsValueSOL, 1.5)).toBe(true);
    expect(close(m.unrealizedPNLSOL, 0.5)).toBe(true);
    expect(close(m.realizedPNLSOL, 1)).toBe(true);
    expect(close(m.totalValueSOL, 11.5)).toBe(true);
    expect(m.winRate).toBe(100);
    expect(close(unrealizedPNL(e.state.ledger.position(b1.positionId)!, 1.5e-6), 0.5)).toBe(true);
  });

  it('round-trips through JSON', () => {
    const e = engine();
    const b = e.buy(T, 1, 1e-6, 'manual', 'sig1', NOW);
    e.sellFraction(b.positionId, 0.5, 1.2e-6, 'manual', NOW + 5);
    const back = portfolioFromJSON(JSON.parse(JSON.stringify(portfolioToJSON(e.state))));
    expect(back.cashSOL).toBe(e.state.cashSOL);
    expect(back.ledger.trades).toEqual(e.state.ledger.trades);
    expect(back.ledger.hasProcessed('sig1')).toBe(true);
  });

  it('downsamples equity keeping ends', () => {
    const pts = Array.from({ length: 100 }, (_, i) => i);
    const d = downsample(pts, 10);
    expect(d.length).toBe(10);
    expect(d[0]).toBe(0);
    expect(d[9]).toBe(99);
  });

  it('frees positions whose simulated token is gone, and only those', () => {
    const e = new PaperTradingEngine(newPortfolio(10, NOW), { feeSOL: 0.001, slippagePercent: 1 });
    const real = { address: '7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr', symbol: 'REAL', name: 'Real' };
    for (const t of [tokenRef(token('GONE')), tokenRef(token('HERE')), real]) e.buy(t, 0.5, 1e-6, 'strategyEntry', undefined, NOW);
    expect(e.closeOrphans((a) => a === token('HERE').address, NOW + 1)).toBe(1);
    expect(e.state.ledger.openPositions.map((p) => p.token.symbol)).toEqual(['HERE', 'REAL']);
    expect(e.state.ledger.closedPositions[0].closeReason).toBe('feedLost');
  });
});
