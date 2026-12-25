import type { SecurityFacts } from '../core/types';
import { HttpError, RateGate } from '../wallet/http';
import { jupiterGate } from '../wallet/jupiter';
import { isValidSolanaAddress } from '../wallet/keypair';
import type { MintInfo } from '../wallet/rpc';
import { factsFromJupiter, JupiterTokens, type JupToken } from './jupiterTokens';
import { factsFromRugCheck, RugCheck } from './rugcheck';

const LOOKUP_EVERY_MS = 10_000;
const NEW_EVERY_MS = 12_000;
const TRENDING_EVERY_MS = 45_000;
/** RugCheck announces 15 requests per minute. */
const DEEP_GAP_MS = 4_300;
/** A full report older than this must be redone before buying. */
export const DEEP_TTL_MS = 5 * 60_000;
const DEEP_REFRESH_MS = 3 * 60_000;
const FAIL_WAIT_MS = 60_000;

/** Known values are kept when a new answer leaves them out; the chain and RugCheck win over Jupiter on fixed facts. */
export function mergeFacts(old: SecurityFacts | undefined, next: SecurityFacts): SecurityFacts {
  if (!old) return next;
  const out: SecurityFacts = { ...old };
  for (const [k, v] of Object.entries(next)) if (v !== undefined) (out as unknown as Record<string, unknown>)[k] = v;
  const strong = next.sources.some((s) => s !== 'jupiter');
  // Jupiter refreshes holders continuously. Mixing in RugCheck's own count would look like holders moving.
  if (next.sources.includes('rugcheck') && old.sources.includes('jupiter')) {
    out.topHoldersPercent = old.topHoldersPercent ?? next.topHoldersPercent;
    out.holderCount = old.holderCount ?? next.holderCount;
  }
  // An authority seen active by any source is never hidden by a weaker one.
  if (!strong && old.sources.some((s) => s !== 'jupiter')) {
    out.mintAuthorityRevoked = old.mintAuthorityRevoked ?? next.mintAuthorityRevoked;
    out.freezeAuthorityRevoked = old.freezeAuthorityRevoked ?? next.freezeAuthorityRevoked;
  }
  out.sources = [...new Set([...old.sources, ...next.sources])];
  return out;
}

export interface ServiceHealth {
  ok?: boolean;
  lastOkAt?: number;
  error?: string;
}

/**
 * Collects the safety facts of the watched tokens: Jupiter for everything (100 tokens per request),
 * RugCheck for the few that pass the first filters, the chain itself when a private RPC is set.
 */
export class SecurityService {
  readonly health: Record<'jupiter' | 'rugcheck', ServiceHealth> = { jupiter: {}, rugcheck: {} };
  private facts = new Map<string, SecurityFacts>();
  private failedAt = new Map<string, number>();
  private last = { lookup: 0, recent: 0, trending: 0, deep: 0 };
  private busy = { jupiter: false, deep: false, rpc: false };
  private rpcSeen = new Map<string, number>();

  onDiscovered: (tokens: JupToken[], via: 'recent' | 'trending') => void = () => {};
  onChange: () => void = () => {};
  /** Reads the mint account directly. Set only when a private RPC works. */
  mintInfo?: (mint: string) => Promise<MintInfo>;

  constructor(private jupiter = new JupiterTokens(), private rugcheck = new RugCheck(), private gate: RateGate = jupiterGate) {}

  get(address: string) {
    return this.facts.get(address);
  }

  put(address: string, f: SecurityFacts) {
    this.facts.set(address, mergeFacts(this.facts.get(address), f));
  }

  /** The full report is recent enough to spend money on. */
  isFresh(address: string, now: number) {
    const f = this.facts.get(address);
    return !!f?.deepAt && now - f.deepAt < DEEP_TTL_MS;
  }

  keepOnly(addresses: Set<string>) {
    for (const m of [this.facts, this.failedAt, this.rpcSeen]) for (const a of m.keys()) if (!addresses.has(a)) m.delete(a);
  }

  /**
   * Called every second. `watched`: most important first, open positions before anything else.
   * `candidates`: tokens worth a full report, best first.
   */
  tick(now: number, watched: string[], candidates: string[]) {
    void this.runJupiter(now, watched);
    void this.runDeep(now, candidates);
    void this.runChain(now, candidates);
  }

  private async runJupiter(now: number, watched: string[]) {
    if (this.busy.jupiter) return;
    const due: ('lookup' | 'recent' | 'trending')[] = [];
    if (now - this.last.lookup >= LOOKUP_EVERY_MS && watched.length) due.push('lookup');
    if (now - this.last.recent >= NEW_EVERY_MS) due.push('recent');
    if (now - this.last.trending >= TRENDING_EVERY_MS) due.push('trending');
    const job = due[0];
    if (!job || !this.gate.tryTake()) return;
    this.busy.jupiter = true;
    this.last[job] = now;
    try {
      if (job === 'lookup') {
        const list = await this.jupiter.lookup(watched.filter(isValidSolanaAddress));
        for (const t of list) this.put(t.id, factsFromJupiter(t, Date.now()));
      } else {
        const list = await (job === 'recent' ? this.jupiter.recent() : this.jupiter.trending());
        // Kept only for tokens that end up on the list.
        for (const t of list) this.put(t.id, factsFromJupiter(t, Date.now()));
        this.onDiscovered(list, job);
      }
      this.health.jupiter = { ok: true, lastOkAt: Date.now() };
    } catch (e) {
      this.health.jupiter = { ...this.health.jupiter, ok: false, error: (e as Error).message };
      if (e instanceof HttpError && e.status === 429) this.gate.pushBack(e.retryAfterMs ?? 5_000);
      else this.last[job] = now + 5_000;
    } finally {
      this.busy.jupiter = false;
      this.onChange();
    }
  }

  private async runDeep(now: number, candidates: string[]) {
    if (this.busy.deep || now - this.last.deep < DEEP_GAP_MS) return;
    const due = (a: string) => now - (this.facts.get(a)?.deepAt ?? 0) > DEEP_REFRESH_MS && now - (this.failedAt.get(a) ?? 0) > FAIL_WAIT_MS && isValidSolanaAddress(a);
    // Never analysed first: a refresh can wait a few seconds.
    const target = candidates.find((a) => due(a) && !this.facts.get(a)?.deepAt) ?? candidates.find(due);
    if (!target) return;
    this.busy.deep = true;
    this.last.deep = now;
    try {
      this.put(target, factsFromRugCheck(await this.rugcheck.report(target), Date.now()));
      this.health.rugcheck = { ok: true, lastOkAt: Date.now() };
    } catch (e) {
      this.failedAt.set(target, Date.now());
      this.health.rugcheck = { ...this.health.rugcheck, ok: false, error: (e as Error).message };
      if (e instanceof HttpError && e.status === 429) this.last.deep = now + (e.retryAfterMs ?? 20_000);
    } finally {
      this.busy.deep = false;
      this.onChange();
    }
  }

  private async runChain(now: number, candidates: string[]) {
    if (!this.mintInfo || this.busy.rpc) return;
    const target = candidates.find((a) => now - (this.rpcSeen.get(a) ?? 0) > DEEP_REFRESH_MS && isValidSolanaAddress(a));
    if (!target) return;
    this.busy.rpc = true;
    this.rpcSeen.set(target, now);
    try {
      this.put(target, factsFromMint(await this.mintInfo(target), Date.now()));
    } catch {
      /* the other sources still apply */
    } finally {
      this.busy.rpc = false;
      this.onChange();
    }
  }
}

export const factsFromMint = (m: MintInfo, now: number): SecurityFacts => ({
  checkedAt: now, sources: ['rpc'], mintAuthorityRevoked: m.mintAuthorityRevoked, freezeAuthorityRevoked: m.freezeAuthorityRevoked,
  traps: m.traps, transferFeePercent: m.transferFeePercent,
});
