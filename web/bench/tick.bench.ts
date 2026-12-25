/** CPU and storage cost of the one-second loop with a full market. */
import { it, vi } from 'vitest';
import { RPC_URL, World } from '../tests/world';

it('loop cost', async () => {
  const disk = new Map<string, string>([['ms.settings', JSON.stringify({ dataSource: 'dexscreener', live: { rpcURL: RPC_URL } })]]);
  const world = new World();
  let written = 0, writeMs = 0;
  vi.stubGlobal('localStorage', { getItem: (k: string) => disk.get(k) ?? null, setItem: (k: string, v: string) => { const t = performance.now(); disk.set(k, Buffer.from(v).toString()); writeMs += performance.now() - t; written += v.length; }, removeItem: () => {} });
  vi.stubGlobal('fetch', world.fetch);
  vi.stubGlobal('WebSocket', world.WebSocket);
  const { AppStore } = await import('../src/app/store');
  const s = new AppStore();
  const { tokensFromPairs } = await import('../src/data/dexscreener');
  const now = Date.now();
  const pairs = Array.from({ length: 150 }, () => { const c = world.coin(); return (world as any).dex(new URL(`https://api.dexscreener.com/tokens/v1/solana/${c.mint}`))[0]; });
  const tokens = tokensFromPairs(pairs, 200, now);
  for (const t of tokens) s.market.track(t);
  for (let i = 0; i < 600; i++) s.detections.add({ address: `D${i}`, symbol: 'D', name: 'D', via: 'jupiter', createdAt: now }, now);
  s.startBot('paper');
  const cost: number[] = [];
  for (let i = 0; i < 400; i++) { const t = performance.now(); s.tick(now + i * 1000); cost.push(performance.now() - t); if (i % 20 === 0) await new Promise((r) => setTimeout(r, 1)); }
  const l = cost.slice(50).sort((a, b) => a - b);
  process.stdout.write(`\nBENCH tick with ${s.market.tokens.length} tokens: p50 ${l[175].toFixed(2)} ms, p95 ${l[332].toFixed(2)} ms, max ${l[349].toFixed(2)} ms; storage ${(written / 400 / 1024).toFixed(1)} KB per second\n`);
  s.stopBot();
}, 60_000);
