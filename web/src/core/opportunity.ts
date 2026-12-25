import { factsOf, type RiskReport } from './security';
import { quietTrend, type Trend } from './trend';
import type { Token } from './types';
import { buyRatio, txnTotal } from './types';

export interface OpportunityPart {
  title: string;
  points: number;
  max: number;
}

export interface OpportunityReport {
  /** 0…100. Compares tokens with each other; it does not predict a price. */
  score: number;
  parts: OpportunityPart[];
}

const ramp = (v: number, lo: number, hi: number) => Math.min(1, Math.max(0, (v - lo) / (hi - lo)));

/** Quality of the market around a token, minus its risk. What is unknown earns nothing. */
export function assessOpportunity(t: Token, risk: RiskReport, trend: Trend = quietTrend): OpportunityReport {
  const f = factsOf(t);
  const parts: OpportunityPart[] = [];
  const add = (title: string, max: number, share: number) => parts.push({ title, max, points: Math.round(max * Math.min(1, Math.max(0, share))) });

  const depth = t.marketCapUSD > 0 ? t.liquidityUSD / t.marketCapUSD : 0;
  add('Qualité de la liquidité', 18, 0.6 * ramp(t.liquidityUSD, 4_000, 50_000) + 0.4 * ramp(depth, 0.03, 0.25));
  add('Répartition des porteurs', 14,
    (f?.topHoldersPercent === undefined ? 0 : 0.6 * (1 - ramp(f.topHoldersPercent, 15, 50))) + (f?.holderCount === undefined ? 0 : 0.4 * ramp(f.holderCount, 50, 1_000)));
  add('Volume', 14, ramp(t.volume5mUSD / Math.max(1, t.liquidityUSD), 0.05, 0.8));
  add('Achats face aux ventes', 16, ramp(buyRatio(t.txns5m), 0.48, 0.68));
  add('Réputation du développeur', 10,
    !f || f.devRugged ? 0 : (f.devMints === undefined ? 0.3 : 0.5 * (1 - ramp(f.devMints, 3, 100))) + (f.devPercent === undefined ? 0.2 : 0.5 * (1 - ramp(f.devPercent, 1, 12))));
  add('Activité du marché', 14, 0.7 * ramp(txnTotal(t.txns5m), 15, 200) + 0.3 * ramp(t.priceChange5m, 0, 35));
  // Stability has to be observed: a token just discovered has not proved anything.
  add('Stabilité de la liquidité', 14, ramp(trend.observedMs, 0, 90_000) * (1 - ramp(Math.max(trend.liquidityRemovedPercent, trend.withdrawnPercent), 3, 20)));
  const penalty = Math.round(Math.max(0, risk.score - 15) * 0.4);
  if (penalty) parts.push({ title: 'Risque détecté', points: -penalty, max: 0 });

  const sum = parts.reduce((s, p) => s + p.points, 0);
  return { score: risk.critical.length ? 0 : Math.min(100, Math.max(0, sum)), parts };
}
