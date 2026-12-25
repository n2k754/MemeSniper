/** The real app logic on the real services, paper money only. Run by hand: MINUTES=9 npx vitest run --config bench/vitest.config.ts --root . bench/real */
import { it, vi } from 'vitest';
import type { Token } from '../src/core/types';

const MINUTES = Number(process.env.MINUTES ?? 0);

it.skipIf(!MINUTES)('real launches', async () => {
  // Another spelling of the public address: it answers scripts, and the app would otherwise ignore it.
  const settings = { dataSource: 'dexscreener', live: { rpcURL: 'https://api.mainnet-beta.solana.com/?' }, engine: { rpcPerSecond: 3 } };
  const disk = new Map<string, string>([['ms.settings', JSON.stringify(settings)]]);
  vi.stubGlobal('localStorage', { getItem: (k: string) => disk.get(k) ?? null, setItem: (k: string, v: string) => void disk.set(k, v), removeItem: () => {} });
  vi.stubGlobal('document', { addEventListener() {}, visibilityState: 'visible' });
  vi.stubGlobal('window', { addEventListener() {} });
  const { AppStore } = await import('../src/app/store');
  Object.defineProperty(AppStore.prototype, 'hasPrivateRpc', { get: () => true });
  const s = new AppStore();
  const inside = s as unknown as { fresh: { poolOf(mint: string): string | undefined }; detectedAt: Map<string, number> };
  const market = s.market as unknown as { observe(t: Token, now: number): void; keep(t: Token, now: number): unknown };
  const say = (t: string) => process.stdout.write(`REAL ${new Date().toISOString().slice(11, 19)} ${t}\n`);
  const observe = market.observe.bind(market);
  const keep = market.keep.bind(market);
  const opened = new Map<string, number>();
  const priced = new Set<string>();
  const listed = new Set<string>();
  const verdicts = new Map<string, string>();
  const since = (a: string) => `+${((Date.now() - opened.get(a)!) / 1000).toFixed(1)}s ${a.slice(0, 6)}`;
  const facts = (t?: Token) => (t ? `price ${t.priceSOL.toPrecision(4)}, liquidity ${Math.round(t.liquidityUSD)}, trades ${t.txns5m.buys}/${t.txns5m.sells}, volume ${Math.round(t.volume5mUSD)}` : 'nothing');
  market.observe = (t, now) => {
    observe(t, now);
    if (!opened.has(t.address) || priced.has(t.address)) return;
    priced.add(t.address);
    say(`${since(t.address)} first price from its own pool`);
  };
  market.keep = (t, now) => {
    if (opened.has(t.address) && !listed.has(t.address) && t.pairAddress === inside.fresh.poolOf(t.address)) {
      listed.add(t.address);
      say(`${since(t.address)} listed by DexScreener: ${facts(t)} | own pool: ${facts(s.market.token(t.address))}`);
    }
    return keep(t, now);
  };
  // How far the market site was from the price really paid, and how long the confirmation took.
  const check = (s as unknown as { priceCheck: { ready(a: string, now: number, loss?: boolean): boolean } }).priceCheck;
  const ready = check.ready.bind(check);
  const asked = new Map<string, { at: number; price: number }>();
  const waits: number[] = [], gaps: number[] = [];
  check.ready = (a, now, loss) => {
    const ok = ready(a, now, loss);
    const price = s.market.token(a)?.priceSOL ?? 0;
    const first = asked.get(a);
    if (!ok && !first) asked.set(a, { at: now, price });
    if (ok && first) {
      asked.delete(a);
      waits.push(now - first.at);
      gaps.push((first.price / price - 1) * 100);
      say(`price confirmed after ${now - first.at} ms: the site was ${gaps.at(-1)!.toFixed(1)} % away`);
    }
    return ok;
  };
  s.start();
  s.startBot('paper');
  const end = Date.now() + MINUTES * 60_000;
  let logs = 0;
  while (Date.now() < end) {
    await new Promise((r) => setTimeout(r, 200));
    for (const d of s.detections.all.slice(0, 80)) {
      if (opened.has(d.address) || !inside.fresh.poolOf(d.address)) continue;
      opened.set(d.address, inside.detectedAt.get(d.address)!);
      say(`pool opened: ${d.symbol} ${d.address}`);
    }
    for (const a of opened.keys()) {
      const d = s.detections.get(a)!;
      const v = `${d.status} ${d.reason ?? ''}`.replace(/\d+/g, '#');
      if (verdicts.get(a) === v) continue;
      verdicts.set(a, v);
      say(`${since(a)} ${d.symbol}: ${d.status} ${d.reason ?? ''}, risk ${d.risk}, opportunity ${d.opportunity}`);
    }
    const fresh = s.bot.log.length - logs;
    for (const l of s.bot.log.slice(0, Math.max(0, fresh)).reverse()) say(`log: ${l.text}`);
    logs = s.bot.log.length;
  }
  say(`stream ${s.stream.state}, ${s.stream.reconnects} reconnections (${s.stream.lastError}), engine ${JSON.stringify(s.engine.status)}`);
  say(JSON.stringify(s.perf.toJSON()));
  s.shutdown();
  say(`prices confirmed: ${waits.length}, still waiting: ${asked.size}, waits ms ${JSON.stringify(waits)}, gaps % ${JSON.stringify(gaps.map((g) => +g.toFixed(1)))}`);
}, 3_600_000);
