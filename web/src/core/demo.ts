import { PaperTradingEngine, newPortfolio, type PortfolioState } from './paper';
import { SeededRandom } from './rng';
import { SIM_PREFIX } from './simulator';
import type { ExecutionSettings } from './settings';
import { entrySignalId } from './strategy';
import type { Token, TradeReason } from './types';
import { tokenRef } from './types';

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/**
 * Demo history built by running scripted orders through PaperTradingEngine, so it obeys exactly
 * the same accounting as real simulated trading. Only simulated tokens are used.
 */
export function makeDemoState(startingBalanceSOL: number, currentTokens: Token[], execution: ExecutionSettings, now: number, seed = 42): PortfolioState {
  const r = new SeededRandom(seed);
  const start = now - 3 * 86_400_000;
  const engine = new PaperTradingEngine(newPortfolio(startingBalanceSOL, start), execution);
  const names = ['Velvet Moth', 'Rapid Yak', 'Lunar Gecko', 'Frosty Bison', 'Golden Squid', 'Pixel Puffin', 'Atomic Marmot',
    'Silent Falcon', 'Mega Beetle', 'Chrome Koala', 'Wild Ferret', 'Neon Walrus', 'Turbo Mantis', 'Glitch Panda'];

  let t = start + 1_800_000;
  for (const name of names) {
    const [w0, w1] = name.split(' ');
    const symbol = (w0[0] + w1.slice(0, 3)).toUpperCase();
    let address = SIM_PREFIX;
    for (let i = 0; i < 41; i++) address += BASE58[Math.floor(r.next() * BASE58.length)];
    const ref = { address, symbol, name };
    const entry = r.range(2e-8, 4e-7);
    const amount = Math.round(r.range(0.15, 0.6) * 100) / 100;
    const win = r.chance(0.57);
    const multiple = win ? r.range(1.15, 3.2) : r.range(0.45, 0.9);
    const hold = r.range(240, 2_700) * 1000;
    const reason: TradeReason = win ? (multiple > 1.6 ? 'takeProfit' : 'manual') : multiple < 0.76 ? 'stopLoss' : 'manual';
    let buy;
    try {
      buy = engine.buy(ref, amount, entry, 'strategyEntry', `demo:${address}`, t);
    } catch {
      continue;
    }
    engine.recordEquity({ [address]: entry }, t, true);
    for (let step = 1; step <= 3; step++) {
      const f = step / 4;
      const mid = entry * (1 + (multiple - 1) * f) * r.range(0.93, 1.07);
      engine.recordEquity({ [address]: mid }, t + hold * f, true);
    }
    const exitTime = t + hold;
    try {
      engine.sellFraction(buy.positionId, 1, entry * multiple, reason, exitTime);
    } catch {
      /* keep going */
    }
    engine.recordEquity({}, exitTime, true);
    t = exitTime + r.range(1_800, 14_000) * 1000;
    if (t > now - 3_600_000) break;
  }

  const candidates = currentTokens.filter((tk) => tk.source === 'simulated' && tk.priceSOL > 0).slice(0, 3);
  let openTime = now - (candidates.length + 1) * 420_000;
  const prices: Record<string, number> = {};
  for (const tk of candidates) {
    const paid = tk.priceSOL * r.range(0.75, 1.1);
    const amount = Math.round(r.range(0.2, 0.5) * 100) / 100;
    try {
      engine.buy(tokenRef(tk), amount, paid, 'strategyEntry', entrySignalId(tk), openTime);
    } catch {
      continue;
    }
    prices[tk.address] = paid;
    engine.recordEquity(prices, openTime, true);
    openTime += 420_000;
  }
  const current: Record<string, number> = {};
  for (const tk of currentTokens) current[tk.address] = tk.priceSOL;
  engine.recordEquity(current, now, true);
  return engine.state;
}
