/** Times are Unix milliseconds everywhere. Prices are SOL per token unless the name says USD. */

export type DataSource = 'simulated' | 'dexscreener';

export const sourceBadge: Record<DataSource, string> = {
  simulated: 'DONNÉES SIMULÉES',
  dexscreener: 'LIVE · DEXSCREENER',
};

export interface TxnCounts {
  buys: number;
  sells: number;
}

export const txnTotal = (t: TxnCounts) => t.buys + t.sells;
/** Share of buys among all transactions, 0.5 when there is no activity. */
export const buyRatio = (t: TxnCounts) => (t.buys + t.sells === 0 ? 0.5 : t.buys / (t.buys + t.sells));

/** Minimal identity of a token, kept in the ledger so trades stay readable after the token leaves the feed. */
export interface TokenRef {
  address: string;
  symbol: string;
  name: string;
}

export interface Token extends TokenRef {
  imageUrl?: string;
  pairAddress?: string;
  dexId?: string;
  createdAt: number;
  detectedAt: number;
  priceSOL: number;
  priceUSD: number;
  marketCapUSD: number;
  liquidityUSD: number;
  volume24hUSD: number;
  volume5mUSD: number;
  /** Percent, e.g. 12.5 means +12.5 %. */
  priceChange5m: number;
  priceChange1h: number;
  priceChange24h: number;
  txns5m: TxnCounts;
  txns24h: TxnCounts;
  source: DataSource;
  // Risk inputs. undefined = unknown (the live feed does not provide them).
  topHoldersPercent?: number;
  mintAuthorityRevoked?: boolean;
  freezeAuthorityRevoked?: boolean;
  lpBurned?: boolean;
}

export const tokenRef = (t: Token): TokenRef => ({ address: t.address, symbol: t.symbol, name: t.name });
export const tokenAge = (t: Token, now: number) => Math.max(0, now - t.createdAt);

export interface PricePoint {
  t: number;
  priceSOL: number;
  volumeUSD: number;
}

export type TradeSide = 'buy' | 'sell';
export type TradingMode = 'paper' | 'live';
export type TradeReason = 'manual' | 'strategyEntry' | 'takeProfit' | 'stopLoss' | 'maxHoldTime'
  | 'quickProfit' | 'gemRecover' | 'gemTarget' | 'trailingStop' | 'feedLost';

export const reasonTitle: Record<TradeReason, string> = {
  manual: 'Manuel',
  strategyEntry: 'Entrée sniper',
  takeProfit: 'Take profit',
  stopLoss: 'Stop loss',
  maxHoldTime: 'Durée max',
  quickProfit: 'Vente rapide',
  gemRecover: 'Mise récupérée',
  gemTarget: 'Objectif gem',
  trailingStop: 'Stop suiveur',
  feedLost: 'Token simulé disparu',
};

export interface Trade {
  id: string;
  timestamp: number;
  side: TradeSide;
  mode: TradingMode;
  positionId: string;
  token: TokenRef;
  quantity: number;
  /** Reference market price when filled. */
  marketPriceSOL: number;
  /** Effective fill price after slippage. */
  fillPriceSOL: number;
  /** quantity × fill price. */
  grossSOL: number;
  feeSOL: number;
  /** Buy: SOL debited (gross + fee). Sell: SOL credited (gross − fee). */
  netSOL: number;
  /** Sells only: net proceeds minus the cost basis released by this sale. */
  realizedPNLSOL?: number;
  reason: TradeReason;
  signalId?: string;
  /** Live trades only. */
  txSignature?: string;
}

/**
 * Accounting model:
 * - costBasisSOL is the SOL still invested in the remaining quantity, entry fees included.
 * - Selling a fraction releases the same fraction of the cost basis; realized = net proceeds − released cost.
 * - Unrealized = quantity × price − remaining cost basis.
 */
export interface Position {
  id: string;
  mode: TradingMode;
  token: TokenRef;
  openedAt: number;
  closedAt?: number;
  status: 'open' | 'closed';
  quantity: number;
  boughtQuantity: number;
  soldQuantity: number;
  costBasisSOL: number;
  totalInvestedSOL: number;
  boughtGrossSOL: number;
  soldGrossSOL: number;
  proceedsSOL: number;
  realizedPNLSOL: number;
  feesPaidSOL: number;
  openedBy: TradeReason;
  closeReason?: TradeReason;
  signalId?: string;
  /** Set when the bot keeps a winning position as a potential big runner instead of selling it fast. */
  gem?: GemState;
}

export interface GemState {
  since: number;
  score: number;
  /** Highest price seen since the position became a gem. */
  peakPriceSOL: number;
  /** The initial stake has been sold back: what remains is profit. */
  recovered: boolean;
}

export const isOpen = (p: Position) => p.status === 'open';
export const entryPrice = (p: Position) => (p.boughtQuantity > 0 ? p.boughtGrossSOL / p.boughtQuantity : 0);
/** Entry price with buy fees included: below it, the position loses money. */
export const breakEvenPrice = (p: Position) => (p.boughtQuantity > 0 ? p.totalInvestedSOL / p.boughtQuantity : 0);
export const exitPrice = (p: Position) => (p.soldQuantity > 0 ? p.soldGrossSOL / p.soldQuantity : undefined);
export const marketValue = (p: Position, price: number) => p.quantity * price;
export const unrealizedPNL = (p: Position, price: number) => (isOpen(p) ? marketValue(p, price) - p.costBasisSOL : 0);
export const unrealizedPNLPercent = (p: Position, price: number) =>
  p.costBasisSOL > 0 ? (unrealizedPNL(p, price) / p.costBasisSOL) * 100 : 0;
export const realizedPNLPercent = (p: Position) =>
  p.totalInvestedSOL > 0 ? (p.realizedPNLSOL / p.totalInvestedSOL) * 100 : 0;

export interface EquityPoint {
  t: number;
  equitySOL: number;
}

export const startOfDay = (now: number) => {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

export const uuid = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : 'id-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
