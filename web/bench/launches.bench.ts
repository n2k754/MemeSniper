/** Same launches, same services: how long until every token has a complete verdict? Prints measured figures only. */
import { expect, it, vi } from 'vitest';
import { RPC_URL, World } from '../tests/world';

const N = Number(process.env.N ?? 12);
const SECONDS = Number(process.env.SECONDS ?? 50);

it(`${N} simultaneous launches`, async () => {
  const disk = new Map<string, string>([['ms.settings', JSON.stringify({ dataSource: 'dexscreener', live: { rpcURL: RPC_URL }, strategy: { maxOpenPositions: 50, buyAmountSOL: 0.05 }, security: { requireReport: process.env.REPORT !== '0' } })]]);
  const world = new World();
  world.live(500); // ordinary trades in every pool, twice a second
  vi.stubGlobal('localStorage', { getItem: (k: string) => disk.get(k) ?? null, setItem: (k: string, v: string) => void disk.set(k, v), removeItem: (k: string) => void disk.delete(k) });
  vi.stubGlobal('fetch', world.fetch);
  vi.stubGlobal('WebSocket', world.WebSocket);
  vi.stubGlobal('document', { addEventListener() {}, visibilityState: 'visible' });
  vi.stubGlobal('window', { addEventListener() {} });
  const { store: s } = await import('../src/app/store');
  const lp = await import('../src/data/chainChecks').then((m) => m.lpMintOf, () => undefined).catch(() => undefined);
  if (lp) world.lpMintOf = lp;
  s.start();
  s.startBot('paper');
  await new Promise((r) => setTimeout(r, 2_500)); // connected and idle
  const quiet = { ...world.calls };
  const start = performance.now();
  const coins = Array.from({ length: N }, () => world.launch());
  const seen = new Map<string, number>(), done = new Map<string, number>(), bought = new Map<string, number>();
  while (performance.now() - start < SECONDS * 1000 && (done.size < N || bought.size < N)) {
    await new Promise((r) => setTimeout(r, 5));
    const at = performance.now() - start;
    for (const c of coins) {
      if (!seen.has(c.mint) && s.detections.get(c.mint)) seen.set(c.mint, at);
      const t = s.market.token(c.mint);
      if (!done.has(c.mint) && t && !s.verdict(t).waiting && !s.verdict(t).risk.missing.length) done.set(c.mint, at);
      if (!bought.has(c.mint) && s.paper.state.ledger.positions.some((p) => p.token.address === c.mint)) bought.set(c.mint, at);
    }
  }
  const line = (m: Map<string, number>) => { const l = [...m.values()].sort((a, b) => a - b); return l.length ? `${l.length}/${N}, first ${Math.round(l[0])} ms, median ${Math.round(l[Math.floor(l.length / 2)])} ms, last ${Math.round(l[l.length - 1])} ms` : `0/${N}`; };
  const calls = Object.fromEntries(Object.entries(world.calls).map(([k, v]) => [k, v - (quiet[k] ?? 0)]).filter(([, v]) => v));
  process.stdout.write(`\nBENCH detected: ${line(seen)}\nBENCH full verdict: ${line(done)}\nBENCH bought (paper): ${line(bought)}\nBENCH requests: ${JSON.stringify(calls)} refused ${JSON.stringify(world.refused)} max parallel ${world.maxInFlight}\n`);
  expect(seen.size).toBe(N);
}, 120_000);
