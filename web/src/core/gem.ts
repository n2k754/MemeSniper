import type { Token } from './types';
import { buyRatio, tokenAge, txnTotal } from './types';

export interface GemAssessment {
  /** 0…100. A heuristic, not a prediction. */
  score: number;
  /** The signals that earned points. */
  reasons: string[];
  /** Set when one fact alone rules the token out. */
  veto?: string;
}

const ramp = (v: number, lo: number, hi: number) => Math.min(1, Math.max(0, (v - lo) / (hi - lo)));

/**
 * Scores how much a token looks like the start of a big run: strong buying, volume that turns the pool
 * over quickly, a market cap still small enough to multiply, and enough liquidity to get out.
 * Unknown security data (the live feed has none) neither helps nor hurts.
 */
export function assessGem(t: Token, now: number): GemAssessment {
  if (t.mintAuthorityRevoked === false) return { score: 0, reasons: [], veto: "l'offre peut encore augmenter" };
  if (t.freezeAuthorityRevoked === false) return { score: 0, reasons: [], veto: 'les wallets peuvent être gelés' };
  if (t.lpBurned === false) return { score: 0, reasons: [], veto: 'la liquidité peut être retirée' };
  if (t.topHoldersPercent !== undefined && t.topHoldersPercent > 40) return { score: 0, reasons: [], veto: "trop concentré (top 10 holders)" };
  if (t.liquidityUSD < 5_000) return { score: 0, reasons: [], veto: 'liquidité trop faible pour revendre' };
  // A ×100 from here would need a market cap in the billions.
  if (t.marketCapUSD > 10_000_000) return { score: 0, reasons: [], veto: 'market cap déjà trop élevée' };

  const reasons: string[] = [];
  let score = 0;
  const add = (max: number, share: number, reason: string) => {
    score += max * share;
    if (share >= 0.6) reasons.push(reason);
  };
  add(25, ramp(buyRatio(t.txns5m), 0.5, 0.7), `${Math.round(buyRatio(t.txns5m) * 100)} % d'achats`);
  add(20, ramp(txnTotal(t.txns5m), 30, 300), `${txnTotal(t.txns5m)} transactions en 5 min`);
  add(20, ramp(t.volume5mUSD / t.liquidityUSD, 0.1, 1), 'volume très fort face à la liquidité');
  add(15, ramp(t.priceChange5m, 5, 40), 'accélération du prix');
  add(10, 1 - ramp(t.marketCapUSD, 150_000, 3_000_000), 'petite market cap');
  add(5, ramp(t.liquidityUSD, 5_000, 25_000), 'liquidité suffisante');
  add(5, 1 - ramp(tokenAge(t, now) / 60_000, 60, 1_440), 'token récent');
  return { score: Math.round(score), reasons };
}
