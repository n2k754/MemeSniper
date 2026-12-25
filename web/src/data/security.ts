import type { SecurityFacts } from '../core/types';
import { HttpError, RateGate } from '../wallet/http';
import { jupiterGate } from '../wallet/jupiter';
import { isValidSolanaAddress } from '../wallet/keypair';
import { factsFromJupiter, JupiterTokens, type JupToken } from './jupiterTokens';
import { factsFromRugCheck, RugCheck } from './rugcheck';

const LOOKUP_EVERY_MS = 10_000;
const NEW_EVERY_MS = 12_000;
const TRENDING_EVERY_MS = 45_000;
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
  // Jupiter refreshes holders continuously. Mixing in another count would look like holders moving.
  if (strong && old.sources.includes('jupiter')) {
    out.topHoldersPercent = old.topHoldersPercent ?? next.topHoldersPercent;
    out.holderCount = old.holderCount ?? next.holderCount;
    out.devPercent = old.devPercent ?? next.devPercent;
  }
  const counts = (f: SecurityFacts) => f.topHoldersPercent !== undefined || f.holderCount !== undefined || f.devPercent !== undefined;
  const by = (f: SecurityFacts) => f.holdersFrom ?? (counts(f) ? f.sources[0] : undefined);
  out.holdersFrom = old.sources.includes('jupiter') && by(old) === 'jupiter' ? 'jupiter' : by(next) ?? by(old);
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
 * Keeps the safety facts of the watched tokens. Jupiter is asked here for everything (100 tokens per request);
 * RugCheck and the chain are asked token by token by the analysis engine.
 */
export class SecurityService {
  readonly health: Record<'jupiter' | 'rugcheck', ServiceHealth> = { jupiter: {}, rugcheck: {} };
  private facts = new Map<string, SecurityFacts>();
  private failedAt = new Map<string, number>();
  private last = { lookup: 0, recent: 0, trending: 0 };
  private busy = false;
  /** RugCheck announces 15 requests per minute. A burst is fine: several launches at once get their report at once. */
  readonly deepGate = new RateGate(14, 60_000);

  onDiscovered: (tokens: JupToken[], via: 'recent' | 'trending') => void = () => {};
  onLooked: (tokens: JupToken[]) => void = () => {};
  onChange: () => void = () => {};

  constructor(private jupiter = new JupiterTokens(), private rugcheck = new RugCheck(), private gate: RateGate = jupiterGate) {}

  get(address: string) {
    return this.facts.get(address);
  }

  put(address: string, f: SecurityFacts) {
    this.facts.set(address, mergeFacts(this.facts.get(address), f));
  }

  /** Checked recently enough to spend money on. Without the RugCheck report, the chain itself must have been read. */
  isFresh(address: string, now: number, needReport = true) {
    const f = this.facts.get(address);
    const recent = (at?: number) => !!at && now - at < DEEP_TTL_MS;
    return recent(f?.deepAt) || (!needReport && recent(f?.chainAt));
  }

  keepOnly(addresses: Set<string>) {
    for (const m of [this.facts, this.failedAt]) for (const a of m.keys()) if (!addresses.has(a)) m.delete(a);
  }

  /** Called every second. `watched`: most important first, open positions before anything else. */
  tick(now: number, watched: string[]) {
    void this.runJupiter(now, watched);
  }

  /** New tokens arrived: the next second asks for them instead of waiting for the usual round. */
  hurry() {
    this.last.lookup = 0;
  }

  private async runJupiter(now: number, watched: string[]) {
    if (this.busy) return;
    const due: ('lookup' | 'recent' | 'trending')[] = [];
    if (now - this.last.lookup >= LOOKUP_EVERY_MS && watched.length) due.push('lookup');
    if (now - this.last.recent >= NEW_EVERY_MS) due.push('recent');
    if (now - this.last.trending >= TRENDING_EVERY_MS) due.push('trending');
    const job = due[0];
    if (!job || !this.gate.tryTake()) return;
    this.busy = true;
    this.last[job] = now;
    try {
      if (job === 'lookup') {
        const list = await this.jupiter.lookup(watched.filter(isValidSolanaAddress));
        for (const t of list) this.put(t.id, factsFromJupiter(t, Date.now()));
        this.onLooked(list);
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
      this.busy = false;
      this.onChange();
    }
  }

  /** Worth a new full report: none yet or getting old, and no recent failure. */
  dueDeep(address: string, now: number) {
    return now - (this.facts.get(address)?.deepAt ?? 0) > DEEP_REFRESH_MS && now - (this.failedAt.get(address) ?? 0) > FAIL_WAIT_MS && isValidSolanaAddress(address);
  }

  dueChain(address: string, now: number) {
    return now - (this.facts.get(address)?.chainAt ?? 0) > DEEP_REFRESH_MS && isValidSolanaAddress(address);
  }

  /** The full RugCheck report. Throws when it could not be had. */
  async deep(address: string) {
    try {
      this.put(address, factsFromRugCheck(await this.rugcheck.report(address), Date.now()));
      this.failedAt.delete(address);
      this.health.rugcheck = { ok: true, lastOkAt: Date.now() };
    } catch (e) {
      this.failedAt.set(address, Date.now());
      this.health.rugcheck = { ...this.health.rugcheck, ok: false, error: (e as Error).message };
      if (e instanceof HttpError && e.status === 429) this.deepGate.pushBack(e.retryAfterMs ?? 20_000);
      throw e;
    } finally {
      this.onChange();
    }
  }
}
