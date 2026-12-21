import type { PortfolioState } from './paper';
import type { Position } from './types';
import { entryPrice, marketValue, startOfDay } from './types';

export interface PortfolioMetrics {
  cashSOL: number;
  positionsValueSOL: number;
  totalValueSOL: number;
  unrealizedPNLSOL: number;
  realizedPNLSOL: number;
  totalPNLSOL: number;
  totalPNLPercent: number;
  dailyPNLSOL: number;
  dailyRealizedPNLSOL: number;
  tradeCount: number;
  closedCount: number;
  wins: number;
  losses: number;
  winRate: number;
}

export function lastPrice(p: Position, state: PortfolioState) {
  for (let i = state.ledger.trades.length - 1; i >= 0; i--) {
    if (state.ledger.trades[i].positionId === p.id) return state.ledger.trades[i].fillPriceSOL;
  }
  return entryPrice(p);
}

/** Equity at the start of the day: last point before midnight, or the starting balance if created today. */
export function equityAtStartOf(dayStart: number, state: PortfolioState) {
  for (let i = state.equityHistory.length - 1; i >= 0; i--) {
    if (state.equityHistory[i].t < dayStart) return state.equityHistory[i].equitySOL;
  }
  if (state.createdAt >= dayStart) return state.startingBalanceSOL;
  return state.equityHistory[0]?.equitySOL ?? state.startingBalanceSOL;
}

export function computeMetrics(state: PortfolioState, prices: Record<string, number>, now: number): PortfolioMetrics {
  const open = state.ledger.openPositions;
  // A token that left the feed is valued at its last fill price.
  const positionsValue = open.reduce((s, p) => s + marketValue(p, prices[p.token.address] ?? lastPrice(p, state)), 0);
  const costBasis = open.reduce((s, p) => s + p.costBasisSOL, 0);
  const realized = state.ledger.positions.reduce((s, p) => s + p.realizedPNLSOL, 0);
  const total = state.cashSOL + positionsValue;
  const totalPNL = total - state.startingBalanceSOL;
  const closed = state.ledger.closedPositions;
  const wins = closed.filter((p) => p.realizedPNLSOL > 0).length;
  const dayStart = startOfDay(now);
  return {
    cashSOL: state.cashSOL,
    positionsValueSOL: positionsValue,
    totalValueSOL: total,
    unrealizedPNLSOL: positionsValue - costBasis,
    realizedPNLSOL: realized,
    totalPNLSOL: totalPNL,
    totalPNLPercent: state.startingBalanceSOL > 0 ? (totalPNL / state.startingBalanceSOL) * 100 : 0,
    dailyPNLSOL: total - equityAtStartOf(dayStart, state),
    dailyRealizedPNLSOL: state.ledger.realizedPNLSince(dayStart),
    tradeCount: state.ledger.trades.length,
    closedCount: closed.length,
    wins,
    losses: closed.length - wins,
    winRate: closed.length === 0 ? 0 : (wins / closed.length) * 100,
  };
}
