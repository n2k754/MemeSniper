import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readEvents, PUMP_AMM_PROGRAM, PUMP_MINT_AUTHORITY, PUMP_PROGRAM, type ChainEvent } from '../src/data/chainEvents';
import { DetectionStore } from '../src/data/detections';
import { factsFromJupiter } from '../src/data/jupiterTokens';
import { factsFromRugCheck } from '../src/data/rugcheck';
import { mergeFacts, SecurityService } from '../src/data/security';
import { SolanaStream, wsFromRpc } from '../src/data/stream';
import { clock, HttpError, RateGate } from '../src/wallet/http';
import { mintTraps, RPCError, SolanaRPC } from '../src/wallet/rpc';
import { NOW, token } from './fixtures';
import real from './real-events.json';

const raw = (kind: string) => real.find((e) => e.kind === kind)!;
const logsOf = (program: string, data: string) => [`Program ${program} invoke [1]`, `Program data: ${data}`, `Program ${program} success`];
const programOf = (kind: string) => (kind === 'create' ? PUMP_PROGRAM : PUMP_AMM_PROGRAM);
const logs = (kind: string) => logsOf(programOf(kind), raw(kind).data);

describe('token detection on the chain (events captured on mainnet)', () => {
  it('reads a new token', () => {
    const [e] = readEvents(logs('create'));
    expect(e.kind).toBe('create');
    if (e.kind !== 'create') return;
    expect(e.mint).toMatch(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
    expect(e.symbol.length).toBeGreaterThan(0);
    expect(new Date(e.at).getUTCFullYear()).toBe(2026);
  });

  it('reads a new pool with its first liquidity', () => {
    const [e] = readEvents(logs('pool'));
    expect(e).toMatchObject({ kind: 'pool' });
    if (e.kind === 'pool') expect(e.solLiquidity).toBeGreaterThan(1);
  });

  it('reads a liquidity withdrawal', () => {
    const [e] = readEvents(logs('withdraw'));
    expect(e).toMatchObject({ kind: 'withdraw' });
    if (e.kind === 'withdraw') expect(e.poolPercent).toBeGreaterThan(0);
  });

  it('ignores an event printed by another program, and damaged lines', () => {
    const data = raw('withdraw').data;
    const other = 'Fake111111111111111111111111111111111111111';
    expect(readEvents(logsOf(other, data))).toEqual([]);
    // Called from the real program's transaction, but printed after it returned to the stranger.
    expect(readEvents([`Program ${other} invoke [1]`, `Program ${PUMP_AMM_PROGRAM} invoke [2]`, `Program ${PUMP_AMM_PROGRAM} success`, `Program data: ${data}`, `Program ${other} success`])).toEqual([]);
    expect(readEvents(logsOf(PUMP_AMM_PROGRAM, data.slice(0, 40)))).toEqual([]);
    expect(readEvents(logsOf(PUMP_AMM_PROGRAM, '%%%'))).toEqual([]);
  });

  it('keeps every token once, with where it was first seen; simulated ones are never saved', () => {
    const d = new DetectionStore();
    const base = { address: 'A', symbol: 'A', name: 'A', createdAt: NOW };
    expect(d.add({ ...base, via: 'websocket' }, NOW)).toBe(true);
    expect(d.add({ ...base, via: 'dexscreener', launchpad: 'pump.fun' }, NOW + 5)).toBe(false);
    d.add({ ...base, address: 'S', via: 'simulator' }, NOW);
    d.update(token('A', { address: 'A' }), { status: 'rejected', reason: 'trop risqué', risk: 70 }, NOW + 9);
    const again = new DetectionStore(JSON.parse(JSON.stringify(d.toJSON())));
    expect(again.all.length).toBe(1);
    expect(again.get('A')).toMatchObject({ via: 'websocket', detectedAt: NOW, launchpad: 'pump.fun', status: 'rejected', reason: 'trop risqué', risk: 70 });
  });
});

class FakeSocket {
  static all: FakeSocket[] = [];
  readyState = 1;
  sent: { id: number; method: string; params: [{ mentions: string[] }] }[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  constructor(public url: string) { FakeSocket.all.push(this); }
  send(s: string) { this.sent.push(JSON.parse(s)); }
  close() { this.closed = true; }
  answer(o: unknown) { this.onmessage?.({ data: JSON.stringify(o) }); }
  /** Accepts every subscription with the id 100 + request id. */
  accept() { for (const m of this.sent) this.answer({ id: m.id, result: 100 + m.id }); }
  event(sub: number, signature: string, l: string[], err: unknown = null) { this.answer({ method: 'logsNotification', params: { subscription: sub, result: { value: { signature, err, logs: l } } } }); }
}

describe('live connection to Solana', () => {
  let got: ChainEvent[];
  let s: SolanaStream;
  const last = () => FakeSocket.all[FakeSocket.all.length - 1];
  beforeEach(() => {
    vi.useFakeTimers();
    FakeSocket.all = [];
    got = [];
    s = new SolanaStream((e) => got.push(...e), () => {}, (url) => new FakeSocket(url) as never);
    s.watch([PUMP_MINT_AUTHORITY, 'POOL']);
    s.connect(wsFromRpc('https://rpc.example/?api-key=k'));
    last().onopen!();
    last().accept();
  });
  afterEach(() => { s.stop(); vi.useRealTimers(); });

  it('subscribes and delivers each transaction once', () => {
    expect(last().url).toBe('wss://rpc.example/?api-key=k');
    expect(last().sent.map((m) => m.params[0].mentions[0])).toEqual([PUMP_MINT_AUTHORITY, 'POOL']);
    last().event(101, 'sig1', logs('create'));
    last().event(102, 'sig1', logs('create'));
    last().event(101, 'sig2', logs('create'), { InstructionError: [0, 'x'] }); // failed: nothing was created
    last().event(999, 'sig3', logs('create'));
    expect(got.length).toBe(1);
  });

  it('comes back alone after a cut and subscribes again to everything', () => {
    last().onclose!();
    expect(s.state).toBe('retrying');
    vi.advanceTimersByTime(1_500);
    expect(FakeSocket.all.length).toBe(2);
    last().onopen!();
    expect(last().sent.map((m) => m.params[0].mentions[0])).toEqual([PUMP_MINT_AUTHORITY, 'POOL']);
    last().accept();
    last().event(last().sent[0].id + 100, 'sig9', logs('create'));
    expect(got.length).toBe(1);
    expect(s).toMatchObject({ state: 'live', reconnects: 1 });
  });

  it('waits longer and longer while the server stays down', () => {
    for (let i = 0; i < 12; i++) { last().onerror!(); vi.advanceTimersByTime(40_000); }
    expect(FakeSocket.all.length).toBe(13);
    last().onerror!();
    vi.advanceTimersByTime(20_000);
    expect(FakeSocket.all.length).toBe(13); // about 30 s between tries by now
  });

  it('replaces a connection that went silent, and stops when asked', () => {
    s.check(Date.now() + 46_000);
    expect(s.state).toBe('retrying');
    vi.advanceTimersByTime(1_500);
    expect(FakeSocket.all.length).toBe(2);
    s.stop();
    vi.advanceTimersByTime(120_000);
    expect(FakeSocket.all.length).toBe(2);
    expect(s.state).toBe('off');
  });

  it('unsubscribes from a pool that is no longer needed', () => {
    s.watch([PUMP_MINT_AUTHORITY]);
    expect(last().sent[last().sent.length - 1]).toMatchObject({ method: 'logsUnsubscribe', params: [102] });
  });
});

describe('RPC and service failures', () => {
  const sleep = clock.sleep;
  let waits: number[];
  beforeEach(() => { waits = []; clock.sleep = async (ms) => { waits.push(ms); }; });
  afterEach(() => { clock.sleep = sleep; });
  const reply = (status: number, body: unknown, headers = {}) => new Response(JSON.stringify(body), { status, headers });
  const ok = (result: unknown) => reply(200, { result });

  it('repeats a read after a cut or a 429, as long as the server asks', async () => {
    const answers = [() => { throw new TypeError('network'); }, () => reply(429, {}, { 'retry-after': '2' }), () => ok(42)];
    expect(await new SolanaRPC('https://a', async () => answers.shift()!()).slot()).toBe(42);
    expect(waits[1]).toBe(2_000);
  });

  it('moves on to the backup RPC', async () => {
    const seen: string[] = [];
    const rpc = new SolanaRPC(['https://a', 'https://b'], async (url) => { seen.push(url); return url.includes('a') ? reply(503, {}) : ok(7); });
    expect(await rpc.slot()).toBe(7);
    expect(seen).toEqual(['https://a', 'https://a', 'https://b']);
  });

  it('gives up with an error that never shows the address or its key', async () => {
    const rpc = new SolanaRPC(['https://a/?api-key=SECRET'], async () => reply(500, { error: 'down' }));
    const e = await rpc.slot().catch((x) => x as Error);
    expect(e).toBeInstanceOf(HttpError);
    expect((e as Error).message).not.toContain('SECRET');
  });

  it('a send refused for too many requests goes again, the same signed transaction; a long ban is reported at once', async () => {
    const bodies: string[] = [];
    const busy = (after: string) => new Response('{}', { status: 429, headers: { 'retry-after': after } });
    const f = async (_: string, i?: RequestInit) => { bodies.push(String(i!.body)); return bodies.length < 3 ? busy('0') : ok('SIG'); };
    expect(await new SolanaRPC('https://a', f).sendTransaction('TX')).toBe('SIG');
    expect([bodies.length, new Set(bodies).size]).toEqual([3, 1]);
    let n = 0;
    await expect(new SolanaRPC('https://a', async () => { n++; return busy('60'); }).sendTransaction('TX')).rejects.toMatchObject({ status: 429 });
    expect(n).toBe(1);
  });

  it('tells a refusal from an unknown outcome when sending', async () => {
    let n = 0;
    await expect(new SolanaRPC('https://a', async () => { n++; return reply(200, { error: { code: -32002, message: 'no' } }); }).sendTransaction('x')).rejects.toBeInstanceOf(RPCError);
    await expect(new SolanaRPC('https://a', async () => { n++; throw new TypeError('cut'); }).sendTransaction('x')).rejects.toMatchObject({ status: 0 });
    expect(n).toBe(2); // sending is never repeated blindly
  });

  it('keeps background reads out of the way of orders', () => {
    const g = new RateGate(5, 10_000, 2);
    expect([g.tryTake(0), g.tryTake(1), g.tryTake(2), g.tryTake(10_002)]).toEqual([true, true, false, true]);
  });
});

describe('security sources', () => {
  it('reads Jupiter: a missing flag means the authority is active', () => {
    const j = { id: 'M', dev: 'D', holderCount: 10, audit: { mintAuthorityDisabled: true, topHoldersPercentage: 22 } };
    expect(factsFromJupiter(j, NOW)).toMatchObject({ mintAuthorityRevoked: true, freezeAuthorityRevoked: false, topHoldersPercent: 22, devPercent: 0 });
    expect(factsFromJupiter({ id: 'M' }, NOW).mintAuthorityRevoked).toBeUndefined();
  });

  it('reads RugCheck: pools are not holders, the main pool decides, known ruggers are flagged', () => {
    const f = factsFromRugCheck({
      mint: 'M', creator: 'D', rugged: false, totalHolders: 50, token: { mintAuthority: null, freezeAuthority: 'F', supply: 1000, decimals: 0 }, token_extensions: { permanentDelegate: { delegate: 'BAD' } },
      topHolders: [{ address: 'x', owner: 'AMM', pct: 60 }, { address: 'y', owner: 'W1', pct: 12, insider: true }, { address: 'z', owner: 'W2', pct: 5 }], knownAccounts: { AMM: { type: 'AMM' } },
      markets: [{ lp: { lpLockedPct: 100, quoteUSD: 10 } }, { lp: { lpLockedPct: 0, quoteUSD: 9_000 } }],
      risks: [{ name: 'Creator history of rugged tokens' }], insiderNetworks: [{ tokenAmount: 300 }], graphInsidersDetected: 7,
    }, NOW);
    expect(f).toMatchObject({ mintAuthorityRevoked: true, freezeAuthorityRevoked: false, topHolderPercent: 12, topHoldersPercent: 17, lpLockedPercent: 0, devRugged: true, insiderPercent: 30, insiderWallets: 7 });
    expect(f.traps).toEqual(['le créateur peut reprendre vos tokens']);
  });

  it('reads dangerous token rules from the chain', () => {
    expect(mintTraps([{ extension: 'transferFeeConfig', state: { newerTransferFee: { transferFeeBasisPoints: 1000 } } }, { extension: 'metadataPointer' }])).toEqual({ traps: [], transferFeePercent: 10 });
    expect(mintTraps([{ extension: 'pausableConfig', state: { authority: 'A' } }, { extension: 'nonTransferable' }]).traps.length).toBe(2);
  });

  it('an active authority seen on the chain is not hidden by a weaker source', () => {
    const chain = { checkedAt: 1, sources: ['rpc' as const], freezeAuthorityRevoked: false };
    expect(mergeFacts(chain, factsFromJupiter({ id: 'M', audit: { freezeAuthorityDisabled: true } }, 2)).freezeAuthorityRevoked).toBe(false);
  });

  it('a failing source is reported, stays unknown and is not hammered', async () => {
    let calls = 0;
    const fail = async () => { calls++; throw new HttpError(500, 'HTTP 500 : panne'); };
    const s = new SecurityService({ lookup: fail, recent: fail, trending: fail } as never, { report: fail } as never, new RateGate(5, 10_000, 2));
    const mint = 'C9VuAHASjyagP4bdSdLV8z2XsuHYLo1qiamYwAnEpump';
    for (let i = 0; i < 4; i++) { s.tick(Date.now() + i, [mint]); if (s.dueDeep(mint, Date.now())) await s.deep(mint).catch(() => {}); await new Promise((r) => setTimeout(r, 1)); }
    expect(s.health.jupiter).toMatchObject({ ok: false, error: 'HTTP 500 : panne' });
    expect(s.health.rugcheck.ok).toBe(false);
    expect(s.get(mint)).toBeUndefined();
    expect(s.isFresh(mint, Date.now())).toBe(false);
    expect(calls).toBeLessThanOrEqual(3);
  });
});
