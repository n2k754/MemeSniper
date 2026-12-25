import type { PositionLedger } from './ledger';
import type { OpportunityReport } from './opportunity';
import type { RiskReport } from './security';
import type { GuardSettings, SecuritySettings } from './settings';
import type { Trend } from './trend';
import type { Position, SecurityFacts, Token } from './types';
import { buyRatio, txnTotal } from './types';

export interface Verdict {
  risk: RiskReport;
  opportunity: OpportunityReport;
  /** Why the bot may not buy it. undefined = on the candidate list. */
  reject?: string;
  /** Checks still running: not a final no. */
  waiting?: boolean;
}

const pct = (v: number) => `${Math.round(v)} %`;

/** The user's own limits. Each one set is mandatory: a value nobody could read yet does not pass. */
function limits(s: SecuritySettings, f: SecurityFacts | undefined): Pick<Verdict, 'reject' | 'waiting'> | undefined {
  if (!f) return undefined;
  const simulated = f.sources[0] === 'simulator'; // it only writes some of these values
  let unknown: string | undefined;
  for (const [name, value, max, unit] of [
    ['top 10', f.topHoldersPercent, s.maxTopHoldersPercent, ' %'], ['plus gros porteur', f.topHolderPercent, s.maxHolderPercent, ' %'],
    ['part du développeur', f.devPercent, s.maxDevPercent, ' %'], ['tokens déjà créés par le développeur', f.devMints, s.maxDevTokens, ''],
  ] as const) {
    if (!(max > 0)) continue;
    if (value === undefined) unknown ??= name;
    else if (value > max) return { reject: `${name} : ${Math.round(value)}${unit}, maximum ${max}${unit}` };
  }
  return unknown && s.requireFullCheck && !simulated ? { reject: `analyse en cours (${unknown})`, waiting: true } : undefined;
}

/** The candidate list: critical signs always reject, then the user's own thresholds. */
export function judge(s: SecuritySettings, risk: RiskReport, opportunity: OpportunityReport, facts?: SecurityFacts): Verdict {
  const v: Verdict = { risk, opportunity };
  if (!s.enabled) return v;
  if (risk.critical.length) return { ...v, reject: risk.critical[0] };
  if (s.requireFullCheck && risk.missing.length) return { ...v, reject: `analyse en cours (${risk.missing[0].toLowerCase()})`, waiting: true };
  const limit = limits(s, facts);
  if (limit) return { ...v, ...limit };
  if (risk.score > s.maxRiskScore) {
    const worst = risk.findings.find((f) => f.points > 0);
    return { ...v, reject: `risque ${risk.score}/100${worst ? ` : ${worst.title.toLowerCase()}` : ''}` };
  }
  if (opportunity.score < s.minOpportunityScore) return { ...v, reject: `opportunité ${opportunity.score}/100, minimum ${s.minOpportunityScore}` };
  return v;
}

/** A reason to leave an open position now, whatever its profit. */
export function positionAlarm(g: GuardSettings, p: Pick<Position, 'openedAt'>, t: Token, risk: RiskReport | undefined, trend: Trend, now: number): string | undefined {
  if (!g.emergencyExit) return undefined;
  const gone = Math.max(trend.liquidityRemovedPercent, trend.withdrawnPercent);
  if (g.liquidityDropPercent > 0 && gone >= g.liquidityDropPercent) return `${pct(gone)} de la liquidité retirée`;
  if (g.devSellPercent > 0 && trend.devSoldPercent >= g.devSellPercent) return `le développeur a vendu ${pct(trend.devSoldPercent)} de ses tokens`;
  if (g.largeSellPercent > 0 && trend.largestSellPercent >= g.largeSellPercent) return `vente géante : ${pct(trend.largestSellPercent)} du pool`;
  if (risk?.critical.length) return risk.critical[0];
  const total = txnTotal(t.txns5m);
  const selling = (1 - buyRatio(t.txns5m)) * 100;
  if (g.sellPressurePercent > 0 && total >= 25 && selling >= g.sellPressurePercent) return `${pct(selling)} des transactions sont des ventes`;
  if (g.volumeDropPercent > 0 && now - p.openedAt >= 5 * 60_000 && trend.volumeDropPercent >= g.volumeDropPercent) return `volume effondré (−${pct(trend.volumeDropPercent)})`;
  return undefined;
}

/** Closed trades lost in a row by the bot, most recent first, and when the last one ended. */
export function losingStreak(ledger: PositionLedger): { count: number; lastAt: number } {
  let count = 0;
  let lastAt = 0;
  for (const p of ledger.closedPositions) {
    if (p.openedBy !== 'strategyEntry') continue;
    if (p.realizedPNLSOL >= 0) break;
    count++;
    lastAt = Math.max(lastAt, p.closedAt ?? 0);
  }
  return { count, lastAt };
}

/** A reason to open no new position for now. Exits always continue. */
export function marketAlarm(g: GuardSettings, a: { collapsing: number; ledger: PositionLedger; feedAgeMs: number; since: number; now: number }): string | undefined {
  if (a.feedAgeMs > 20_000) return `prix figés depuis ${Math.round(a.feedAgeMs / 1000)} s`;
  if (g.marketCrashPercent > 0 && a.collapsing >= g.marketCrashPercent) return `marché anormal : ${pct(a.collapsing)} des tokens actifs s'effondrent`;
  if (g.maxLosingStreak > 0) {
    const s = losingStreak(a.ledger);
    const until = s.lastAt + g.pauseMinutes * 60_000;
    // Losses from before this run of the bot do not count.
    if (s.count >= g.maxLosingStreak && s.lastAt >= a.since && a.now < until) return `${s.count} pertes de suite : pause encore ${Math.ceil((until - a.now) / 60_000)} min`;
  }
  return undefined;
}
