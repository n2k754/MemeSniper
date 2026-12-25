import type { Verdict } from './guardian';
import type { PositionLedger } from './ledger';
import { assessGem } from './gem';
import type { ExecutionSettings, StrategyConfig } from './settings';
import { entrySize } from './settings';
import type { Position, Token, TokenRef, TradeReason } from './types';
import { breakEvenPrice, buyRatio, entryPrice, marketValue, startOfDay, tokenAge, tokenRef, txnTotal, unrealizedPNLPercent } from './types';

export type StrategyAction =
  | { kind: 'enter'; token: TokenRef; amountSOL: number; priceSOL: number; signalId: string }
  /** `fraction` of the open quantity, 1 = everything. */
  | { kind: 'exit'; positionId: string; priceSOL: number; reason: TradeReason; fraction: number; note?: string }
  /** Profitable, but kept as a potential big runner. */
  | { kind: 'keepGem'; positionId: string; priceSOL: number; score: number; reasons: string[] };

export interface StrategyEvaluation {
  actions: StrategyAction[];
  dailyLossLimitReached: boolean;
  eligibleCount: number;
  /** Why candidates were skipped, keyed by symbol. */
  skipped: Record<string, string>;
  /** Same, by address, for the token database. */
  rejected: { address: string; reason: string }[];
  /** Why no position can be opened at the moment. */
  paused?: string;
  /** Positions whose check failed. The others were checked normally. */
  errors: { positionId: string; message: string }[];
  /** Decisions put off until the price is confirmed, by address. */
  unconfirmed: string[];
}

/** Security layer: optional so the rules can be tested alone, always given by the app. */
export interface StrategyGate {
  verdict: (t: Token) => Verdict;
  /** A reason to leave this position at once. Also asked before buying: what would be sold at once is not bought. */
  alarm: (p: Pick<Position, 'openedAt'>, t: Token) => string | undefined;
  /** A reason to open nothing for now. */
  pause?: string;
  /** Can this price be acted on, or could it be several seconds old? Absent: always. */
  priceReady?: (address: string, why: 'entry' | 'gain' | 'loss') => boolean;
}

export const entrySignalId = (t: { address: string }) => `entry:${t.address}`;

export const entries = (e: StrategyEvaluation) => e.actions.filter((a) => a.kind === 'enter') as Extract<StrategyAction, { kind: 'enter' }>[];
export const exits = (e: StrategyEvaluation) => e.actions.filter((a) => a.kind === 'exit') as Extract<StrategyAction, { kind: 'exit' }>[];

export const gemKeeps = (e: StrategyEvaluation) => e.actions.filter((a) => a.kind === 'keepGem') as Extract<StrategyAction, { kind: 'keepGem' }>[];

/** SOL a full sale would bring in after slippage and fees. */
export const netProceeds = (p: Position, price: number, x: ExecutionSettings) =>
  Math.max(0, p.quantity * price * (1 - Math.min(Math.max(x.slippagePercent, 0), 50) / 100) - Math.max(0, x.feeSOL));

/** Profit of a full sale after every cost, percent of what is still invested. */
export const netProfitPercent = (p: Position, price: number, x: ExecutionSettings) =>
  p.costBasisSOL > 0 ? (netProceeds(p, price, x) / p.costBasisSOL - 1) * 100 : 0;

type Exit = { reason: TradeReason; fraction: number; note?: string };

/** The fast rules cover the bot's own trades. Positions opened by hand keep the classic rules. */
export const isQuick = (c: StrategyConfig, p: Position) => c.quickSell && p.openedBy === 'strategyEntry';

/** The next partial take profit, as a share of what is still held. */
function stepExit(c: StrategyConfig, p: Position, pnl: number): Exit | undefined {
  const step = ([[c.tp1Percent, c.tp1SellPercent], [c.tp2Percent, c.tp2SellPercent]] as const)[p.tpSteps ?? 0];
  if (!step || !(step[0] > 0 && step[1] > 0) || pnl < step[0]) return undefined;
  return { reason: 'takeProfitStep', fraction: Math.min(1, ((step[1] / 100) * p.boughtQuantity) / p.quantity) };
}

/** Classic take profit levels, stop loss, trailing stop and max hold. */
function classicExit(c: StrategyConfig, p: Position, price: number, now: number): Exit | undefined {
  const pnl = unrealizedPNLPercent(p, price);
  if (c.takeProfitPercent > 0 && pnl >= c.takeProfitPercent) return { reason: 'takeProfit', fraction: 1 };
  if (c.stopLossPercent > 0 && pnl <= -c.stopLossPercent) return { reason: 'stopLoss', fraction: 1 };
  if (c.trailingStopPercent > 0) {
    const peak = Math.max(p.peakPriceSOL ?? 0, price);
    if (peak >= breakEvenPrice(p) * (1 + c.trailingStartPercent / 100) && price <= peak * (1 - c.trailingStopPercent / 100)) return { reason: 'trailingStop', fraction: 1 };
  }
  const step = stepExit(c, p, pnl);
  if (step) return step;
  if (c.maxHoldMinutes > 0 && now - p.openedAt >= c.maxHoldMinutes * 60_000) return { reason: 'maxHoldTime', fraction: 1 };
  return undefined;
}

/** Sells on the first real profit, cuts losses early, never lets a trade drag on. */
function quickExit(c: StrategyConfig, x: ExecutionSettings, p: Position, price: number, now: number): Exit | undefined {
  if (netProfitPercent(p, price, x) >= Math.max(0, c.quickProfitPercent)) return { reason: 'quickProfit', fraction: 1 };
  if (c.quickStopLossPercent > 0 && unrealizedPNLPercent(p, price) <= -c.quickStopLossPercent) return { reason: 'stopLoss', fraction: 1 };
  if (c.quickMaxHoldMinutes > 0 && now - p.openedAt >= c.quickMaxHoldMinutes * 60_000) return { reason: 'maxHoldTime', fraction: 1 };
  return undefined;
}

/** Rides the run: stake back at ×2, then a trailing stop until the target. */
function gemExit(c: StrategyConfig, x: ExecutionSettings, p: Position, price: number): Exit | undefined {
  const gem = p.gem!;
  const entry = entryPrice(p);
  const breakEven = breakEvenPrice(p);
  if (c.gemTargetMultiple > 1 && price >= entry * c.gemTargetMultiple) return { reason: 'gemTarget', fraction: 1 };
  if (c.gemTrailingPercent > 0) {
    const level = Math.max(gem.peakPriceSOL, price) * (1 - c.gemTrailingPercent / 100);
    // Below break-even the stop loss is in charge.
    if (level >= breakEven && price <= level) return { reason: 'trailingStop', fraction: 1 };
  }
  if (c.gemStopLossPercent > 0 && price <= breakEven * (1 - c.gemStopLossPercent / 100)) return { reason: 'stopLoss', fraction: 1 };
  if (!gem.recovered && c.gemRecoverMultiple > 1 && price >= entry * c.gemRecoverMultiple) {
    const slip = 1 - Math.min(Math.max(x.slippagePercent, 0), 50) / 100;
    const fraction = (p.costBasisSOL + Math.max(0, x.feeSOL)) / (p.quantity * price * slip);
    if (fraction < 0.95) return { reason: 'gemRecover', fraction };
  }
  return undefined;
}

export const exitFor = (c: StrategyConfig, x: ExecutionSettings, p: Position, price: number, now: number): Exit | undefined =>
  p.gem ? gemExit(c, x, p, price) : isQuick(c, p) ? quickExit(c, x, p, price, now) : classicExit(c, p, price, now);

/** undefined when the token passes every entry filter. */
export function entryRejection(c: StrategyConfig, t: Token, held: Set<string>, ledger: PositionLedger, now: number): string | undefined {
  if (ledger.hasProcessed(entrySignalId(t))) return 'déjà tradé';
  if (held.has(t.address)) return 'déjà détenu';
  if (!Number.isFinite(t.priceSOL) || t.priceSOL <= 0) return 'pas de prix';
  if (t.liquidityUSD < c.minLiquidityUSD) return 'liquidité trop faible';
  if (c.maxTokenAgeMinutes > 0 && tokenAge(t, now) > c.maxTokenAgeMinutes * 60_000) return 'trop ancien';
  if (c.minTokenAgeMinutes > 0 && tokenAge(t, now) < c.minTokenAgeMinutes * 60_000) return 'trop récent';
  if (t.volume24hUSD < c.minVolumeUSD) return 'volume trop faible';
  if (t.priceChange5m < c.minPriceChange5mPercent) return 'momentum trop faible';
  if (t.priceChange5m > c.maxPriceChange5mPercent) return 'déjà pumpé';
  if (txnTotal(t.txns5m) < c.minTxns5m) return 'trop peu de transactions';
  if (buyRatio(t.txns5m) < c.minBuyRatio) return 'pression vendeuse';
  return undefined;
}

/**
 * Pure decision logic. Exits first (fast sale, gem or classic rules), then entries, which are
 * blocked by the daily loss limit and capped by open positions, balance and exposure.
 */
export function evaluateStrategy(a: {
  config: StrategyConfig;
  execution: ExecutionSettings;
  tokens: Token[];
  ledger: PositionLedger;
  availableSOL: number;
  equitySOL: number;
  allowEntries: boolean;
  now: number;
  gate?: StrategyGate;
}): StrategyEvaluation {
  const { config: c, ledger, now } = a;
  const result: StrategyEvaluation = { actions: [], dailyLossLimitReached: false, eligibleCount: 0, skipped: {}, rejected: [], errors: [], unconfirmed: [], paused: a.gate?.pause };
  const prices: Record<string, number> = {};
  const byAddress = new Map<string, Token>();
  for (const t of a.tokens) {
    if (byAddress.has(t.address)) continue;
    byAddress.set(t.address, t);
    prices[t.address] = t.priceSOL;
  }

  const exiting = new Set<string>();
  let gemCount = ledger.openPositions.filter((p) => p.gem).length;
  const check = (p: Position) => {
    const price = prices[p.token.address];
    if (!(price > 0)) return;
    const alarm = a.gate?.alarm(p, byAddress.get(p.token.address)!);
    const exit = alarm ? { reason: 'emergency' as const, fraction: 1, note: alarm } : exitFor(c, a.execution, p, price, now);
    if (!exit) return;
    // An alarm comes from the pool or the chain itself. The rest depends on the price.
    if (!alarm && a.gate?.priceReady && !a.gate.priceReady(p.token.address, exit.reason !== 'maxHoldTime' && unrealizedPNLPercent(p, price) > 0 ? 'gain' : 'loss')) {
      result.unconfirmed.push(p.token.address);
      return;
    }
    if (exit.reason === 'quickProfit' && c.gemEnabled && gemCount < c.gemMaxPositions) {
      const gem = assessGem(byAddress.get(p.token.address)!, now);
      if (gem.score >= c.gemMinScore) {
        result.actions.push({ kind: 'keepGem', positionId: p.id, priceSOL: price, score: gem.score, reasons: gem.reasons });
        gemCount++;
        return;
      }
    }
    result.actions.push({ kind: 'exit', positionId: p.id, priceSOL: price, ...exit });
    if (exit.fraction >= 1) exiting.add(p.id);
  };
  // One position that cannot be checked must not leave the others unwatched.
  for (const p of ledger.openPositions) {
    try {
      check(p);
    } catch (e) {
      result.errors.push({ positionId: p.id, message: (e as Error).message });
    }
  }

  const dailyRealized = ledger.realizedPNLSince(startOfDay(now));
  if (c.maxDailyLossSOL > 0 && dailyRealized <= -c.maxDailyLossSOL) result.dailyLossLimitReached = true;
  if (!c.isEnabled || !a.allowEntries || result.dailyLossLimitReached) return result;

  const size = entrySize(c);
  if (!(size > 0)) return result;

  const remaining = ledger.openPositions.filter((p) => !exiting.has(p.id));
  let openCount = remaining.length;
  let cash = a.availableSOL;
  let exposure = remaining.reduce((s, p) => s + marketValue(p, prices[p.token.address] ?? entryPrice(p)), 0);
  const held = new Set(ledger.openPositions.map((p) => p.token.address));
  const fee = Math.max(0, a.execution.feeSOL);

  const verdicts = new Map(a.gate ? a.tokens.map((t) => [t.address, a.gate!.verdict(t)]) : []);
  const rank = (t: Token) => verdicts.get(t.address)?.opportunity.score ?? 0;
  const candidates = [...a.tokens].sort((x, y) => rank(y) - rank(x) || y.priceChange5m - x.priceChange5m);
  for (const t of candidates) {
    const why = entryRejection(c, t, held, ledger, now) ?? verdicts.get(t.address)?.reject ?? a.gate?.alarm({ openedAt: now }, t);
    if (why) {
      result.skipped[t.symbol] = why;
      result.rejected.push({ address: t.address, reason: why });
      continue;
    }
    result.eligibleCount++;
    if (a.gate?.pause) {
      result.skipped[t.symbol] = 'achats en pause';
      continue;
    }
    if (openCount >= c.maxOpenPositions) {
      result.skipped[t.symbol] = 'max positions ouvertes';
      continue;
    }
    if (size + fee > cash + 1e-12) {
      result.skipped[t.symbol] = 'solde insuffisant';
      continue;
    }
    if (a.equitySOL <= 0 || ((exposure + size) / a.equitySOL) * 100 > c.maxExposurePercent + 1e-9) {
      result.skipped[t.symbol] = 'exposition max';
      continue;
    }
    if (a.gate?.priceReady && !a.gate.priceReady(t.address, 'entry')) {
      result.skipped[t.symbol] = 'prix à confirmer dans le pool';
      result.unconfirmed.push(t.address);
      continue;
    }
    result.actions.push({ kind: 'enter', token: tokenRef(t), amountSOL: size, priceSOL: t.priceSOL, signalId: entrySignalId(t) });
    openCount++;
    cash -= size + fee;
    exposure += size;
  }
  return result;
}
