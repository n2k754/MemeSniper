import type { SecurityFacts, Token } from './types';
import { buyRatio, tokenAge, txnTotal } from './types';
import { quietTrend, type Trend } from './trend';

export type RiskBand = 'low' | 'moderate' | 'high' | 'veryHigh' | 'critical';

/** "Low" only means that little was detected. No wording here ever calls a token safe. */
export const bandTitle: Record<RiskBand, string> = {
  low: 'RISQUE DÉTECTÉ FAIBLE', moderate: 'RISQUE MODÉRÉ', high: 'RISQUE ÉLEVÉ', veryHigh: 'RISQUE TRÈS ÉLEVÉ', critical: 'RISQUE CRITIQUE',
};
export const bandColor: Record<RiskBand, 'green' | 'amber' | 'red'> = { low: 'green', moderate: 'amber', high: 'amber', veryHigh: 'red', critical: 'red' };

export const riskBand = (score: number): RiskBand =>
  score <= 20 ? 'low' : score <= 40 ? 'moderate' : score <= 60 ? 'high' : score <= 80 ? 'veryHigh' : 'critical';

export type Severity = 'ok' | 'warn' | 'bad' | 'critical' | 'unknown';

export interface Finding {
  title: string;
  detail: string;
  severity: Severity;
  points: number;
}

export interface RiskReport {
  /** 0 (little detected) … 100. */
  score: number;
  band: RiskBand;
  findings: Finding[];
  /** One of these is enough to reject the token. */
  critical: string[];
  /** Essential checks whose result is not known yet. */
  missing: string[];
}

const ramp = (v: number, lo: number, hi: number) => Math.min(1, Math.max(0, (v - lo) / (hi - lo)));
const pct = (v: number) => `${v < 10 ? v.toFixed(1) : Math.round(v)} %`;

/** The simulator writes its risk inputs on the token itself. */
export function factsOf(t: Token): SecurityFacts | undefined {
  if (t.security) return t.security;
  if (t.source !== 'simulated') return undefined;
  return {
    checkedAt: 0, sources: ['simulator'], mintAuthorityRevoked: t.mintAuthorityRevoked, freezeAuthorityRevoked: t.freezeAuthorityRevoked,
    lpLockedPercent: t.lpBurned === undefined ? undefined : t.lpBurned ? 100 : 0, topHoldersPercent: t.topHoldersPercent,
  };
}

/**
 * Rug-pull risk from 0 to 100. Every sign adds points, a missing check adds points too, and one critical
 * sign puts the token above 80 whatever the rest says. It measures what was detected, nothing more.
 */
export function assessRisk(t: Token, now: number, trend: Trend = quietTrend): RiskReport {
  const f: SecurityFacts = factsOf(t) ?? { checkedAt: 0, sources: [] };
  const findings: Finding[] = [];
  const critical: string[] = [];
  const missing: string[] = [];
  const add = (title: string, severity: Severity, points: number, detail: string) => findings.push({ title, severity, points: Math.round(points), detail });
  const stop = (title: string, detail: string, why: string) => {
    critical.push(why);
    add(title, 'critical', 40, detail);
  };
  const unknown = (title: string, points: number, essential = true) => {
    if (essential) missing.push(title);
    add(title, 'unknown', points, 'Pas encore vérifié : compté comme un risque');
  };
  /** Graded value: critical above `max`, otherwise points between `lo` and `max`. */
  const graded = (title: string, v: number, lo: number, max: number, points: number, detail: string, why: string) => {
    if (v > max) return stop(title, detail, why);
    const p = points * ramp(v, lo, max);
    add(title, p >= points * 0.5 ? 'bad' : p > 0 ? 'warn' : 'ok', p, detail);
  };

  if (f.rugged) stop('Rug pull signalé', 'RugCheck a classé ce token comme déjà vidé', 'rug pull déjà signalé');

  if (f.mintAuthorityRevoked === undefined) unknown('Mint authority', 15);
  else if (!f.mintAuthorityRevoked) stop('Mint authority', "Active : le créateur peut fabriquer des tokens à volonté", 'mint authority active');
  else add('Mint authority', 'ok', 0, 'Révoquée');

  if (f.freezeAuthorityRevoked === undefined) unknown('Freeze authority', 15);
  else if (!f.freezeAuthorityRevoked) stop('Freeze authority', 'Active : votre wallet peut être gelé', 'freeze authority active');
  else add('Freeze authority', 'ok', 0, 'Révoquée');

  if (f.traps === undefined) {
    if (t.source !== 'simulated') unknown('Règles cachées du token', 8);
  } else if (f.traps.length) stop('Règles cachées du token', f.traps.join(', '), f.traps[0]);
  else add('Règles cachées du token', 'ok', 0, 'Aucune trouvée');

  if (f.transferFeePercent) {
    if (f.transferFeePercent > 10) stop('Taxe à chaque transfert', pct(f.transferFeePercent), `taxe de ${pct(f.transferFeePercent)} par transfert`);
    else add('Taxe à chaque transfert', 'bad', 15, pct(f.transferFeePercent));
  }

  if (f.lpLockedPercent === undefined) unknown('Liquidité verrouillée', 12);
  else {
    const free = 100 - f.lpLockedPercent;
    graded('Liquidité verrouillée', free, 1, 50, 30, `${pct(f.lpLockedPercent)} brûlée ou verrouillée`, `${pct(free)} de la liquidité peut être retirée`);
  }

  if (f.topHoldersPercent === undefined) unknown('Gros porteurs (top 10)', 10);
  else graded('Gros porteurs (top 10)', f.topHoldersPercent, 18, 65, 25, `${pct(f.topHoldersPercent)} de l'offre`, `les 10 premiers détiennent ${pct(f.topHoldersPercent)}`);
  if (f.topHolderPercent !== undefined)
    graded('Plus gros porteur', f.topHolderPercent, 4, 25, 15, `${pct(f.topHolderPercent)} de l'offre`, `un seul wallet détient ${pct(f.topHolderPercent)}`);
  if (f.holderCount !== undefined)
    add('Nombre de porteurs', f.holderCount < 50 ? 'bad' : f.holderCount < 200 ? 'warn' : 'ok', f.holderCount < 50 ? 12 : f.holderCount < 200 ? 5 : 0, f.holderCount.toLocaleString('fr-FR'));

  if (f.devRugged) stop('Développeur', 'Ce créateur a déjà lancé des tokens vidés', 'développeur déjà lié à des rug pulls');
  if (f.devPercent !== undefined)
    graded('Part du développeur', f.devPercent, 1, 20, 15, `${pct(f.devPercent)} de l'offre`, `le développeur détient ${pct(f.devPercent)}`);
  if (f.devMints !== undefined && f.devMints > 5)
    add('Créateur en série', f.devMints > 50 ? 'bad' : 'warn', f.devMints > 50 ? 12 : 6, `${f.devMints.toLocaleString('fr-FR')} tokens déjà créés par ce wallet`);
  if (f.insiderPercent !== undefined && f.insiderPercent > 0)
    graded('Wallets liés entre eux', f.insiderPercent, 0, 25, 20, `${f.insiderWallets ?? 'Plusieurs'} wallets, ${pct(f.insiderPercent)} de l'offre`, `des wallets liés détiennent ${pct(f.insiderPercent)}`);
  else if (f.insiderWallets) add('Wallets liés entre eux', 'warn', 8, `${f.insiderWallets} wallets repérés`);
  if (f.bundledWallets && f.bundledWallets > 1) add('Lancement groupé', 'bad', 12, `${f.bundledWallets} wallets ont acheté dans la transaction de création`);

  // Market behaviour
  const { buys, sells } = t.txns5m;
  const total = txnTotal(t.txns5m);
  if (f.sellable === false) stop('Revente', 'Aucun chemin pour revendre ce token', 'revente impossible (honeypot)');
  else if (buys >= 40 && sells === 0) stop('Revente', `${buys} achats et aucune vente en 5 min`, 'personne ne réussit à vendre (honeypot probable)');
  else if (buys >= 50 && sells / total < 0.04) add('Revente', 'bad', 18, `${sells} ventes pour ${buys} achats : comportement anormal`);
  if (total >= 10) {
    const r = buyRatio(t.txns5m);
    add('Pression vendeuse (5 min)', r < 0.35 ? 'bad' : r < 0.45 ? 'warn' : 'ok', r < 0.35 ? 12 : r < 0.45 ? 6 : 0, `${buys} achats, ${sells} ventes`);
  }
  if (f.traders5m && total / f.traders5m > 8) add('Échanges artificiels', 'bad', 10, `${total} transactions pour ${f.traders5m} wallets seulement`);
  if (t.priceChange5m <= -30) add('Chute du prix', 'bad', t.priceChange5m <= -50 ? 25 : 12, `${Math.round(t.priceChange5m)} % en 5 min`);

  const liq = t.liquidityUSD;
  add('Liquidité', liq < 5_000 ? 'bad' : liq < 20_000 ? 'warn' : 'ok', liq < 5_000 ? 15 : liq < 20_000 ? 7 : liq < 50_000 ? 3 : 0, `$${Math.round(liq).toLocaleString('fr-FR')} dans le pool`);
  const ratio = liq > 0 ? t.marketCapUSD / liq : Infinity;
  if (ratio > 10) add('Market cap / liquidité', ratio > 20 ? 'bad' : 'warn', ratio > 20 ? 10 : 5, Number.isFinite(ratio) ? `${ratio.toFixed(0)} fois la liquidité` : 'aucune liquidité');
  const gone = Math.max(trend.liquidityRemovedPercent, trend.withdrawnPercent);
  if (gone >= 8) graded('Retrait de liquidité', gone, 0, 40, 40, `${pct(gone)} retirés du pool en 5 min`, `${pct(gone)} de la liquidité vient d'être retirée`);
  if (trend.devSoldPercent >= 20) add('Ventes du développeur', 'bad', 15, `${pct(trend.devSoldPercent)} de ses tokens vendus pendant la surveillance`);
  if (trend.largestSellPercent >= 8) add('Grosse vente', 'bad', 10, `Une vente de ${pct(trend.largestSellPercent)} du pool`);
  if (trend.holderDropPercent >= 12) add('Porteurs qui partent', 'bad', 12, `${pct(trend.holderDropPercent)} de porteurs en moins`);
  if (trend.topHoldersRise >= 10) add('Concentration en hausse', 'bad', 10, `Le top 10 a gagné ${pct(trend.topHoldersRise)} de l'offre`);

  const min = tokenAge(t, now) / 60_000;
  add('Âge', min < 60 ? 'warn' : 'ok', min < 10 ? 8 : min < 60 ? 4 : 0, min < 60 ? `${Math.floor(min)} min : très peu de recul` : `${Math.floor(min / 60)} h`);

  let score = findings.reduce((s, x) => s + x.points, 0);
  if (missing.length) score = Math.max(score, 25); // an unchecked token is never "low"
  if (critical.length) score = Math.max(score, 85);
  score = Math.min(100, Math.round(score));
  const order: Severity[] = ['critical', 'bad', 'unknown', 'warn', 'ok'];
  findings.sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity) || b.points - a.points);
  return { score, band: riskBand(score), findings, critical, missing };
}
