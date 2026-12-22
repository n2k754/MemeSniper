import { describe, expect, it } from 'vitest';
import { evaluateStrategy, entries, exits, gemKeeps, entrySignalId } from '../src/core/strategy';
import { assessGem } from '../src/core/gem';
import { PaperTradingEngine, newPortfolio } from '../src/core/paper';
import { PositionLedger } from '../src/core/ledger';
import { defaultStrategy, defaultExecution, type StrategyConfig } from '../src/core/settings';
import { tokenRef } from '../src/core/types';
import { NOW, token } from './fixtures';

const run = (tokens = [token('AAA')], ledger = new PositionLedger('paper'), c: Partial<StrategyConfig> = {}, cash = 10, equity = 10) =>
  evaluateStrategy({ config: { ...defaultStrategy, ...c }, execution: defaultExecution, tokens, ledger, availableSOL: cash, equitySOL: equity, allowEntries: true, now: NOW });

const held = (price = 1e-6, at = NOW - 60_000) => {
  const l = new PositionLedger('paper');
  l.recordBuy({ token: tokenRef(token('AAA')), quantity: 1_000_000, grossSOL: 1_000_000 * price, feeSOL: 0, marketPriceSOL: price, reason: 'strategyEntry', at });
  return l;
};

describe('StrategyEngine', () => {
  it('enters a token passing every filter', () => {
    const e = run();
    expect(entries(e).length).toBe(1);
    expect(entries(e)[0].amountSOL).toBe(0.25);
    expect(entries(e)[0].signalId).toBe(entrySignalId(token('AAA')));
  });

  it.each([
    [{ liquidityUSD: 100 }, 'liquidité trop faible'],
    [{ volume24hUSD: 10 }, 'volume trop faible'],
    [{ priceChange5m: 1 }, 'momentum trop faible'],
    [{ priceChange5m: 999 }, 'déjà pumpé'],
    [{ txns5m: { buys: 2, sells: 1 } }, 'trop peu de transactions'],
    [{ txns5m: { buys: 20, sells: 40 } }, 'pression vendeuse'],
    [{ createdAt: NOW - 5 * 3_600_000 }, 'trop ancien'],
    [{ priceSOL: 0 }, 'pas de prix'],
  ])('rejects %o', (o, why) => {
    const e = run([token('AAA', o)]);
    expect(entries(e).length).toBe(0);
    expect(e.skipped.AAA).toBe(why);
  });

  it('never re-enters a processed signal or a held token', () => {
    const l = new PositionLedger('paper');
    l.markProcessed(entrySignalId(token('AAA')));
    expect(run(undefined, l).skipped.AAA).toBe('déjà tradé');
    expect(run(undefined, held()).skipped.AAA).toBe('déjà détenu');
  });

  it('classic take profit, stop loss, max hold', () => {
    const classic = { quickSell: false };
    expect(exits(run([token('AAA', { priceSOL: 1.6001e-6 })], held(), classic))[0].reason).toBe('takeProfit');
    expect(exits(run([token('AAA', { priceSOL: 0.7499e-6 })], held(), classic))[0].reason).toBe('stopLoss');
    expect(exits(run([token('AAA', { priceSOL: 1e-6 })], held(), { ...classic, maxHoldMinutes: 1 }))[0].reason).toBe('maxHoldTime');
    expect(exits(run([token('AAA', { priceSOL: 1.1e-6 })], held(), classic)).length).toBe(0);
  });

  it('respects max positions, balance and exposure', () => {
    const tokens = ['A1', 'A2', 'A3'].map((s) => token(s));
    expect(entries(run(tokens, undefined, { maxOpenPositions: 2 })).length).toBe(2);
    expect(entries(run(tokens, undefined, {}, 0.3)).length).toBe(1);
    expect(entries(run(tokens, undefined, { maxExposurePercent: 5 })).length).toBe(2);
  });

  it('daily loss limit blocks entries but not exits', () => {
    const l = held();
    l.recordSell({ positionId: l.positions[0].id, quantity: 1_000_000, grossSOL: 0, feeSOL: 0, marketPriceSOL: 0, reason: 'stopLoss', at: NOW - 1000 });
    const e = run([token('BBB')], l, { maxDailyLossSOL: 0.5 });
    expect(e.dailyLossLimitReached).toBe(true);
    expect(entries(e).length).toBe(0);
  });

  it('strongest momentum first', () => {
    const e = run([token('LOW', { priceChange5m: 10 }), token('HIGH', { priceChange5m: 90 })], undefined, { maxOpenPositions: 1 });
    expect(entries(e)[0].token.symbol).toBe('HIGH');
  });
});

/** Weak signals: never a gem. */
const dull = { txns5m: { buys: 20, sells: 16 }, volume5mUSD: 2_000, priceChange5m: 9 };
/** Strong buying on a small, liquid token. */
const hot = { txns5m: { buys: 260, sells: 80 }, volume5mUSD: 45_000, priceChange5m: 45, marketCapUSD: 120_000 };

describe('fast sale', () => {
  it('sells on the first profit after all costs, not before', () => {
    // 1 SOL position, 1 % slippage and 0.0015 SOL fee on the way out, 4 % net wanted.
    expect(exits(run([token('AAA', { ...dull, priceSOL: 1.045e-6 })], held())).length).toBe(0);
    const [x] = exits(run([token('AAA', { ...dull, priceSOL: 1.053e-6 })], held()));
    expect(x).toMatchObject({ reason: 'quickProfit', fraction: 1 });
  });

  it('a fast sale always books a real profit', () => {
    const e = new PaperTradingEngine(newPortfolio(10, NOW), defaultExecution);
    e.buy(tokenRef(token('AAA')), 0.25, 1e-6, 'strategyEntry', 's', NOW);
    for (let price = 1e-6; ; price *= 1.001) {
      const [x] = exits(run([token('AAA', { ...dull, priceSOL: price })], e.state.ledger));
      if (!x) continue;
      const t = e.sellFraction(x.positionId, x.fraction, x.priceSOL, x.reason, NOW);
      expect(t.realizedPNLSOL! / 0.2515).toBeGreaterThanOrEqual(0.04 - 1e-9);
      expect(e.state.cashSOL).toBeGreaterThan(10);
      break;
    }
  });

  it('cuts losses early and never drags on', () => {
    expect(exits(run([token('AAA', { ...dull, priceSOL: 0.879e-6 })], held()))[0].reason).toBe('stopLoss');
    expect(exits(run([token('AAA', { ...dull, priceSOL: 1e-6 })], held(1e-6, NOW - 16 * 60_000)))[0].reason).toBe('maxHoldTime');
  });

  it('leaves positions opened by hand to the classic rules', () => {
    const l = held();
    l.positions[0].openedBy = 'manual';
    expect(exits(run([token('AAA', { ...dull, priceSOL: 1.2e-6 })], l)).length).toBe(0);
    expect(exits(run([token('AAA', { ...dull, priceSOL: 1.61e-6 })], l))[0].reason).toBe('takeProfit');
  });
});

describe('gems', () => {
  const at = (priceSOL: number, l: PositionLedger, c = {}) => run([token('AAA', { ...hot, priceSOL })], l, c);
  const gem = (peak = 1.06e-6) => {
    const l = held();
    l.markGem(l.positions[0].id, 90, peak, NOW);
    return l;
  };

  it('scores strong buying high, weak activity low, and vetoes unsafe tokens', () => {
    expect(assessGem(token('AAA', hot), NOW).score).toBeGreaterThanOrEqual(75);
    expect(assessGem(token('AAA', dull), NOW).score).toBeLessThan(50);
    for (const bad of [{ mintAuthorityRevoked: false }, { freezeAuthorityRevoked: false }, { lpBurned: false }, { topHoldersPercent: 60 }, { liquidityUSD: 900 }, { marketCapUSD: 5e7 }])
      expect(assessGem(token('AAA', { ...hot, ...bad }), NOW)).toMatchObject({ score: 0, veto: expect.any(String) });
  });

  it('keeps a gem instead of selling it fast, within the limit', () => {
    const e = at(1.06e-6, held());
    expect(exits(e).length).toBe(0);
    expect(gemKeeps(e)[0].score).toBeGreaterThanOrEqual(75);
    expect(exits(at(1.06e-6, held(), { gemMaxPositions: 0 }))[0].reason).toBe('quickProfit');
    expect(exits(at(1.06e-6, held(), { gemEnabled: false }))[0].reason).toBe('quickProfit');
  });

  it('gets the stake back at ×2, then lets the rest run', () => {
    const e = new PaperTradingEngine(newPortfolio(10, NOW), defaultExecution);
    e.buy(tokenRef(token('AAA')), 0.25, 1e-6, 'strategyEntry', 's', NOW);
    const p = e.state.ledger.positions[0];
    e.state.ledger.markGem(p.id, 90, 1.1e-6, NOW);
    const [x] = exits(at(2.1e-6, e.state.ledger));
    expect(x.reason).toBe('gemRecover');
    expect(x.fraction).toBeLessThan(0.55);
    e.sellFraction(p.id, x.fraction, x.priceSOL, x.reason, NOW);
    expect(e.state.cashSOL).toBeCloseTo(10, 9); // the whole stake is back
    expect(p.gem!.recovered).toBe(true);
    expect(p.status).toBe('open');
    expect(exits(at(2.1e-6, e.state.ledger)).length).toBe(0);
    expect(exits(at(50e-6, e.state.ledger)).length).toBe(0);
    expect(exits(at(102e-6, e.state.ledger))[0]).toMatchObject({ reason: 'gemTarget', fraction: 1 });
  });

  it('trailing stop follows the peak once in profit; before that the stop loss rules', () => {
    const l = gem();
    expect(exits(at(0.8e-6, l)).length).toBe(0);
    expect(exits(at(0.74e-6, l))[0].reason).toBe('stopLoss');
    l.trackPeaks({ [token('AAA').address]: 10e-6 });
    l.trackPeaks({ [token('AAA').address]: 7e-6 });
    expect(l.positions[0].gem!.peakPriceSOL).toBe(10e-6);
    l.positions[0].gem!.recovered = true;
    expect(exits(at(7e-6, l)).length).toBe(0);
    expect(exits(at(6.4e-6, l))[0].reason).toBe('trailingStop');
  });

  it('gem state survives saving', () => {
    const l = PositionLedger.fromJSON(JSON.parse(JSON.stringify(gem(3e-6).toJSON())));
    expect(l.positions[0].gem).toEqual({ since: NOW, score: 90, peakPriceSOL: 3e-6, recovered: false });
  });
});
