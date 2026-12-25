import { base58, base64 } from '@scure/base';
import { WSOL_MINT } from '../src/data/dexscreener';
import { SolanaKeypair } from '../src/wallet/keypair';
import real from './real-events.json';

/**
 * A small Solana for load tests: same services, same request limits, and the answer times measured on the real ones
 * (Dec 2026, warm connection). Launch events are real captured ones with the addresses replaced.
 */
export const PUMP_AMM = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
export const MIGRATION = '39azUYFWPz3VHgKCf3VChUwbpURdCHRxjWVowf5jUJjg';
export const RPC_URL = 'https://rpc.test/?api-key=k';

export interface Coin {
  mint: string; pool: string; dev: string; lpMint: string; baseVault: string; symbol: string;
  liquidityUSD: number; priceSOL: number; lpLocked: number; mintAuthority: string | null; topHolder: number; devPercent: number; launchedAt: number;
  /** Not listed by the market sites yet. */
  hidden?: boolean;
  /** What the market site shows, when it is behind the pool. */
  shownPriceSOL?: number;
  /** Another kind of pool: its trades are not readable. */
  dexId?: string;
}

let seed = 1;
export const key = () => {
  const b = new Uint8Array(32);
  for (let i = 0; i < 32; i++) b[i] = (seed = (seed * 48271) % 2147483647) & 255;
  return base58.encode(b);
};

export class World {
  latency: Record<string, number> = { dex: 57, jupiter: 55, keyed: 55, rugcheck: 115, rpc: 40 };
  /** From the arrival of a transaction to its confirmation. */
  confirmMs = 800;
  wallet?: { address: string; publicKey: Uint8Array; lamports: number; units: Map<string, number> };
  /** Every transaction received. */
  sent: string[] = [];
  private quotes = new Map<number, { mint: string; buy: boolean; inAmount: number; out: number }>();
  private landed = new Map<string, { lamports: number; units: number; mint: string }>();
  /** Requests allowed per window, as announced by the services. */
  limits: Record<string, [number, number]> = { dex: [300, 60_000], jupiter: [5, 10_000], keyed: [60, 60_000], rugcheck: [15, 60_000], rpc: [10, 1_000] };
  down = new Set<string>();
  calls: Record<string, number> = {};
  refused: Record<string, number> = {};
  inFlight = 0;
  maxInFlight = 0;
  coins = new Map<string, Coin>();
  signatures: { signature: string; address: string; logs: string[] }[] = [];
  sockets: FakeSocket[] = [];
  solUSD = 200;
  /** Address of the LP mint of a pool; set by tests whose code derives it. */
  lpMintOf: (pool: string) => string = () => key();
  private stamps: Record<string, number[]> = {};
  private n = 0;

  constructor() {
    seed = 1;
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const world = this;
    this.WebSocket = class extends FakeSocket { constructor(url: string) { super(url, world); } };
  }

  WebSocket: new (url: string) => FakeSocket;

  coin(o: Partial<Coin> = {}): Coin {
    const pool = key();
    const c: Coin = { mint: key(), pool, dev: key(), lpMint: this.lpMintOf(pool), baseVault: key(), symbol: `T${++this.n}`, liquidityUSD: 30_000, priceSOL: 1e-6, lpLocked: 100, mintAuthority: null, topHolder: 3, devPercent: 0, launchedAt: Date.now(), ...o };
    this.coins.set(c.mint, c);
    return c;
  }

  /** The migration transaction as every subscriber sees it. */
  launch(o: Partial<Coin> = {}, send = true): Coin {
    const c = this.coin(o);
    const b = base64.decode(real.find((e) => e.kind === 'pool')!.data);
    const at = new DataView(b.buffer);
    at.setBigInt64(8, BigInt(Math.floor(Date.now() / 1000)), true);
    b.set(base58.decode(c.mint), 50);
    at.setBigUint64(50 + 64 + 2 + 8, BigInt(Math.round((c.liquidityUSD / 2 / this.solUSD) * 1e9)), true);
    b.set(base58.decode(c.pool), 50 + 64 + 2 + 8 + 8 + 41);
    this.emit(MIGRATION, b, `launch-${c.mint}`, send);
    return c;
  }

  /** The ordinary life of the pools: `run` until the returned function is called. */
  live(everyMs: number) {
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const next = (c: Coin) => { const t = setTimeout(() => { timers.delete(t); if (this.watched(c)) this.trade(c, Math.random() < 0.6 ? 'buy' : 'sell', 0.001); next(c); }, everyMs * 2 * Math.random()); timers.add(t); };
    const known = new Set<Coin>();
    const look = setInterval(() => { for (const c of this.coins.values()) if (!known.has(c)) { known.add(c); next(c); } }, 20);
    return () => { clearInterval(look); for (const t of timers) clearTimeout(t); };
  }

  /** One trade in the pool of a coin, moving its price as the pool would. */
  trade(c: Coin, side: 'buy' | 'sell', sol: number, wallet = key()) {
    const quote = c.liquidityUSD / 2 / this.solUSD;
    const tokens = quote / c.priceSOL;
    const out = side === 'buy' ? tokens - (tokens * quote) / (quote + sol) : (tokens * quote) / (quote - sol) - tokens;
    const b = new Uint8Array(8 + 27 * 8 + 32 * 7);
    b.set(side === 'buy' ? [103, 244, 82, 31, 44, 245, 119, 119] : [62, 47, 55, 10, 165, 3, 220, 42]);
    const at = new DataView(b.buffer);
    at.setBigInt64(8, BigInt(Math.floor(Date.now() / 1000)), true);
    const put = (i: number, v: number) => at.setBigUint64(8 + i * 8, BigInt(Math.round(v)), true);
    put(1, out * 1e6); put(5, tokens * 1e6); put(6, quote * 1e9); put(7, sol * 1e9);
    [c.pool, wallet, key(), key(), key(), key(), c.dev].forEach((k, i) => b.set(base58.decode(k), 8 + 14 * 8 + i * 32));
    const q = side === 'buy' ? quote + sol : quote - sol;
    c.priceSOL = q / (side === 'buy' ? tokens - out : tokens + out);
    c.liquidityUSD = q * 2 * this.solUSD;
    this.emit(c.pool, b, `trade-${++this.n}`);
  }

  emit(address: string, data: Uint8Array, signature: string, send = true) {
    const logs = [`Program ${PUMP_AMM} invoke [1]`, `Program data: ${base64.encode(data)}`, `Program ${PUMP_AMM} success`];
    this.signatures.unshift({ signature, address, logs });
    if (send) for (const s of this.sockets) s.deliver(address, signature, logs);
  }

  fetch = async (url: string, init?: RequestInit): Promise<Response> => {
    const u = new URL(url);
    const kind = u.hostname.includes('dexscreener') ? 'dex' : u.hostname === 'api.jup.ag' ? 'keyed' : u.hostname.includes('jup.ag') ? 'jupiter' : u.hostname.includes('rugcheck') ? 'rugcheck' : 'rpc';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const name = kind === 'rpc' ? `rpc:${body.method}` : kind;
    this.calls[name] = (this.calls[name] ?? 0) + 1;
    this.maxInFlight = Math.max(this.maxInFlight, ++this.inFlight);
    const now = performance.now();
    const [max, windowMs] = this.limits[kind];
    const used = (this.stamps[kind] = (this.stamps[kind] ?? []).filter((t) => now - t < windowMs));
    const over = used.length >= max;
    if (!over) used.push(now);
    else this.refused[kind] = (this.refused[kind] ?? 0) + 1;
    try {
      await new Promise((r) => setTimeout(r, this.latency[kind]));
      if (this.down.has(kind)) throw new TypeError('network');
      if (over) return new Response('{"error":"rate limit"}', { status: 429, headers: { 'retry-after': String(Math.ceil((windowMs - (now - used[0])) / 1000)) } });
      return new Response(JSON.stringify(kind === 'dex' ? this.dex(u) : kind === 'jupiter' || kind === 'keyed' ? this.jupiter(u, body) : kind === 'rugcheck' ? this.rugcheck(u) : this.rpc(body.method, body.params)), { status: 200 });
    } finally {
      this.inFlight--;
    }
  };

  private dex(u: URL) {
    if (u.pathname.includes('token-profiles')) return [];
    const asked = u.pathname.split('/').pop()!.split(',');
    const pair = (base: string, name: string, o: object) => ({ chainId: 'solana', dexId: 'pumpswap', baseToken: { address: base, name, symbol: name }, quoteToken: { address: WSOL_MINT }, volume: { h24: 90_000, m5: 14_000 }, priceChange: { m5: 18, h1: 30, h24: 80 }, txns: { m5: { buys: 90, sells: 40 }, h24: { buys: 900, sells: 500 } }, ...o });
    if (asked[0] === WSOL_MINT) return [{ ...pair(WSOL_MINT, 'SOL', { priceUsd: String(this.solUSD), priceNative: '1', liquidity: { usd: 5e7 } }), quoteToken: { address: 'USDC' } }];
    return asked.flatMap((m) => {
      const c = this.coins.get(m);
      return c && !c.hidden ? [pair(m, c.symbol, { ...(c.dexId && { dexId: c.dexId }), pairAddress: c.pool, priceUsd: String((c.shownPriceSOL ?? c.priceSOL) * this.solUSD), priceNative: String(c.shownPriceSOL ?? c.priceSOL), liquidity: { usd: c.liquidityUSD }, marketCap: c.liquidityUSD * 6, pairCreatedAt: c.launchedAt })] : [];
    });
  }

  private jupiter(u: URL, body?: any) {
    if (u.pathname.endsWith('/quote')) {
      const [from, to, amount] = ['inputMint', 'outputMint', 'amount'].map((k) => u.searchParams.get(k)!);
      const buy = from === WSOL_MINT;
      const c = this.coins.get(buy ? to : from)!;
      const out = Math.floor(buy ? ((Number(amount) / 1e9 / c.priceSOL) * 1e6 * 0.99) : ((Number(amount) / 1e6) * c.priceSOL * 1e9 * 0.99));
      return { inputMint: from, outputMint: to, inAmount: amount, outAmount: String(out), otherAmountThreshold: String(Math.floor(out * 0.97)), slippageBps: 300, priceImpactPct: '0.004' };
    }
    if (u.pathname.endsWith('/swap')) {
      const q = body.quoteResponse;
      const buy = q.inputMint === WSOL_MINT;
      this.quotes.set(++this.n, { mint: buy ? q.outputMint : q.inputMint, buy, inAmount: Number(q.inAmount), out: Number(q.outAmount) });
      const hash = new Uint8Array(32);
      new DataView(hash.buffer).setUint32(0, this.n);
      return { swapTransaction: base64.encode(Uint8Array.from([1, ...new Array(64).fill(0), 0x80, 1, 0, 1, 2, ...this.wallet!.publicKey, ...new Array(32).fill(9), ...hash, 0, 0])), lastValidBlockHeight: 1150 };
    }
    if (!u.pathname.endsWith('/search')) return [];
    return u.searchParams.get('query')!.split(',').flatMap((m) => {
      const c = this.coins.get(m);
      return c ? [{ id: m, name: c.symbol, symbol: c.symbol, dev: c.dev, holderCount: 800, liquidity: c.liquidityUSD, audit: { mintAuthorityDisabled: !c.mintAuthority, freezeAuthorityDisabled: true, topHoldersPercentage: c.topHolder * 4, devMints: 1, devBalancePercentage: c.devPercent }, stats5m: { numTraders: 90 } }] : [];
    });
  }

  private rugcheck(u: URL) {
    const c = this.coins.get(u.pathname.split('/')[3]);
    if (!c) return {};
    return { mint: c.mint, creator: c.dev, creatorBalance: c.devPercent * 1e13, rugged: false, totalHolders: 800, token: { mintAuthority: c.mintAuthority, freezeAuthority: null, supply: 1e15, decimals: 6 }, token_extensions: null, transferFee: { pct: 0 },
      topHolders: [{ address: 'a', owner: 'W1', pct: c.topHolder }, { address: 'b', owner: 'W2', pct: c.topHolder }], markets: [{ pubkey: c.pool, lp: { lpLockedPct: c.lpLocked, quoteUSD: c.liquidityUSD / 2 } }], risks: [], knownAccounts: {} };
  }

  /** A signed transaction arrives: really signed by the wallet, run once, confirmed a little later. */
  private receive(raw: string): string {
    const b = base64.decode(raw);
    const sig = base58.encode(b.slice(1, 65));
    if (!SolanaKeypair.verify(b.slice(1, 65), b.slice(65), this.wallet!.publicKey)) throw new Error('bad signature');
    if (this.sent.includes(sig)) return sig;
    this.sent.push(sig);
    const q = this.quotes.get(new DataView(b.buffer, b.byteOffset + 65 + 5 + 64, 4).getUint32(0))!;
    setTimeout(() => {
      const w = this.wallet!;
      const e = q.buy ? { lamports: -q.inAmount - 2_044_280, units: q.out, mint: q.mint } : { lamports: q.out - 5_000, units: -q.inAmount, mint: q.mint };
      w.lamports += e.lamports;
      w.units.set(q.mint, (w.units.get(q.mint) ?? 0) + e.units);
      this.landed.set(sig, e);
      for (const s of this.sockets) s.land(sig);
    }, this.confirmMs);
    return sig;
  }

  /** Someone is listening to this pool. */
  watched(c: Coin) {
    return this.sockets.some((s) => s.subs.has(c.pool));
  }

  poolAccount(c: Coin) {
    const b = new Uint8Array(301);
    b.set([241, 154, 109, 4, 17, 177, 109, 188]);
    [c.dev, c.mint, WSOL_MINT, c.lpMint, c.baseVault, key()].forEach((k, i) => b.set(base58.decode(k), 11 + i * 32));
    new DataView(b.buffer).setBigUint64(203, 4_193_388_000_000n, true);
    b.set(base58.decode(c.dev), 211);
    return b;
  }

  private rpc(method: string, p: any[]): unknown {
    const parsed = (type: string, info: object) => ({ data: { program: 'spl-token', parsed: { type, info } } });
    const account = (a: string) => {
      for (const c of this.coins.values()) {
        if (a === c.mint) return parsed('mint', { decimals: 6, supply: '1000000000000000', mintAuthority: c.mintAuthority, freezeAuthority: null });
        if (a === c.lpMint) return parsed('mint', { decimals: 9, supply: String(Math.round(4_193_388_000_000 * (1 - c.lpLocked / 100))), mintAuthority: c.pool, freezeAuthority: null });
        if (a === c.pool) return { owner: PUMP_AMM, data: [base64.encode(this.poolAccount(c)), 'base64'] };
      }
      return null;
    };
    const ok = (result: unknown) => ({ jsonrpc: '2.0', id: 1, result });
    switch (method) {
      case 'getSlot': case 'getBlockHeight': return ok(1000);
      case 'getBalance': return ok({ value: this.wallet?.lamports ?? 0 });
      case 'simulateTransaction': return ok({ value: { err: null, logs: [] } });
      case 'sendTransaction': return ok(this.receive(p[0]));
      case 'getSignatureStatuses': return ok({ value: [this.landed.has(p[0][0]) ? { confirmationStatus: 'confirmed', err: null } : null] });
      case 'getAccountInfo': return ok({ value: account(p[0]) });
      case 'getMultipleAccounts': return ok({ value: p[0].map(account) });
      case 'getTokenLargestAccounts': {
        const c = this.coins.get(p[0]);
        return c ? ok({ value: [{ address: c.baseVault, amount: '400000000000000' }, ...Array.from({ length: 19 }, (_, i) => ({ address: `H${i}`, amount: String(Math.round((c.topHolder / (1 + i)) * 1e13)) }))] }) : { error: { code: -32602, message: 'not a token' } };
      }
      case 'getTokenAccountsByOwner': {
        if (p[1].programId) return ok({ value: p[1].programId.startsWith('Tokenkeg') && this.wallet ? [...this.wallet.units].filter(([, u]) => u > 0).map(([mint, u]) => ({ account: { data: { parsed: { info: { mint, tokenAmount: { amount: String(u), decimals: 6 } } } } } })) : [] });
        const c = [...this.coins.values()].find((x) => x.dev === p[0] && x.mint === p[1].mint);
        return ok({ value: c && c.devPercent ? [{ account: { data: { parsed: { info: { mint: c.mint, tokenAmount: { amount: String(c.devPercent * 1e13), decimals: 6 } } } } } }] : [] });
      }
      case 'getSignaturesForAddress': {
        const l = this.signatures.filter((s) => s.address === p[0]);
        const until = l.findIndex((s) => s.signature === p[1]?.until);
        return ok((until < 0 ? l : l.slice(0, until)).slice(0, p[1]?.limit ?? 1000).map((s) => ({ signature: s.signature, err: null, blockTime: Math.floor(Date.now() / 1000) })));
      }
      case 'getTransaction': {
        const mine = this.landed.get(p[0]);
        if (mine) {
          const bal = (n: number) => [{ mint: mine.mint, owner: this.wallet!.address, uiTokenAmount: { amount: String(n) } }];
          const base = 1e15;
          return ok({ meta: { err: null, preBalances: [base], postBalances: [base + mine.lamports], preTokenBalances: bal(base), postTokenBalances: bal(base + mine.units) }, transaction: { message: { accountKeys: [{ pubkey: this.wallet!.address }] } } });
        }
        const t = this.signatures.find((s) => s.signature === p[0]);
        // Solana also carries version 1 transactions, given only to those who accept them.
        if (t && !(p[1]?.maxSupportedTransactionVersion >= 1)) return { jsonrpc: '2.0', id: 1, error: { code: -32015, message: 'Transaction version (1) is not supported by the requesting client.' } };
        return ok(t ? { blockTime: Math.floor(Date.now() / 1000), meta: { err: null, logMessages: t.logs } } : null);
      }
      default: return { error: { code: -32601, message: method } };
    }
  }
}

/** Waits until `check` is true, at most `ms`. Returns whether it became true. */
export async function until(check: () => boolean, ms: number): Promise<boolean> {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    if (check()) return true;
    await new Promise((r) => setTimeout(r, 5));
  }
  return check();
}

export class FakeSocket {
  readyState = 0;
  subs = new Map<string, number>();
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  constructor(public url: string, private world: World) {
    world.sockets.push(this);
    setTimeout(() => { this.readyState = 1; this.onopen?.(); }, world.latency.rpc);
  }
  send(raw: string) {
    const m = JSON.parse(raw);
    if (m.method === 'signatureSubscribe') this.waiting.set(m.params[0], m.id + 1000);
    if (m.method === 'logsUnsubscribe') for (const [a, s] of this.subs) if (s === m.params[0]) this.subs.delete(a);
    setTimeout(() => {
      if (m.method === 'logsSubscribe') this.subs.set(m.params[0].mentions[0], m.id + 1000); // no event before the answer
      this.onmessage?.({ data: JSON.stringify({ id: m.id, result: m.method === 'logsUnsubscribe' ? true : m.id + 1000 }) });
    }, 5);
  }
  private waiting = new Map<string, number>();
  land(signature: string) {
    const sub = this.waiting.get(signature);
    if (sub !== undefined) this.onmessage?.({ data: JSON.stringify({ method: 'signatureNotification', params: { subscription: sub, result: { value: { err: null } } } }) });
  }
  deliver(address: string, signature: string, logs: string[]) {
    const sub = this.subs.get(address);
    if (sub !== undefined) this.onmessage?.({ data: JSON.stringify({ method: 'logsNotification', params: { subscription: sub, result: { value: { signature, err: null, logs } } } }) });
  }
  close() { this.readyState = 3; this.world.sockets = this.world.sockets.filter((s) => s !== this); }
  cut() { const f = this.onclose; this.close(); f?.(); }
}
