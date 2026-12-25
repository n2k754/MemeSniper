import type { Position, Trade, TradeReason, TokenRef, TradingMode } from './types';
import { isOpen, uuid } from './types';

export class TradingError extends Error {
  constructor(
    public code:
      | 'invalidAmount'
      | 'invalidPrice'
      | 'invalidQuantity'
      | 'insufficientBalance'
      | 'duplicateSignal'
      | 'positionNotFound'
      | 'positionClosed'
      | 'quantityExceedsPosition'
      | 'modeMismatch',
    message: string,
  ) {
    super(message);
  }
}

export const DUST_TOLERANCE = 1e-9;

export interface LedgerData {
  mode: TradingMode;
  positions: Position[];
  trades: Trade[];
  processedSignalIds: string[];
}

/**
 * Positions and fills of one trading mode. Records fills whose amounts are already known
 * (simulated, or measured on-chain) and keeps the accounting consistent. Never moves funds.
 */
export class PositionLedger {
  positions: Position[] = [];
  trades: Trade[] = [];
  processed = new Set<string>();

  constructor(public readonly mode: TradingMode) {}

  static fromJSON(data: LedgerData): PositionLedger {
    const l = new PositionLedger(data.mode);
    // Stable sort: equal timestamps keep their saved order.
    l.positions = [...data.positions].sort((a, b) => a.openedAt - b.openedAt);
    l.trades = [...data.trades].sort((a, b) => a.timestamp - b.timestamp);
    l.processed = new Set(data.processedSignalIds);
    return l;
  }

  toJSON(): LedgerData {
    return { mode: this.mode, positions: this.positions, trades: this.trades, processedSignalIds: [...this.processed] };
  }

  clone(): PositionLedger {
    return PositionLedger.fromJSON(structuredClone(this.toJSON()));
  }

  get openPositions() {
    return this.positions.filter(isOpen);
  }

  get closedPositions() {
    return this.positions
      .filter((p) => !isOpen(p))
      .sort((a, b) => (b.closedAt ?? b.openedAt) - (a.closedAt ?? a.openedAt));
  }

  openPosition(address: string) {
    return this.positions.find((p) => isOpen(p) && p.token.address === address);
  }

  position(id: string) {
    return this.positions.find((p) => p.id === id);
  }

  hasProcessed(signalId: string) {
    return this.processed.has(signalId);
  }

  markProcessed(signalId: string) {
    this.processed.add(signalId);
  }

  /** Keeps a winning position as a gem. */
  markGem(positionId: string, score: number, priceSOL: number, at: number) {
    const p = this.position(positionId);
    if (p && isOpen(p) && !p.gem) p.gem = { since: at, score, peakPriceSOL: priceSOL, recovered: false };
  }

  /** Raises the peak price of every open position. Returns true if one changed. */
  trackPeaks(prices: Record<string, number>) {
    let changed = false;
    for (const p of this.positions) {
      if (!isOpen(p)) continue;
      const price = prices[p.token.address];
      if (price > (p.peakPriceSOL ?? 0)) {
        p.peakPriceSOL = price;
        changed = true;
      }
      if (p.gem && price > p.gem.peakPriceSOL) {
        p.gem.peakPriceSOL = price;
        changed = true;
      }
    }
    return changed;
  }

  recordBuy(a: {
    token: TokenRef;
    quantity: number;
    grossSOL: number;
    feeSOL: number;
    marketPriceSOL: number;
    reason: TradeReason;
    signalId?: string;
    txSignature?: string;
    at: number;
  }): Trade {
    if (!Number.isFinite(a.quantity) || a.quantity <= 0) throw new TradingError('invalidQuantity', 'Quantité invalide.');
    if (!Number.isFinite(a.grossSOL) || a.grossSOL <= 0 || !Number.isFinite(a.feeSOL) || a.feeSOL < 0)
      throw new TradingError('invalidAmount', 'Entrez un montant supérieur à zéro.');
    if (a.signalId && this.processed.has(a.signalId))
      throw new TradingError('duplicateSignal', 'Ce signal a déjà été exécuté.');

    const net = a.grossSOL + a.feeSOL;
    let pos = this.openPosition(a.token.address);
    if (pos) {
      pos.quantity += a.quantity;
      pos.boughtQuantity += a.quantity;
      pos.costBasisSOL += net;
      pos.totalInvestedSOL += net;
      pos.boughtGrossSOL += a.grossSOL;
      pos.feesPaidSOL += a.feeSOL;
    } else {
      pos = {
        id: uuid(),
        mode: this.mode,
        token: { ...a.token },
        openedAt: a.at,
        status: 'open',
        quantity: a.quantity,
        boughtQuantity: a.quantity,
        soldQuantity: 0,
        costBasisSOL: net,
        totalInvestedSOL: net,
        boughtGrossSOL: a.grossSOL,
        soldGrossSOL: 0,
        proceedsSOL: 0,
        realizedPNLSOL: 0,
        feesPaidSOL: a.feeSOL,
        openedBy: a.reason,
        signalId: a.signalId,
      };
      this.positions.push(pos);
    }
    const trade: Trade = {
      id: uuid(),
      timestamp: a.at,
      side: 'buy',
      mode: this.mode,
      positionId: pos.id,
      token: { ...a.token },
      quantity: a.quantity,
      marketPriceSOL: a.marketPriceSOL,
      fillPriceSOL: a.grossSOL / a.quantity,
      grossSOL: a.grossSOL,
      feeSOL: a.feeSOL,
      netSOL: net,
      reason: a.reason,
      signalId: a.signalId,
      txSignature: a.txSignature,
    };
    this.trades.push(trade);
    if (a.signalId) this.processed.add(a.signalId);
    return trade;
  }

  recordSell(a: {
    positionId: string;
    quantity: number;
    grossSOL: number;
    feeSOL: number;
    marketPriceSOL: number;
    reason: TradeReason;
    txSignature?: string;
    at: number;
  }): Trade {
    const pos = this.position(a.positionId);
    if (!pos) throw new TradingError('positionNotFound', 'Position introuvable.');
    if (!isOpen(pos)) throw new TradingError('positionClosed', 'Cette position est déjà fermée.');
    if (!Number.isFinite(a.quantity) || a.quantity <= 0) throw new TradingError('invalidQuantity', 'Quantité invalide.');
    if (!Number.isFinite(a.grossSOL) || a.grossSOL < 0 || !Number.isFinite(a.feeSOL) || a.feeSOL < 0)
      throw new TradingError('invalidAmount', 'Montant invalide.');

    const held = pos.quantity;
    if (a.quantity > held * (1 + DUST_TOLERANCE))
      throw new TradingError('quantityExceedsPosition', `Impossible de vendre ${a.quantity} : seulement ${held} détenus.`);
    const full = a.quantity >= held * (1 - DUST_TOLERANCE);
    const sold = full ? held : a.quantity;
    const fee = Math.min(a.feeSOL, a.grossSOL); // the fee can never exceed what the sale produced
    const net = a.grossSOL - fee;
    const released = full ? pos.costBasisSOL : pos.costBasisSOL * (sold / held);
    const realized = net - released;

    pos.quantity = full ? 0 : held - sold;
    pos.costBasisSOL = full ? 0 : pos.costBasisSOL - released;
    pos.soldQuantity += sold;
    pos.soldGrossSOL += a.grossSOL;
    pos.proceedsSOL += net;
    pos.realizedPNLSOL += realized;
    pos.feesPaidSOL += fee;
    if (pos.gem && a.reason === 'gemRecover') pos.gem.recovered = true;
    if (a.reason === 'takeProfitStep') pos.tpSteps = (pos.tpSteps ?? 0) + 1;
    if (full) {
      pos.status = 'closed';
      pos.closedAt = a.at;
      pos.closeReason = a.reason;
    }
    const trade: Trade = {
      id: uuid(),
      timestamp: a.at,
      side: 'sell',
      mode: this.mode,
      positionId: pos.id,
      token: { ...pos.token },
      quantity: sold,
      marketPriceSOL: a.marketPriceSOL,
      fillPriceSOL: a.grossSOL / sold,
      grossSOL: a.grossSOL,
      feeSOL: fee,
      netSOL: net,
      realizedPNLSOL: realized,
      reason: a.reason,
      txSignature: a.txSignature,
    };
    this.trades.push(trade);
    return trade;
  }

  realizedPNLSince(start: number) {
    return this.trades.filter((t) => t.timestamp >= start).reduce((s, t) => s + (t.realizedPNLSOL ?? 0), 0);
  }

  buySpendSince(start: number) {
    return this.trades.filter((t) => t.side === 'buy' && t.timestamp >= start).reduce((s, t) => s + t.netSOL, 0);
  }
}
