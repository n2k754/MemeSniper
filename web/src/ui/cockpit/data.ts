import type { PositionLedger } from '../../core/ledger';
import type { ExecutionSettings, StrategyConfig } from '../../core/settings';
import { isQuick, netProfitPercent } from '../../core/strategy';
import type { Position } from '../../core/types';
import { entryPrice, realizedPNLPercent } from '../../core/types';

/** Closed trades won in a row, newest first. */
export function winStreak(closed: Position[]) {
  let n = 0;
  for (const p of closed) {
    if (p.realizedPNLSOL <= 0) break;
    n++;
  }
  return n;
}

export interface HeatCell {
  id: string;
  title: string;
  win: boolean;
  /** 0.25…1 */
  level: number;
}

/** The last closed trades, oldest first. Brighter = bigger result, compared with the others shown. */
export function heatCells(closed: Position[], max: number): HeatCell[] {
  const shown = closed.slice(0, max).reverse();
  const top = Math.max(1, ...shown.map((p) => Math.abs(realizedPNLPercent(p))));
  return shown.map((p) => {
    const pct = realizedPNLPercent(p);
    return { id: p.id, title: `${p.token.symbol} ${pct >= 0 ? '+' : ''}${pct.toFixed(1)} %`, win: p.realizedPNLSOL > 0, level: 0.25 + 0.75 * Math.sqrt(Math.min(1, Math.abs(pct) / top)) };
  });
}

/** Running total of realized results: the only history a real wallet has. */
export function realizedCurve(ledger: PositionLedger) {
  let sum = 0;
  const out: { t: number; v: number }[] = [];
  for (const t of ledger.trades) {
    if (t.realizedPNLSOL === undefined) continue;
    sum += t.realizedPNLSOL;
    out.push({ t: t.timestamp, v: sum });
  }
  return out;
}

export interface Stage {
  /** 0 watching, 1 bought and waiting for a profit, 2 gem kept. */
  step: 0 | 1 | 2;
  /** 0…1 inside the step. */
  progress: number;
  detail: string;
}

/** Where the most advanced position stands on its way to the sale. */
export function stageOf(open: Position[], price: (p: Position) => number, c: StrategyConfig, x: ExecutionSettings, running: boolean): Stage {
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  const gem = open.filter((p) => p.gem).sort((a, b) => price(b) / entryPrice(b) - price(a) / entryPrice(a))[0];
  let best: { p: Position; net: number; goal: number } | undefined;
  for (const p of open) {
    if (p.gem) continue;
    const goal = isQuick(c, p) ? c.quickProfitPercent : c.takeProfitPercent;
    const net = netProfitPercent(p, price(p), x);
    if (goal > 0 && (!best || net / goal > best.net / best.goal)) best = { p, net, goal };
  }
  if (best) {
    return { step: 1, progress: clamp(best.net / best.goal), detail: `${best.p.token.symbol} : ${best.net >= 0 ? '+' : ''}${best.net.toFixed(1)} % net, vente à +${best.goal} %` };
  }
  if (gem) {
    const m = price(gem) / entryPrice(gem);
    const goal = Math.max(1.01, c.gemTargetMultiple);
    return { step: 2, progress: clamp(Math.log(Math.max(1, m)) / Math.log(goal)), detail: `${gem.token.symbol} : ×${m.toFixed(1)}, objectif ×${goal}` };
  }
  return { step: 0, progress: running ? 1 : 0, detail: running ? 'Recherche d’une entrée' : 'Bot arrêté' };
}
