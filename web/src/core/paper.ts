import { PositionLedger, TradingError, DUST_TOLERANCE, type LedgerData } from './ledger';
import type { EquityPoint, TokenRef, Trade, TradeReason } from './types';
import type { ExecutionSettings } from './settings';
import { computeMetrics, lastPrice } from './metrics';
import { SIM_PREFIX } from './simulator';

export interface PortfolioState {
  startingBalanceSOL: number;
  cashSOL: number;
  ledger: PositionLedger;
  equityHistory: EquityPoint[];
  createdAt: number;
}

export interface PortfolioData {
  startingBalanceSOL: number;
  cashSOL: number;
  ledger: LedgerData;
  equityHistory: EquityPoint[];
  createdAt: number;
}

export const newPortfolio = (startingBalanceSOL: number, now: number): PortfolioState => ({
  startingBalanceSOL,
  cashSOL: startingBalanceSOL,
  ledger: new PositionLedger('paper'),
  equityHistory: [{ t: now, equitySOL: startingBalanceSOL }],
  createdAt: now,
});

export const portfolioToJSON = (s: PortfolioState): PortfolioData => ({ ...s, ledger: s.ledger.toJSON() });
export const portfolioFromJSON = (d: PortfolioData): PortfolioState => ({ ...d, ledger: PositionLedger.fromJSON(d.ledger) });

/**
 * Versions before 1.4 opened new accounts with 14 made-up demo trades. Takes them out with the profit they
 * showed, so that every number left comes from the bot or from the user.
 */
export function withoutDemo(s: PortfolioState): PortfolioState {
  const demo = s.ledger.positions.filter((p) => p.signalId?.startsWith('demo:'));
  if (!demo.length) return s;
  const ids = new Set(demo.map((p) => p.id));
  const profit = demo.reduce((sum, p) => sum + p.realizedPNLSOL, 0);
  const lastExit = Math.max(...demo.map((p) => p.closedAt ?? p.openedAt));
  const ledger = PositionLedger.fromJSON({
    mode: 'paper',
    positions: s.ledger.positions.filter((p) => !ids.has(p.id)),
    trades: s.ledger.trades.filter((t) => !ids.has(t.positionId)),
    processedSignalIds: [...s.ledger.processed].filter((x) => !x.startsWith('demo:')),
  });
  const equityHistory = [
    { t: lastExit, equitySOL: s.startingBalanceSOL },
    ...s.equityHistory.filter((e) => e.t > lastExit).map((e) => ({ t: e.t, equitySOL: Math.max(0, e.equitySOL - profit) })),
  ];
  return { ...s, ledger, cashSOL: Math.max(0, s.cashSOL - profit), equityHistory, createdAt: lastExit };
}

export interface OrderQuote {
  side: 'buy' | 'sell';
  quantity: number;
  marketPriceSOL: number;
  fillPriceSOL: number;
  grossSOL: number;
  feeSOL: number;
  /** Buy: total debited. Sell: total credited. */
  netSOL: number;
}

export const EQUITY_SNAPSHOT_MS = 15_000;
export const MAX_EQUITY_POINTS = 3_000;

/**
 * Simulated orders against a virtual SOL balance. Never touches a blockchain.
 * Buy amount A: fill = market × (1 + slippage), quantity = A / fill, debit = A + fee.
 * Sell q: fill = market × (1 − slippage), gross = q × fill, credit = gross − min(fee, gross).
 */
export class PaperTradingEngine {
  constructor(
    public state: PortfolioState,
    public execution: ExecutionSettings,
  ) {}

  private get slippage() {
    return Math.max(0, Math.min(this.execution.slippagePercent, 50)) / 100;
  }

  private get fee() {
    return Math.max(0, this.execution.feeSOL);
  }

  quoteBuy(amountSOL: number, marketPriceSOL: number): OrderQuote {
    if (!Number.isFinite(amountSOL) || amountSOL <= 0) throw new TradingError('invalidAmount', 'Entrez un montant supérieur à zéro.');
    if (!Number.isFinite(marketPriceSOL) || marketPriceSOL <= 0) throw new TradingError('invalidPrice', 'Pas de prix valide pour ce token.');
    const fill = marketPriceSOL * (1 + this.slippage);
    return { side: 'buy', quantity: amountSOL / fill, marketPriceSOL, fillPriceSOL: fill, grossSOL: amountSOL, feeSOL: this.fee, netSOL: amountSOL + this.fee };
  }

  quoteSell(quantity: number, marketPriceSOL: number): OrderQuote {
    if (!Number.isFinite(quantity) || quantity <= 0) throw new TradingError('invalidQuantity', 'Quantité invalide.');
    if (!Number.isFinite(marketPriceSOL) || marketPriceSOL <= 0) throw new TradingError('invalidPrice', 'Pas de prix valide pour ce token.');
    const fill = marketPriceSOL * (1 - this.slippage);
    const gross = quantity * fill;
    const fee = Math.min(this.fee, gross);
    return { side: 'sell', quantity, marketPriceSOL, fillPriceSOL: fill, grossSOL: gross, feeSOL: fee, netSOL: gross - fee };
  }

  get maxBuyAmountSOL() {
    return Math.max(0, this.state.cashSOL - this.fee);
  }

  buy(token: TokenRef, amountSOL: number, marketPriceSOL: number, reason: TradeReason, signalId: string | undefined, at: number): Trade {
    const q = this.quoteBuy(amountSOL, marketPriceSOL);
    if (q.netSOL > this.state.cashSOL + 1e-12)
      throw new TradingError(
        'insufficientBalance',
        `Solde insuffisant : ${q.netSOL.toFixed(4)} SOL requis, ${this.state.cashSOL.toFixed(4)} SOL disponibles.`,
      );
    const trade = this.state.ledger.recordBuy({
      token, quantity: q.quantity, grossSOL: q.grossSOL, feeSOL: q.feeSOL, marketPriceSOL, reason, signalId, at,
    });
    this.state.cashSOL = Math.max(0, this.state.cashSOL - trade.netSOL);
    return trade;
  }

  /** Sells a fraction (0, 1] of an open position. */
  sellFraction(positionId: string, fraction: number, marketPriceSOL: number, reason: TradeReason, at: number): Trade {
    if (!Number.isFinite(fraction) || fraction <= 0 || fraction > 1) throw new TradingError('invalidQuantity', 'Quantité invalide.');
    const p = this.state.ledger.position(positionId);
    if (!p) throw new TradingError('positionNotFound', 'Position introuvable.');
    if (p.status !== 'open') throw new TradingError('positionClosed', 'Cette position est déjà fermée.');
    return this.sellQuantity(positionId, fraction >= 1 ? p.quantity : p.quantity * fraction, marketPriceSOL, reason, at);
  }

  sellQuantity(positionId: string, quantity: number, marketPriceSOL: number, reason: TradeReason, at: number): Trade {
    const p = this.state.ledger.position(positionId);
    if (!p) throw new TradingError('positionNotFound', 'Position introuvable.');
    if (p.mode !== 'paper') throw new TradingError('modeMismatch', 'Cette position appartient à un autre mode.');
    if (p.status !== 'open') throw new TradingError('positionClosed', 'Cette position est déjà fermée.');
    if (quantity > p.quantity * (1 + DUST_TOLERANCE))
      throw new TradingError('quantityExceedsPosition', `Impossible de vendre ${quantity} : seulement ${p.quantity} détenus.`);
    const q = this.quoteSell(Math.min(quantity, p.quantity), marketPriceSOL);
    const trade = this.state.ledger.recordSell({
      positionId, quantity: q.quantity, grossSOL: q.grossSOL, feeSOL: q.feeSOL, marketPriceSOL, reason, at,
    });
    this.state.cashSOL += trade.netSOL;
    return trade;
  }

  /**
   * Closes positions on simulated tokens that no longer exist: the simulated market is rebuilt at each
   * launch, so they would keep a place forever. Sold at their last fill price, the only one known.
   */
  closeOrphans(exists: (address: string) => boolean, at: number): number {
    const lost = this.state.ledger.openPositions.filter((p) => p.token.address.startsWith(SIM_PREFIX) && !exists(p.token.address));
    for (const p of lost) this.sellFraction(p.id, 1, lastPrice(p, this.state), 'feedLost', at);
    return lost.length;
  }

  consume(signalId: string) {
    this.state.ledger.markProcessed(signalId);
  }

  recordEquity(prices: Record<string, number>, at: number, force = false, minIntervalMs = EQUITY_SNAPSHOT_MS) {
    const last = this.state.equityHistory[this.state.equityHistory.length - 1];
    if (!force && last && at - last.t < minIntervalMs) return;
    const value = computeMetrics(this.state, prices, at).totalValueSOL;
    this.state.equityHistory.push({ t: at, equitySOL: value });
    if (this.state.equityHistory.length > MAX_EQUITY_POINTS)
      this.state.equityHistory = downsample(this.state.equityHistory, Math.floor((MAX_EQUITY_POINTS * 2) / 3));
  }
}

/** Keeps the first and last points and evenly thins the rest. */
export function downsample<T>(points: T[], target: number): T[] {
  if (points.length <= target || target < 2) return points;
  const step = (points.length - 1) / (target - 1);
  return Array.from({ length: target }, (_, i) => points[Math.round(i * step)]);
}
