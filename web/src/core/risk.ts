import type { Token } from './types';
import { buyRatio, tokenAge } from './types';

export type RiskLevel = 'low' | 'medium' | 'high' | 'unknown';
export const riskTitle: Record<RiskLevel, string> = { low: 'FAIBLE', medium: 'MOYEN', high: 'ÉLEVÉ', unknown: 'INCONNU' };

export interface RiskIndicator {
  title: string;
  detail: string;
  level: RiskLevel;
}

const NA = 'Non fourni par la source';

const flag = (title: string, v: boolean | undefined, ok: string, bad: string): RiskIndicator =>
  v === undefined ? { title, detail: NA, level: 'unknown' } : { title, detail: v ? ok : bad, level: v ? 'low' : 'high' };

/** Heuristic flags. Unknown inputs are reported as unknown, never guessed. */
export function riskIndicators(t: Token, now: number): RiskIndicator[] {
  const out: RiskIndicator[] = [];
  const liq = t.liquidityUSD;
  out.push({ title: 'Liquidité', detail: `$${Math.round(liq).toLocaleString('fr-FR')} dans le pool`, level: liq < 10_000 ? 'high' : liq < 50_000 ? 'medium' : 'low' });
  const ageMin = tokenAge(t, now) / 60_000;
  out.push({
    title: 'Âge du token',
    detail: ageMin < 60 ? `${Math.floor(ageMin)} min` : `${Math.floor(ageMin / 60)} h`,
    level: ageMin < 10 ? 'high' : ageMin < 120 ? 'medium' : 'low',
  });
  const ratio = liq > 0 ? t.marketCapUSD / liq : Infinity;
  out.push({
    title: 'Mcap / liquidité',
    detail: Number.isFinite(ratio) ? `${ratio.toFixed(1)}x` : 'pas de liquidité',
    level: ratio > 20 ? 'high' : ratio > 8 ? 'medium' : 'low',
  });
  const br = buyRatio(t.txns5m);
  out.push({ title: 'Pression vendeuse (5m)', detail: `${t.txns5m.buys} achats / ${t.txns5m.sells} ventes`, level: br < 0.4 ? 'high' : br < 0.5 ? 'medium' : 'low' });
  out.push(
    t.topHoldersPercent === undefined
      ? { title: 'Top 10 holders', detail: NA, level: 'unknown' }
      : { title: 'Top 10 holders', detail: `${t.topHoldersPercent.toFixed(0)} % de l'offre`, level: t.topHoldersPercent > 40 ? 'high' : t.topHoldersPercent > 25 ? 'medium' : 'low' },
  );
  out.push(flag('Mint authority', t.mintAuthorityRevoked, 'Révoquée', "Active : l'offre peut augmenter"));
  out.push(flag('Freeze authority', t.freezeAuthorityRevoked, 'Révoquée', 'Active : les wallets peuvent être gelés'));
  out.push(flag('LP brûlée', t.lpBurned, 'Brûlée', 'Non brûlée : la liquidité peut être retirée'));
  return out;
}

export function overallRisk(t: Token, now: number): RiskLevel {
  const known = riskIndicators(t, now).map((i) => i.level).filter((l) => l !== 'unknown');
  const highs = known.filter((l) => l === 'high').length;
  if (highs >= 2) return 'high';
  if (highs === 1 || known.filter((l) => l === 'medium').length >= 2) return 'medium';
  return 'low';
}
