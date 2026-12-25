import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppStore as Store } from '../src/app/store';
import { defaultSettings } from '../src/core/settings';
import { SolanaKeypair } from '../src/wallet/keypair';

const disk = new Map<string, string>();
const requests: { url: string; body: string }[] = [];
let AppStore: typeof Store;

beforeAll(async () => {
  vi.stubGlobal('localStorage', { getItem: (k: string) => disk.get(k) ?? null, setItem: (k: string, v: string) => void disk.set(k, v), removeItem: (k: string) => void disk.delete(k) });
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    requests.push({ url: String(url), body: String(init?.body ?? '') });
    throw new TypeError('offline');
  });
  ({ AppStore } = await import('../src/app/store'));
});
beforeEach(() => { disk.clear(); requests.length = 0; });

const ticks = async (s: Store, n: number, from = Date.now()) => {
  for (let i = 0; i < n; i++) { s.tick(from + i * 1000); if (i % 50 === 0) await Promise.resolve(); }
  return from + n * 1000;
};

describe('simulation mode', () => {
  it('starts in simulation, with no invented trades, and trades with virtual money', async () => {
    const s = new AppStore();
    expect(s.settings.live.isEnabled).toBe(false);
    expect(s.settings.dataSource).toBe('simulated');
    expect(s.paper.state.ledger.trades).toEqual([]);
    s.startBot('paper');
    await ticks(s, 1_500);
    expect(s.bot.entries).toBeGreaterThan(0);
    expect(s.bot.exits).toBeGreaterThan(0);
    // The filter is really used: rejected tokens carry a reason.
    const rejected = s.detections.all.filter((d) => d.status === 'rejected');
    expect(rejected.length).toBeGreaterThan(0);
    expect(rejected.every((d) => !!d.reason)).toBe(true);
    expect(s.paper.state.ledger.trades.every((t) => t.mode === 'paper' && !t.txSignature)).toBe(true);
  }, 20_000);

  it('NEVER signs or sends anything real: worst case with an unlocked wallet and every live switch on', async () => {
    const s = new AppStore();
    const key = new SolanaKeypair(new Uint8Array(32).fill(7));
    const sign = vi.spyOn(SolanaKeypair.prototype, 'sign');
    await s.live.importWallet(key, 'password-123');
    await s.live.unlock('password-123');
    s.updateSettings((x) => Object.assign(x.live, { isEnabled: true, riskAcknowledged: true, allowBot: true, rpcURL: 'https://rpc.example' }));
    const execute = vi.spyOn(s.live, 'execute');
    const prepare = [vi.spyOn(s.live, 'prepareBuy'), vi.spyOn(s.live, 'prepareSell')];
    s.startBot('live'); // refused: the data is simulated
    expect(s.bot.running).toBe(false);
    s.startBot('paper');
    await ticks(s, 1_500);
    expect(s.bot.entries + s.bot.exits).toBeGreaterThan(2);
    const t = s.market.tokens.find((x) => x.priceSOL > 0)!;
    s.paperSell(s.paper.state.ledger.position(s.paperBuy(t, 0.1).positionId)!, 1);
    await expect(s.live.prepareBuy(t, 0.05, false)).rejects.toThrow(); // a simulated token has no market
    s.emergencyStop(true);
    await Promise.resolve();
    expect(execute).not.toHaveBeenCalled();
    expect(prepare[1]).not.toHaveBeenCalled();
    expect(sign).not.toHaveBeenCalled();
    expect(s.live.ledger.trades).toEqual([]);
    expect(requests.filter((r) => /sendTransaction|simulateTransaction/.test(r.body) || /\/swap/.test(r.url))).toEqual([]);
    sign.mockRestore();
  }, 30_000);
});

describe('emergency stop', () => {
  it('stops the bot, sells everything virtual, and holds after a restart until lifted', async () => {
    const s = new AppStore();
    const t = s.market.tokens.find((x) => x.priceSOL > 0)!;
    s.startBot('paper');
    s.paperBuy(t, 0.2);
    s.emergencyStop(true);
    await Promise.resolve();
    expect(s.bot.running).toBe(false);
    expect(s.paper.state.ledger.openPositions).toEqual([]);
    expect(s.paper.state.ledger.trades.at(-1)?.reason).toBe('emergency');
    s.startBot('paper');
    expect(s.bot.running).toBe(false);
    s.flush();
    const next = new AppStore();
    expect(next.halt).toBeDefined();
    next.startBot('paper');
    expect(next.bot.running).toBe(false);
    expect(next.bot.log.some((l) => l.kind === 'emergency')).toBe(true);
    next.resume();
    next.startBot('paper');
    expect(next.bot.running).toBe(true);
  });
});

describe('history and secrets', () => {
  it('no key ever reaches the log or the exported file', async () => {
    const s = new AppStore();
    const key = new SolanaKeypair(new Uint8Array(32).fill(7));
    await s.live.importWallet(key, 'password-123');
    s.updateSettings((x) => Object.assign(x.live, { rpcURL: 'https://rpc.example/?api-key=TOPSECRET', jupiterApiKey: 'JUPKEY' }));
    s.log('error', 'échec https://rpc.example/?api-key=TOPSECRET puis JUPKEY et https://other.example/x?token=ABC');
    s.flush();
    const everything = s.exportHistory() + disk.get('ms.log');
    expect(everything).not.toMatch(/TOPSECRET|JUPKEY|token=ABC/);
    const secret = JSON.stringify([...key.secretKey]).slice(1, 40);
    expect([...disk.values()].join()).not.toContain(secret);
    expect(s.exportHistory()).not.toContain('ciphertext');
  });

  it('unreadable saved data never prevents the app from starting', () => {
    for (const k of ['settings', 'paper', 'orders', 'tokens', 'log', 'notices']) disk.set('ms.' + k, k === 'orders' ? '{"pending":5}' : '{broken');
    const s = new AppStore();
    expect(s.settings).toEqual(defaultSettings);
    expect(s.live.pending).toEqual([]);
  });
});
