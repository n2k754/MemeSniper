import { describe, expect, it } from 'vitest';
import { judge, losingStreak, marketAlarm, positionAlarm } from '../src/core/guardian';
import { PositionLedger } from '../src/core/ledger';
import { assessOpportunity } from '../src/core/opportunity';
import { assessRisk, bandTitle, riskBand } from '../src/core/security';
import { defaultExecution, defaultGuard, defaultSecurity, defaultStrategy, type StrategyConfig } from '../src/core/settings';
import { entries, evaluateStrategy, exits, type StrategyGate } from '../src/core/strategy';
import { collapsingShare, quietTrend, TrendTracker, type Trend } from '../src/core/trend';
import type { SecurityFacts, Token } from '../src/core/types';
import { tokenRef } from '../src/core/types';
import { NOW, token } from './fixtures';

const clean: SecurityFacts = {
  checkedAt: NOW, deepAt: NOW, sources: ['jupiter', 'rugcheck'], mintAuthorityRevoked: true, freezeAuthorityRevoked: true, lpLockedPercent: 100,
  topHoldersPercent: 15, topHolderPercent: 3, holderCount: 900, devPercent: 0, devMints: 1, devRugged: false, traps: [], transferFeePercent: 0,
};
const good = (o: Partial<Token> = {}, f: Partial<SecurityFacts> = {}) => token('AAA', { source: 'dexscreener', security: { ...clean, ...f }, ...o });
const trend = (o: Partial<Trend> = {}): Trend => ({ ...quietTrend, observedMs: 300_000, ...o });

describe('risk score', () => {
  it('uses the five bands of the specification', () => {
    expect([0, 20, 21, 40, 41, 60, 61, 80, 81, 100].map(riskBand)).toEqual(['low', 'low', 'moderate', 'moderate', 'high', 'high', 'veryHigh', 'veryHigh', 'critical', 'critical']);
  });

  it('low for a token with nothing detected, and never called safe', () => {
    const r = assessRisk(good(), NOW);
    expect(r).toMatchObject({ band: 'low', critical: [], missing: [] });
    expect(Object.values(bandTitle).join(' ')).not.toMatch(/s[ûu]r\b|safe|sans risque/i);
  });

  it('unknown checks add risk: a token nobody analysed is never low', () => {
    const r = assessRisk(token('AAA', { source: 'dexscreener' }), NOW);
    expect(r.missing).toEqual(['Mint authority', 'Freeze authority', 'Règles cachées du token', 'Liquidité verrouillée', 'Gros porteurs (top 10)']);
    expect(r.score).toBeGreaterThan(60);
    for (const k of ['mintAuthorityRevoked', 'freezeAuthorityRevoked', 'lpLockedPercent', 'topHoldersPercent', 'traps'] as const)
      expect(assessRisk(good({}, { [k]: undefined }), NOW).score, k).toBeGreaterThan(20);
  });

  it.each<[string, Partial<SecurityFacts>, Partial<Token>?]>([
    ['mint authority', { mintAuthorityRevoked: false }],
    ['freeze authority', { freezeAuthorityRevoked: false }],
    ['liquidity can be pulled', { lpLockedPercent: 0 }],
    ['one wallet holds a third', { topHolderPercent: 34 }],
    ['top 10 hold most of it', { topHoldersPercent: 80 }],
    ['developer holds a quarter', { devPercent: 25 }],
    ['developer already rugged', { devRugged: true }],
    ['linked wallets', { insiderPercent: 40, insiderWallets: 12 }],
    ['hidden rule in the token', { traps: ['le créateur peut reprendre vos tokens'] }],
    ['heavy transfer tax', { transferFeePercent: 25 }],
    ['no route to sell', { sellable: false }],
    ['reported as rugged', { rugged: true }],
    ['nobody can sell', {}, { txns5m: { buys: 80, sells: 0 } }],
  ])('critical and rejected: %s', (_n, facts, o = {}) => {
    const t = good(o, facts);
    const r = assessRisk(t, NOW);
    expect(r.critical.length).toBe(1);
    expect(r.band).toBe('critical');
    const opp = assessOpportunity(t, r, trend());
    expect(opp.score).toBe(0);
    // Even with thresholds wide open.
    expect(judge({ ...defaultSecurity, maxRiskScore: 100, minOpportunityScore: 0 }, r, opp).reject).toBe(r.critical[0]);
  });

  it('live events count: liquidity removed, developer selling, holders leaving', () => {
    const base = assessRisk(good(), NOW, trend()).score;
    expect(assessRisk(good(), NOW, trend({ liquidityRemovedPercent: 60 })).critical.length).toBe(1);
    expect(assessRisk(good(), NOW, trend({ withdrawnPercent: 20 })).score).toBeGreaterThan(base + 10);
    expect(assessRisk(good(), NOW, trend({ devSoldPercent: 60 })).score).toBeGreaterThan(base + 10);
    expect(assessRisk(good(), NOW, trend({ holderDropPercent: 30 })).score).toBeGreaterThan(base + 8);
  });
});

describe('opportunity and candidate list', () => {
  it('applies the user thresholds', () => {
    const t = good();
    const r = assessRisk(t, NOW);
    const o = assessOpportunity(t, r, trend());
    expect(o.score).toBeGreaterThan(55);
    expect(judge(defaultSecurity, r, o).reject).toBeUndefined();
    expect(judge({ ...defaultSecurity, minOpportunityScore: 100 }, r, o).reject).toMatch(/opportunité/);
    expect(judge({ ...defaultSecurity, maxRiskScore: 0 }, { ...r, score: 5 }, o).reject).toMatch(/risque 5/);
  });

  it('waits while an essential check is missing', () => {
    const t = good({}, { lpLockedPercent: undefined });
    const r = assessRisk(t, NOW);
    expect(judge({ ...defaultSecurity, maxRiskScore: 100 }, r, assessOpportunity(t, r))).toMatchObject({ waiting: true, reject: expect.stringContaining('analyse en cours') });
  });

  it('stability must be observed, risk lowers the score', () => {
    const t = good();
    const r = assessRisk(t, NOW);
    expect(assessOpportunity(t, r, trend()).score).toBeGreaterThan(assessOpportunity(t, r, quietTrend).score);
    expect(assessOpportunity(t, { ...r, score: 60 }, trend()).score).toBeLessThan(assessOpportunity(t, r, trend()).score);
  });
});

describe('suspicious liquidity events', () => {
  const feed = (steps: [liq: number, price: number][]) => {
    const k = new TrendTracker();
    steps.forEach(([liquidityUSD, priceSOL], i) => k.observe([good({ liquidityUSD, priceSOL })], () => undefined, NOW + i * 3_000));
    return k.get(good().address, NOW + (steps.length - 1) * 3_000);
  };

  it('sees liquidity being pulled', () => {
    expect(feed([[40_000, 1e-6], [40_000, 1e-6], [12_000, 1e-6], [11_000, 1e-6]]).liquidityRemovedPercent).toBeGreaterThan(65);
  });

  it('does not confuse it with a plain fall of the price', () => {
    // Price ÷4 in a constant-product pool: liquidity ÷2, nothing was removed.
    expect(feed([[40_000, 4e-6], [30_000, 2.25e-6], [20_000, 1e-6], [20_000, 1e-6]]).liquidityRemovedPercent).toBeLessThan(1);
  });

  it('one odd answer from the feed is not an alarm', () => {
    expect(feed([[40_000, 1e-6], [40_000, 1e-6], [40_000, 1e-6], [300, 1e-6]]).liquidityRemovedPercent).toBe(0);
  });

  it('on-chain withdrawals and developer sales count at once, then expire', () => {
    const k = new TrendTracker();
    const a = good().address;
    k.observe([good()], () => ({ ...clean, devPercent: 4 }), NOW);
    k.addEvent(a, { kind: 'withdraw', at: NOW, wallet: 'W', poolPercent: 99 });
    k.addEvent(a, { kind: 'devSell', at: NOW, supplyPercent: 3 });
    k.addEvent(a, { kind: 'sell', at: NOW, wallet: 'W', sol: 30, poolPercent: 22 });
    expect(k.get(a, NOW + 1_000)).toMatchObject({ withdrawnPercent: 99, devSoldPercent: 75, largestSellPercent: 22 });
    expect(k.get(a, NOW + 30 * 60_000)).toMatchObject({ withdrawnPercent: 0, devSoldPercent: 0, largestSellPercent: 0 });
  });
});

const ledgerWith = (price = 1e-6, openedAt = NOW - 6 * 60_000) => {
  const l = new PositionLedger('paper');
  l.recordBuy({ token: tokenRef(good()), quantity: 1_000_000, grossSOL: 1_000_000 * price, feeSOL: 0, marketPriceSOL: price, reason: 'strategyEntry', at: openedAt });
  return l;
};

const run = (t: Token[], l: PositionLedger, gate?: Partial<StrategyGate>, c: Partial<StrategyConfig> = {}) =>
  evaluateStrategy({
    config: { ...defaultStrategy, ...c }, execution: defaultExecution, tokens: t, ledger: l, availableSOL: 10, equitySOL: 10, allowEntries: true, now: NOW,
    gate: gate && {
      verdict: (x) => { const r = assessRisk(x, NOW); return judge(defaultSecurity, r, assessOpportunity(x, r, trend())); }, alarm: () => undefined, ...gate,
    },
  });

describe('position monitoring', () => {
  const alarm = (t: Token, x: Partial<Trend>, g = defaultGuard) => positionAlarm(g, ledgerWith().positions[0], t, assessRisk(t, NOW), trend(x), NOW);

  it('stays calm when nothing happens, and can be switched off', () => {
    expect(alarm(good(), {})).toBeUndefined();
    expect(alarm(good(), { liquidityRemovedPercent: 90 }, { ...defaultGuard, emergencyExit: false })).toBeUndefined();
  });

  it.each<[string, Partial<Token>, Partial<Trend>, RegExp]>([
    ['liquidity', {}, { liquidityRemovedPercent: 30 }, /liquidité/],
    ['developer', {}, { devSoldPercent: 70 }, /développeur/],
    ['whale', {}, { largestSellPercent: 25 }, /géante/],
    ['sell pressure', { txns5m: { buys: 5, sells: 60 } }, {}, /ventes/],
    ['volume', {}, { volumeDropPercent: 97 }, /volume/],
  ])('leaves on: %s', (_n, o, x, why) => expect(alarm(good(o), x)).toMatch(why));

  it('an alarm sells everything, even a gem in profit', () => {
    const l = ledgerWith();
    l.markGem(l.positions[0].id, 90, 1e-6, NOW);
    const [x] = exits(run([good({ priceSOL: 1.5e-6 })], l, { alarm: () => '60 % de la liquidité retirée' }));
    expect(x).toMatchObject({ reason: 'emergency', fraction: 1, note: '60 % de la liquidité retirée' });
  });
});

describe('entries through the security layer', () => {
  it('never buys what it would sell at once', () => {
    const calm = good({ address: 'calm', symbol: 'CALM' });
    const e = run([calm], new PositionLedger('paper'), { alarm: (p) => positionAlarm(defaultGuard, p, calm, undefined, trend({ devSoldPercent: 58 }), NOW) });
    expect(entries(e)).toEqual([]);
    expect(e.rejected).toEqual([{ address: 'calm', reason: 'le développeur a vendu 58 % de ses tokens' }]);
    expect(entries(run([calm], new PositionLedger('paper'), {})).length).toBe(1);
  });

  it('buys the best score first and refuses the dangerous one, whatever its momentum', () => {
    const calm = good({ address: 'calm', symbol: 'CALM', priceChange5m: 20 });
    const trap = good({ address: 'trap', symbol: 'TRAP', priceChange5m: 200 }, { lpLockedPercent: 0 });
    const weak = good({ address: 'weak', symbol: 'WEAK', priceChange5m: 100, txns5m: { buys: 11, sells: 9 }, volume5mUSD: 500 }, { holderCount: 220, topHoldersPercent: 30 });
    const e = run([trap, weak, calm], new PositionLedger('paper'), {}, { maxOpenPositions: 1 });
    expect(entries(e).map((x) => x.token.symbol)).toEqual(['CALM']);
    expect(e.rejected.find((r) => r.address === 'trap')?.reason).toMatch(/liquidité peut être retirée/);
  });

  it('a pause blocks purchases but never sales', () => {
    const e = run([good({ priceSOL: 0.5e-6 }), good({ address: 'bbb', symbol: 'BBB' })], ledgerWith(), { pause: 'marché anormal' });
    expect(entries(e).length).toBe(0);
    expect(exits(e)[0].reason).toBe('stopLoss');
  });

  it('abnormal market, frozen prices and losing streaks pause the bot', () => {
    const l = new PositionLedger('paper');
    const base = { collapsing: 0, ledger: l, feedAgeMs: 0, since: 0, now: NOW };
    expect(marketAlarm(defaultGuard, base)).toBeUndefined();
    expect(marketAlarm(defaultGuard, { ...base, collapsing: 50 })).toMatch(/anormal/);
    expect(marketAlarm(defaultGuard, { ...base, feedAgeMs: 25_000 })).toMatch(/figés/);
    for (let i = 0; i < 4; i++) {
      const t = { address: `T${i}`, symbol: `T${i}`, name: '' };
      const b = l.recordBuy({ token: t, quantity: 1, grossSOL: 1, feeSOL: 0, marketPriceSOL: 1, reason: 'strategyEntry', at: NOW - 9_000 + i });
      l.recordSell({ positionId: b.positionId, quantity: 1, grossSOL: 0.9, feeSOL: 0, marketPriceSOL: 0.9, reason: 'stopLoss', at: NOW - 5_000 + i });
    }
    expect(losingStreak(l).count).toBe(4);
    expect(marketAlarm(defaultGuard, base)).toMatch(/4 pertes de suite/);
    expect(marketAlarm(defaultGuard, { ...base, now: NOW + 16 * 60_000 })).toBeUndefined();
  });

  it('measures the share of collapsing tokens only when enough are active', () => {
    const many = Array.from({ length: 10 }, (_, i) => good({ address: `a${i}`, priceChange5m: i < 5 ? -70 : 5 }));
    expect(collapsingShare(many, () => quietTrend)).toBe(50);
    expect(collapsingShare(many.slice(0, 4), () => quietTrend)).toBe(0);
  });
});

describe('take-profit levels and trailing stop', () => {
  const c = { quickSell: false, tp1Percent: 25, tp1SellPercent: 40, tp2Percent: 40, tp2SellPercent: 30, takeProfitPercent: 60, trailingStopPercent: 15, trailingStartPercent: 20 };
  const at = (priceSOL: number, l: PositionLedger) => exits(run([good({ priceSOL })], l, undefined, c))[0];

  it('sells 40 %, then 30 %, then the rest', () => {
    const l = ledgerWith();
    const p = l.positions[0];
    const sell = (price: number) => {
      const x = at(price, l);
      l.recordSell({ positionId: p.id, quantity: p.quantity * x.fraction, grossSOL: p.quantity * x.fraction * price, feeSOL: 0, marketPriceSOL: price, reason: x.reason, at: NOW });
      return x.reason;
    };
    expect(at(1.2e-6, l)).toBeUndefined();
    expect(sell(1.26e-6)).toBe('takeProfitStep');
    expect(p.quantity).toBeCloseTo(600_000, 3);
    expect(at(1.3e-6, l)).toBeUndefined();
    expect(sell(1.41e-6)).toBe('takeProfitStep');
    expect(p.quantity).toBeCloseTo(300_000, 3);
    expect(sell(1.61e-6)).toBe('takeProfit');
    expect(p.status).toBe('closed');
  });

  it('the trailing stop starts only once in profit', () => {
    const l = ledgerWith();
    const a = good().address;
    l.trackPeaks({ [a]: 1.1e-6 });
    expect(at(0.9e-6, l)).toBeUndefined();
    l.positions[0].tpSteps = 2;
    l.trackPeaks({ [a]: 1.5e-6 });
    expect(at(1.3e-6, l)).toBeUndefined();
    expect(at(1.27e-6, l)).toMatchObject({ reason: 'trailingStop', fraction: 1 });
  });
});
