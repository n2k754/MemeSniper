import { describe, expect, it } from 'vitest';
import { evaluateStrategy, entries, exits, entrySignalId } from '../src/core/strategy';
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

  it('take profit, stop loss, max hold', () => {
    expect(exits(run([token('AAA', { priceSOL: 1.6001e-6 })], held()))[0].reason).toBe('takeProfit');
    expect(exits(run([token('AAA', { priceSOL: 0.7499e-6 })], held()))[0].reason).toBe('stopLoss');
    expect(exits(run([token('AAA', { priceSOL: 1e-6 })], held(), { maxHoldMinutes: 1 }))[0].reason).toBe('maxHoldTime');
    expect(exits(run([token('AAA', { priceSOL: 1.1e-6 })], held())).length).toBe(0);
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
