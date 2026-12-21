import type { PositionLedger } from './ledger';
import type { ExecutionSettings, StrategyConfig } from './settings';
import { entrySize } from './settings';
import type { Position, Token, TokenRef, TradeReason } from './types';
import { buyRatio, entryPrice, marketValue, startOfDay, tokenAge, tokenRef, txnTotal, unrealizedPNLPercent } from './types';

export type StrategyAction =
  | { kind: 'enter'; token: TokenRef; amountSOL: number; priceSOL: number; signalId: string }
  | { kind: 'exit'; positionId: string; priceSOL: number; reason: TradeReason };

export interface StrategyEvaluation {
  actions: StrategyAction[];
  dailyLossLimitReached: boolean;
  eligibleCount: number;
  /** Why candidates were skipped, keyed by symbol. */
  skipped: Record<string, string>;
}

export const entrySignalId = (t: { address: string }) => `entry:${t.address}`;

export const entries = (e: StrategyEvaluation) => e.actions.filter((a) => a.kind === 'enter') as Extract<StrategyAction, { kind: 'enter' }>[];
export const exits = (e: StrategyEvaluation) => e.actions.filter((a) => a.kind === 'exit') as Extract<StrategyAction, { kind: 'exit' }>[];

export function exitReason(c: StrategyConfig, p: Position, price: number, now: number): TradeReason | undefined {
  const pnl = unrealizedPNLPercent(p, price);
  if (c.takeProfitPercent > 0 && pnl >= c.takeProfitPercent) return 'takeProfit';
  if (c.stopLossPercent > 0 && pnl <= -c.stopLossPercent) return 'stopLoss';
  if (c.maxHoldMinutes > 0 && now - p.openedAt >= c.maxHoldMinutes * 60_000) return 'maxHoldTime';
  return undefined;
}

/** undefined when the token passes every entry filter. */
export function entryRejection(c: StrategyConfig, t: Token, held: Set<string>, ledger: PositionLedger, now: number): string | undefined {
  if (ledger.hasProcessed(entrySignalId(t))) return 'déjà tradé';
  if (held.has(t.address)) return 'déjà détenu';
  if (!Number.isFinite(t.priceSOL) || t.priceSOL <= 0) return 'pas de prix';
  if (t.liquidityUSD < c.minLiquidityUSD) return 'liquidité trop faible';
  if (c.maxTokenAgeMinutes > 0 && tokenAge(t, now) > c.maxTokenAgeMinutes * 60_000) return 'trop ancien';
  if (t.volume24hUSD < c.minVolumeUSD) return 'volume trop faible';
  if (t.priceChange5m < c.minPriceChange5mPercent) return 'momentum trop faible';
  if (t.priceChange5m > c.maxPriceChange5mPercent) return 'déjà pumpé';
  if (txnTotal(t.txns5m) < c.minTxns5m) return 'trop peu de transactions';
  if (buyRatio(t.txns5m) < c.minBuyRatio) return 'pression vendeuse';
  return undefined;
}

/**
 * Pure decision logic. Exits first (take profit, stop loss, max hold), then entries, which are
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
}): StrategyEvaluation {
  const { config: c, ledger, now } = a;
  const result: StrategyEvaluation = { actions: [], dailyLossLimitReached: false, eligibleCount: 0, skipped: {} };
  const prices: Record<string, number> = {};
  for (const t of a.tokens) if (!(t.address in prices)) prices[t.address] = t.priceSOL;

  const exiting = new Set<string>();
  for (const p of ledger.openPositions) {
    const price = prices[p.token.address];
    if (!(price > 0)) continue;
    const reason = exitReason(c, p, price, now);
    if (reason) {
      result.actions.push({ kind: 'exit', positionId: p.id, priceSOL: price, reason });
      exiting.add(p.id);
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

  const candidates = [...a.tokens].sort((x, y) => y.priceChange5m - x.priceChange5m);
  for (const t of candidates) {
    const why = entryRejection(c, t, held, ledger, now);
    if (why) {
      result.skipped[t.symbol] = why;
      continue;
    }
    result.eligibleCount++;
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
    result.actions.push({ kind: 'enter', token: tokenRef(t), amountSOL: size, priceSOL: t.priceSOL, signalId: entrySignalId(t) });
    openCount++;
    cash -= size + fee;
    exposure += size;
  }
  return result;
}
