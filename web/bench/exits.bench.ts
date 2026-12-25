/** Several real-money positions collapse at the same moment: how long until each one is sold and confirmed? */
import { expect, it, vi } from 'vitest';
import { SolanaKeypair } from '../src/wallet/keypair';
import { RPC_URL, until, World } from '../tests/world';

const N = Number(process.env.N ?? 4);
const LIVE = process.env.LIVE !== '0';

it(`${N} positions collapse`, async () => {
  const world = new World();
  world.live(500); // ordinary trades in every pool, twice a second
  world.limits.rugcheck = [1e6, 1_000];
  const kp = new SolanaKeypair(new Uint8Array(32).fill(7));
  const live = { rpcURL: RPC_URL, isEnabled: true, riskAcknowledged: true, allowBot: true, maxTradeSOL: 0.1, maxDailySpendSOL: 5, jupiterApiKey: 'KEY' };
  const disk = new Map<string, string>([['ms.settings', JSON.stringify({ dataSource: 'dexscreener', live, strategy: { maxOpenPositions: N, buyAmountSOL: 0.05, quickProfitPercent: 1_000 } })]]);
  vi.stubGlobal('localStorage', { getItem: (k: string) => disk.get(k) ?? null, setItem: (k: string, v: string) => void disk.set(k, v), removeItem: () => {} });
  vi.stubGlobal('fetch', world.fetch);
  vi.stubGlobal('WebSocket', world.WebSocket);
  vi.stubGlobal('document', { addEventListener() {}, visibilityState: 'visible' });
  vi.stubGlobal('window', { addEventListener() {} });
  world.wallet = { address: kp.address, publicKey: kp.publicKey, lamports: 5e9, units: new Map() };
  const { store: s } = await import('../src/app/store');
  await s.live.importWallet(kp, 'password-123');
  await s.live.unlock('password-123');
  s.start();
  await until(() => s.market.lastUpdate !== undefined, 5_000);
  const ledger = () => (LIVE ? s.live.ledger : s.paper.state.ledger);
  const coins = Array.from({ length: N }, () => world.coin());
  s.market.suggest(coins.map((c) => c.mint));
  expect(await until(() => coins.every((c) => s.market.token(c.mint)), 8_000)).toBe(true);
  // Positions opened at once: only the way out is measured.
  for (const c of coins) {
    const token = { address: c.mint, symbol: c.symbol, name: c.symbol };
    if (!LIVE) s.paper.buy(token, 0.05, c.priceSOL, 'strategyEntry', `entry:${c.mint}`, Date.now());
    else {
      s.live.ledger.recordBuy({ token, quantity: 50_000, grossSOL: 0.05, feeSOL: 0, marketPriceSOL: c.priceSOL, reason: 'strategyEntry', signalId: `entry:${c.mint}`, txSignature: c.mint, at: Date.now() });
      world.wallet!.units.set(c.mint, 5e10);
    }
  }
  s.startBot(LIVE ? 'live' : 'paper');
  expect(s.bot.running).toBe(true);
  expect(await until(() => coins.every((c) => world.watched(c)), 8_000)).toBe(true);
  await new Promise((r) => setTimeout(r, 11_000 + Math.random() * 1_000)); // allowances free again
  const start = performance.now();
  for (const c of coins) world.trade(c, 'sell', (c.liquidityUSD / 2 / world.solUSD) * 0.3);
  const at: number[] = [];
  await until(() => {
    const sold = N - ledger().openPositions.length;
    while (at.length < sold) at.push(performance.now() - start);
    return sold === N;
  }, 45_000);
  process.stdout.write(`\nBENCH ${LIVE ? 'real orders' : 'paper'}: ${at.length}/${N} sold, first ${Math.round(at[0])} ms, last ${Math.round(at[at.length - 1])} ms\n`);
  s.stopBot();
}, 100_000);
