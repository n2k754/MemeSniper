import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { base58, base64 } from '@scure/base';
import type { SecurityFacts } from '../core/types';
import { HttpError, RateGate } from '../wallet/http';
import { mintTraps, type SolanaRPC } from '../wallet/rpc';
import { PUMP_AMM_PROGRAM } from './chainEvents';
import { WSOL_MINT } from './dexscreener';
import { Batcher } from './workers';

const text = (s: string) => new TextEncoder().encode(s);
const AMM = base58.decode(PUMP_AMM_PROGRAM);
const lpMints = new Map<string, string>();

/** Address of the mint of the liquidity shares of a PumpSwap pool, computed here instead of asked. */
export function lpMintOf(pool: string): string {
  const known = lpMints.get(pool);
  if (known) return known;
  const seed = [...text('pool_lp_mint'), ...base58.decode(pool)];
  for (let bump = 255; bump >= 0; bump--) {
    const h = sha256(Uint8Array.from([...seed, bump, ...AMM, ...text('ProgramDerivedAddress')]));
    try {
      ed25519.Point.fromBytes(h); // a real public key: not a program address
    } catch {
      const a = base58.encode(h);
      if (lpMints.size > 2_000) lpMints.clear();
      lpMints.set(pool, a);
      return a;
    }
  }
  throw new Error('adresse introuvable');
}

const POOL_MARK = [241, 154, 109, 4, 17, 177, 109, 188];

export interface PumpPool {
  baseMint: string;
  quoteMint: string;
  lpMint: string;
  baseVault: string;
  /** Shares ever issued and not redeemed, burned ones included. */
  lpSupply: bigint;
  creator?: string;
}

/** Layout from github.com/pump-fun/pump-public-docs, idl/pump_amm.json. */
export function parsePool(b: Uint8Array): PumpPool | undefined {
  if (b.length < 211 || POOL_MARK.some((x, i) => b[i] !== x)) return undefined;
  const key = (i: number) => base58.encode(b.slice(i, i + 32));
  const creator = b.length >= 243 ? key(211) : undefined;
  return {
    baseMint: key(43), quoteMint: key(75), lpMint: key(107), baseVault: key(139),
    lpSupply: new DataView(b.buffer, b.byteOffset).getBigUint64(203, true), creator: creator === '1'.repeat(32) ? undefined : creator,
  };
}

/** Shares missing from circulation were burned: nobody can take that part of the pool out. */
export const lockedPercent = (issued: bigint, circulating: bigint) =>
  issued > 0n ? Math.min(100, Math.max(0, (1 - Number(circulating) / Number(issued)) * 100)) : undefined;

export interface AccountInfo {
  owner?: string;
  data?: { parsed?: { type?: string; info?: Record<string, unknown> } } | [string, string];
}

type MintInfoRaw = { decimals: number; supply: string; mintAuthority: string | null; freezeAuthority: string | null; extensions?: { extension: string; state?: Record<string, unknown> }[] };

const mintOf = (a: AccountInfo | null | undefined) => {
  const p = a?.data && !Array.isArray(a.data) ? a.data.parsed : undefined;
  return p?.type === 'mint' ? (p.info as unknown as MintInfoRaw) : undefined;
};

/**
 * The essential checks read directly on the chain, for the price of a few requests: accounts of up to a hundred
 * tokens fit in one. Used only with the user's own RPC.
 */
export class ChainChecks {
  /** Leaves room for orders under the ten requests per second of a free plan. */
  private gate: RateGate;
  private accounts: Batcher<string, AccountInfo>;

  constructor(private rpc: () => SolanaRPC, perSecond: () => number, private onAnswer: (ms: number) => void = () => {}) {
    // A little more than a second: requests do not all take the same time to arrive.
    this.gate = new RateGate(perSecond, 1_100);
    this.accounts = new Batcher(async (keys) => {
      const r = await this.timed((x) => x.accounts(keys));
      return new Map(keys.flatMap((k, i) => (r[i] ? [[k, r[i]!] as const] : [])));
    }, 100, () => this.gate.take(true)); // the first check of every token: goes before the others
  }

  /** Rules of the token, lock of its liquidity. One shared request. */
  async essentials(mint: string, pool?: string): Promise<{ facts: SecurityFacts; pool?: PumpPool }> {
    const lp = pool ? lpMintOf(pool) : undefined;
    const [m, p, l] = await Promise.all([this.accounts.get(mint), pool ? this.accounts.get(pool) : undefined, lp ? this.accounts.get(lp) : undefined]);
    const info = mintOf(m);
    if (!info) throw new Error("ce token n'est pas encore visible sur la blockchain");
    const { traps, transferFeePercent } = mintTraps(info.extensions ?? []);
    const facts: SecurityFacts = {
      checkedAt: Date.now(), chainAt: Date.now(), sources: ['rpc'], mintAuthorityRevoked: !info.mintAuthority, freezeAuthorityRevoked: !info.freezeAuthority, traps, transferFeePercent,
      decimals: info.decimals, supply: Number(info.supply) / 10 ** info.decimals,
    };
    const parsed = p?.owner === PUMP_AMM_PROGRAM && Array.isArray(p.data) ? parsePool(base64.decode(p.data[0])) : undefined;
    if (!parsed || parsed.baseMint !== mint || parsed.quoteMint !== WSOL_MINT || parsed.lpMint !== lp) return { facts };
    const shares = mintOf(l);
    if (shares) facts.lpLockedPercent = lockedPercent(parsed.lpSupply, BigInt(shares.supply));
    if (parsed.creator) facts.devAddress = parsed.creator;
    return { facts, pool: parsed };
  }

  /** Same as the public methods, timed, and counted against the allowance. */
  private async ask<T>(run: (rpc: SolanaRPC) => Promise<T>): Promise<T> {
    await this.gate.take();
    return this.timed(run);
  }

  private async timed<T>(run: (rpc: SolanaRPC) => Promise<T>): Promise<T> {
    const t = Date.now();
    const r = await run(this.rpc()).catch((e) => {
      if (e instanceof HttpError && e.status === 429) this.gate.pushBack(e.retryAfterMs ?? 1_000);
      throw e;
    });
    this.onAnswer(Date.now() - t);
    return r;
  }

  /**
   * Rules and liquidity lock first (one request for up to a hundred accounts), then holders and developer side by
   * side. `found` receives each result as soon as it is there and answers whether the rest is still useful.
   */
  async all(mint: string, pool: string | undefined, dev: string | undefined, found: (f: SecurityFacts) => boolean): Promise<void> {
    const b = await this.essentials(mint, pool);
    if (!found(b.facts) || !b.facts.supply) return;
    const part = (f: Partial<SecurityFacts>): SecurityFacts => ({ checkedAt: Date.now(), sources: ['rpc'], ...f });
    const share = (units: bigint | string, f: SecurityFacts) => (Number(units) / 10 ** f.decimals! / f.supply!) * 100;
    const holders = this.ask((r) => r.largestAccounts(mint)).then((list) => {
      const l = list.filter((a) => a.address !== b.pool?.baseVault).map((a) => share(a.amount, b.facts)).sort((x, y) => y - x);
      // Without the pool's own account, its reserve would pass for a giant holder.
      if (b.pool) found(part({ topHolderPercent: l[0] ?? 0, topHoldersPercent: l.slice(0, 10).reduce((s, x) => s + x, 0) }));
    });
    const owner = dev ?? b.facts.devAddress;
    const developer = owner ? this.ask((r) => r.tokenAmount(owner, mint)).then((held) => { found(part({ devAddress: owner, devPercent: share(held, b.facts) })); }) : undefined;
    const results = await Promise.allSettled([holders, developer]);
    const bad = results.find((r) => r.status === 'rejected');
    if (bad) throw (bad as PromiseRejectedResult).reason;
  }

  /** Waits for a slot of the shared allowance: used by the recovery of missed events. */
  slot = () => this.gate.take();

  /** An order uses the same RPC: the analyses give way to it. */
  giveWay = () => this.gate.note();
}
