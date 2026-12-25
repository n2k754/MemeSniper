import { base58, base64 } from '@scure/base';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LiveService, type Halt, type PendingOrder } from '../src/app/live';
import { defaultSettings, type LiveSettings } from '../src/core/settings';
import type { LedgerData } from '../src/core/ledger';
import { WSOL_MINT } from '../src/data/dexscreener';
import { clock } from '../src/wallet/http';
import { parseQuote } from '../src/wallet/jupiter';
import { SolanaKeypair } from '../src/wallet/keypair';
import { RPCError, SolanaRPC } from '../src/wallet/rpc';
import { sealKeypair, type VaultBlob } from '../src/wallet/vault';
import { token } from './fixtures';

const MINT = '7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr';
const kp = new SolanaKeypair(new Uint8Array(32).fill(7));
const T = () => token('TEST', { address: MINT, source: 'dexscreener', priceSOL: 1e-6 });
let vault: VaultBlob;

/** A tiny Solana: 1 SOL, one token at 0.000001 SOL, orders apply when they land. */
class Chain {
  lamports = 1_000_000_000n;
  units = 0n;
  height = 1_000;
  sent: string[] = [];
  landed = new Map<string, 'ok' | 'failed'>();
  simulated = 0;
  calls: string[] = [];
  /** What happens to a sent transaction. */
  mode: 'ok' | 'failed' | 'silent' | 'cut-but-lands' | 'refused' = 'ok';
  simError?: string;
  down = false;
  roundTrip = 0.98;
  impact = '0.004';
  mint: Record<string, unknown> = { decimals: 6, mintAuthority: null, freezeAuthority: null };
  onSimulate = () => {};
  private quote!: ReturnType<typeof parseQuote>;
  private nonce = 0;
  private effects = new Map<string, { lamports: bigint; units: bigint }>();

  apply(sig: string) {
    if (this.landed.has(sig)) return; // the same transaction can never run twice
    this.landed.set(sig, 'ok');
    const q = this.quote;
    const e = q.inputMint === WSOL_MINT ? { lamports: -q.inAmount - 2_044_280n, units: q.outAmount } : { lamports: q.outAmount - 5_000n, units: -q.inAmount };
    this.lamports += e.lamports;
    this.units += e.units;
    this.effects.set(sig, e);
  }

  fetch = async (_url: string, init?: RequestInit) => {
    const { method, params } = JSON.parse(String(init!.body));
    this.calls.push(method);
    if (this.down) throw new TypeError('network');
    const r = await this.rpc(method, params);
    return new Response(JSON.stringify(r instanceof RPCError ? { error: { code: r.code, message: r.message } } : { result: r }), { status: 200 });
  };

  private rpc(method: string, p: any[]): unknown {
    switch (method) {
      case 'getBalance': return { value: Number(this.lamports) };
      case 'getTokenAccountsByOwner':
        return { value: p[1].programId.startsWith('Tokenkeg') && this.units > 0n ? [{ account: { data: { parsed: { info: { mint: MINT, tokenAmount: { amount: String(this.units), decimals: 6 } } } } } }] : [] };
      case 'getAccountInfo': return { value: { data: { parsed: { type: 'mint', info: this.mint } } } };
      case 'simulateTransaction': this.simulated++; this.onSimulate(); return { value: { err: this.simError ? { InstructionError: [0, this.simError] } : null, logs: [] } };
      case 'getBlockHeight': return this.height;
      case 'sendTransaction': {
        const b = base64.decode(p[0]);
        const sig = base58.encode(b.slice(1, 65));
        expect(SolanaKeypair.verify(b.slice(1, 65), b.slice(65), kp.publicKey)).toBe(true);
        this.sent.push(sig);
        if (this.mode === 'refused') return new RPCError(-32002, 'preflight');
        if (this.mode === 'failed') this.landed.set(sig, 'failed');
        if (this.mode === 'ok' || this.mode === 'cut-but-lands') this.apply(sig);
        if (this.mode === 'cut-but-lands') throw new TypeError('network');
        return sig;
      }
      case 'getSignatureStatuses': {
        const s = this.landed.get(p[0][0]);
        return { value: [s ? { confirmationStatus: 'confirmed', err: s === 'failed' ? { Custom: 1 } : null } : null] };
      }
      case 'getTransaction': {
        const e = this.effects.get(p[0]);
        const bal = (n: bigint) => [{ mint: MINT, owner: kp.address, uiTokenAmount: { amount: String(n) } }];
        return e ? { meta: { err: null, preBalances: [10_000_000_000], postBalances: [10_000_000_000 + Number(e.lamports)], preTokenBalances: bal(this.units - e.units), postTokenBalances: bal(this.units) },
          transaction: { message: { accountKeys: [{ pubkey: kp.address }] } } } : null;
      }
      default: return new RPCError(-32601, method);
    }
  }

  jupiter = {
    quote: async (inputMint: string, outputMint: string, amount: bigint, slippageBps: number) => {
      const out = inputMint === WSOL_MINT ? amount * 1000n : (amount * BigInt(Math.round(this.roundTrip * 1000))) / 1_000_000n;
      return parseQuote({ inputMint, outputMint, inAmount: String(amount), outAmount: String(out), otherAmountThreshold: String(out * 97n / 100n), slippageBps, priceImpactPct: this.impact, swapMode: 'ExactIn', routePlan: [] });
    },
    swapTransaction: async (q: ReturnType<typeof parseQuote>) => {
      this.quote = q;
      const bytes = [1, ...new Array(64).fill(0), 0x80, 1, 0, 1, 2, ...kp.publicKey, ...new Array(32).fill(9), ...new Array(32).fill(++this.nonce), 0, 0];
      return { base64: base64.encode(Uint8Array.from(bytes)), lastValidBlockHeight: this.height + 150 };
    },
  };
}

let chain: Chain;
let settings: LiveSettings;
let disk: { ledger?: LedgerData; pending?: PendingOrder[]; halt?: Halt };
const app = async (unlock = true) => {
  const l = new LiveService(() => settings, (ledger) => { disk.ledger = structuredClone(ledger); }, () => {}, { ...structuredClone(disk), vault },
    (pending, halt) => { disk.pending = structuredClone(pending); disk.halt = halt; }, { rpc: (u) => new SolanaRPC(u, chain.fetch), jupiter: () => chain.jupiter as never });
  if (unlock) await l.unlock('password-123');
  return l;
};
const buy = async (l: LiveService, bot = true, sol = 0.05) => l.execute(await l.prepareBuy(T(), sol, bot, 12), 'strategyEntry', 'entry:' + MINT);
const real = { ...clock };

beforeEach(async () => {
  vault ??= await sealKeypair(kp, 'password-123');
  chain = new Chain();
  disk = {};
  settings = { ...defaultSettings.live, isEnabled: true, riskAcknowledged: true, allowBot: true, rpcURL: 'https://rpc.example' };
  let t = Date.now();
  clock.now = () => t;
  clock.sleep = async (ms) => { t += ms; };
});
afterEach(() => { Object.assign(clock, real); });

describe('real orders', () => {
  it('simulates, sends once, books what the chain measured', async () => {
    const l = await app();
    const t = await buy(l);
    expect(chain).toMatchObject({ simulated: 1 });
    expect(chain.sent.length).toBe(1);
    expect(t).toMatchObject({ quantity: 50_000, grossSOL: 0.05, txSignature: chain.sent[0] });
    expect(t.feeSOL).toBeCloseTo(0.00204428, 9);
    expect(l.pending).toEqual([]);
    const p = l.ledger.openPositions[0];
    await l.execute(await l.prepareSell(p, 1, 1e-6, true), 'takeProfit');
    expect(p.status).toBe('closed');
    expect(chain.units).toBe(0n);
  });

  it('sends nothing when the simulation fails', async () => {
    chain.simError = 'SlippageToleranceExceeded';
    const l = await app();
    await expect(buy(l)).rejects.toThrow(/simulation/);
    expect(chain.sent).toEqual([]);
    expect(l.pending).toEqual([]);
    expect(l.failures).toBe(1);
  });

  it.each<[string, Partial<LiveSettings>, RegExp]>([
    ['live trading is off', { isEnabled: false }, /désactivé/],
    ['the bot has no permission', { allowBot: false }, /pas autorisé/],
    ['the amount is above the cap', { maxTradeSOL: 0.01 }, /plafond/],
    ['the daily cap is reached', { maxDailySpendSOL: 0.01 }, /plafond/],
  ])('refuses at signing time when %s, even with a ready order', async (_n, change, why) => {
    const l = await app();
    const order = await l.prepareBuy(T(), 0.05, true);
    Object.assign(settings, change);
    await expect(l.execute(order, 'strategyEntry')).rejects.toThrow(why);
    expect(chain.sent).toEqual([]);
  });

  it('refuses a locked wallet', async () => {
    const l = await app(false);
    await expect(buy(l)).rejects.toThrow(/verrouillé/);
    expect(chain.sent).toEqual([]);
  });

  it('refuses a bot purchase the chain says is dangerous, or that cannot be sold back', async () => {
    const l = await app();
    chain.mint = { decimals: 6, mintAuthority: null, freezeAuthority: 'F' };
    await expect(buy(l)).rejects.toThrow(/freeze authority/);
    chain.mint = { decimals: 6, mintAuthority: null, freezeAuthority: null, extensions: [{ extension: 'permanentDelegate', state: { delegate: 'D' } }] };
    await expect(buy(l)).rejects.toThrow(/reprendre vos tokens/);
    chain.mint = { decimals: 6, mintAuthority: null, freezeAuthority: null };
    chain.roundTrip = 0.5;
    await expect(buy(l)).rejects.toThrow(/perdre 50 %/);
    expect(chain.sent).toEqual([]);
  });
});

describe('an exit or a purchase is never assumed', () => {
  it('a sale that fails on chain leaves the position open', async () => {
    const l = await app();
    await buy(l);
    chain.mode = 'failed';
    const p = l.ledger.openPositions[0];
    await expect(l.execute(await l.prepareSell(p, 1, 1e-6, true), 'stopLoss')).rejects.toThrow(/échouée on-chain/);
    expect(p).toMatchObject({ status: 'open', quantity: 50_000 });
    expect(l.pending).toEqual([]);
  });

  it('no answer: the position stays open, the token is locked, nothing is sent twice, then the chain decides', async () => {
    const l = await app();
    await buy(l);
    chain.mode = 'silent';
    const p = l.ledger.openPositions[0];
    await expect(l.execute(await l.prepareSell(p, 1, 1e-6, true), 'stopLoss')).rejects.toThrow(/Pas encore confirmée/);
    expect(p.status).toBe('open');
    expect(new Set(chain.sent).size).toBe(2); // resent, but always the very same transaction
    await expect(l.prepareSell(p, 1, 1e-6, true)).rejects.toThrow(/attend encore/);
    await expect(l.prepareBuy(T(), 0.05, true)).rejects.toThrow(/attend encore/);
    chain.apply(chain.sent[chain.sent.length - 1]);
    const [r] = await l.reconcile(Date.now() + 10_000);
    expect(r).toMatchObject({ outcome: 'confirmed' });
    expect(p.status).toBe('closed');
    expect(l.pending).toEqual([]);
  });

  it('survives the app being closed between sending and the answer', async () => {
    chain.mode = 'silent';
    await expect(buy(await app())).rejects.toThrow();
    expect(disk.pending?.length).toBe(1);
    chain.apply(chain.sent[0]);
    const next = await app(false);
    expect(next.pendingFor(MINT)).toBeDefined();
    expect((await next.reconcile(Date.now() + 10_000))[0].outcome).toBe('confirmed');
    expect(next.ledger.openPositions[0]).toMatchObject({ quantity: 50_000 });
    expect(next.ledger.processed.has('entry:' + MINT)).toBe(true);
    expect(disk.pending).toEqual([]);
  });

  it('a cut while sending is not taken for a failure', async () => {
    chain.mode = 'cut-but-lands';
    const l = await app();
    await buy(l);
    expect(l.ledger.openPositions.length).toBe(1);
  });

  it('frees the token only once the transaction can no longer land', async () => {
    chain.mode = 'silent';
    const l = await app();
    await expect(buy(l)).rejects.toThrow();
    const later = Date.now() + 90_000;
    expect(await l.reconcile(later)).toEqual([]);
    chain.height += 200;
    chain.down = true;
    expect(await l.reconcile(later + 5_000)).toEqual([]); // RPC down: still locked
    chain.down = false;
    expect((await l.reconcile(later + 10_000))[0].outcome).toBe('expired');
    expect(l.ledger.positions).toEqual([]);
    expect(l.pendingFor(MINT)).toBeUndefined();
  });

  it('a clear refusal by the node frees the token at once', async () => {
    chain.mode = 'refused';
    const l = await app();
    await expect(buy(l)).rejects.toThrow(/RPC -32002/);
    expect(l.pending).toEqual([]);
  });

  it('two orders at the same time: the second is refused', async () => {
    const l = await app();
    const a = await l.prepareBuy(T(), 0.05, true);
    const b = await l.prepareBuy(T(), 0.05, true);
    const r = await Promise.allSettled([l.execute(a, 'strategyEntry'), l.execute(b, 'strategyEntry')]);
    expect(r.map((x) => x.status)).toEqual(['fulfilled', 'rejected']);
    expect(chain.sent.length).toBe(1);
  });
});

describe('emergency stop with real money', () => {
  it('blocks purchases and bot sales, still lets the user sell, survives a restart', async () => {
    const l = await app();
    await buy(l);
    const ready = await l.prepareBuy(T(), 0.05, false);
    l.setHalt({ at: 1, reason: 'test' });
    const again = await app();
    expect(again.halt?.reason).toBe('test');
    for (const x of [l, again]) {
      await expect(x.prepareBuy(T(), 0.05, false)).rejects.toThrow(/Arrêt/);
      await expect(x.execute(ready, 'manual')).rejects.toThrow(/Arrêt/);
      await expect(x.execute(await x.prepareSell(x.ledger.openPositions[0], 1, 1e-6, true), 'stopLoss')).rejects.toThrow(/Arrêt/);
    }
    expect(chain.sent.length).toBe(1);
    await again.execute(await again.prepareSell(again.ledger.openPositions[0], 1, 1e-6, false, 'emergency'), 'emergency');
    expect(chain.units).toBe(0n);
  });

  it('stops an order already being prepared, before it is sent', async () => {
    const l = await app();
    const order = await l.prepareBuy(T(), 0.05, true);
    chain.onSimulate = () => l.setHalt({ at: 1, reason: 'test' });
    await expect(l.execute(order, 'strategyEntry')).rejects.toThrow(/Arrêt/);
    expect(chain.sent).toEqual([]);
  });

  it('an emergency sale is not refused because the pool is collapsing', async () => {
    const l = await app();
    await buy(l);
    chain.impact = '0.80';
    const p = l.ledger.openPositions[0];
    await expect(l.prepareSell(p, 1, 1e-6, true)).rejects.toThrow(/[Ii]mpact/);
    const order = await l.prepareSell(p, 1, 1e-6, true, 'emergency');
    expect(order.quote.slippageBps).toBeGreaterThanOrEqual(2_000);
    await l.execute(order, 'emergency');
    expect(p.status).toBe('closed');
  });
});
