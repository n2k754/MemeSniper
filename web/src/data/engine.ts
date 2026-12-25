import type { Perf } from '../core/perf';
import { AnalysisQueue, type Job } from '../core/queue';
import type { EngineSettings } from '../core/settings';
import type { Token } from '../core/types';
import type { ChainChecks } from './chainChecks';
import type { MarketService } from './market';
import type { SecurityService } from './security';
import { TimeoutError, WorkerPool } from './workers';

/** No market lists the token yet: normal in its first seconds. */
export class NotListedError extends Error {}

/** Tokens worth a full report wait here at most; the list is refreshed every second anyway. */
const DEEP_LIMIT = 200;
/** After a restart, older detections no longer matter. */
const RESTORE_MAX_AGE_MS = 15 * 60_000;

export interface EngineHooks {
  /** A result arrived: score the token again. Returns true when nothing more can change the answer. */
  scored: (address: string) => boolean;
  /** Worth one of the few full reports. */
  promising: (address: string) => boolean;
  /** 0…100 */
  priority: (address: string) => number;
  failed: (address: string, step: 'analyse' | 'rapport', error: Error, timedOut: boolean) => void;
  lost: (address: string) => void;
}

/**
 * Analyses many tokens side by side. Each token gets its own worker, and its checks run together: market,
 * token rules, liquidity lock, holders, developer. The full RugCheck report, limited to 15 per minute by the
 * service, is a second line reserved for the tokens that passed everything else.
 */
export class AnalysisEngine {
  private queue: AnalysisQueue;
  private deepQueue = new AnalysisQueue(() => DEEP_LIMIT);
  private pool: WorkerPool;
  private deepPool: WorkerPool;
  /** Undefined without a private RPC: Jupiter and RugCheck then cover the same checks, more slowly. */
  chain?: ChainChecks;

  constructor(settings: () => EngineSettings, private market: MarketService, private security: SecurityService, private perf: Perf, private hooks: EngineHooks, private needReport: () => boolean = () => true) {
    const options = (workers: number) => ({ workers, timeoutMs: Math.max(1, settings().timeoutSeconds) * 1000, retries: Math.max(0, settings().retries) });
    this.queue = new AnalysisQueue(() => settings().queueLimit);
    this.queue.onParked = () => perf.count('parked');
    this.queue.onLost = (a) => {
      perf.count('lost');
      hooks.lost(a);
    };
    const failed = (step: 'analyse' | 'rapport') => (job: Job, e: Error) => {
      if (!(e instanceof NotListedError)) perf.count('failed');
      hooks.failed(job.address, step, e, e instanceof TimeoutError);
    };
    const retried = (_: Job, e: Error) => { if (!(e instanceof NotListedError)) perf.count('retried'); };
    this.pool = new WorkerPool(this.queue, () => options(settings().workers), (job) => this.analyse(job), {
      retried, failed: failed('analyse'),
      done: (_, waited, worked) => {
        perf.count('analysed');
        perf.time('queue', waited);
        perf.time('analysis', worked);
      },
    });
    this.deepPool = new WorkerPool(this.deepQueue, () => ({ ...options(6), retries: Math.min(1, settings().retries) }), async (job) => {
      await security.deep(job.address);
      hooks.scored(job.address);
    }, { retried, failed: failed('rapport') }, security.deepGate);
  }

  /** Returns false for a token already in line or at work. */
  submit(address: string, detectedAt: number, pool?: string): boolean {
    const added = this.pool.add(address, this.hooks.priority(address), Date.now(), detectedAt, pool);
    if (!added) this.perf.count('duplicates');
    return added;
  }

  /** Called every second: keeps the checks of the interesting tokens recent. `wanted`: open positions first. */
  refresh(wanted: string[], now: number) {
    for (const a of wanted) {
      if (this.chain && this.security.dueChain(a, now) && !this.isBusy(a)) this.pool.add(a, this.hooks.priority(a), now);
      if (!this.deepQueue.has(a) && this.security.dueDeep(a, now)) this.deepPool.add(a, this.hooks.priority(a), now);
    }
  }

  private isBusy(a: string) {
    return this.pool.running.has(a) || this.queue.has(a);
  }

  private async analyse(job: Job): Promise<void> {
    const { address } = job;
    const pool = job.pool ?? this.market.token(address)?.pairAddress;
    let finish = () => {};
    const settled = new Promise<void>((r) => { finish = r; });
    // The first disqualifying result ends the analysis: the other answers would change nothing.
    let stopped = false;
    const look = () => {
      if (this.hooks.scored(address)) {
        stopped = true;
        finish();
      } else if (token && (!this.chain || this.security.get(address)?.chainAt)) this.askReport(address);
    };
    const known = this.market.token(address);
    const checks: Promise<unknown>[] = [];
    let token: Token | undefined = known;
    if (!known || job.attempts > 0) checks.push(this.market.load(address).then((t) => { token = t; look(); }));
    if (this.chain && this.security.dueChain(address, Date.now()))
      checks.push(this.chain.all(address, pool, this.security.get(address)?.devAddress, (f) => {
        this.security.put(address, f);
        look();
        // The report counts holders and the developer's share too: asked from the chain only when it is optional or has to wait.
        return !stopped && (!this.needReport() || this.security.deepGate.nextIn() > 0 || this.deepQueue.size > 0);
      }));
    const all = Promise.allSettled(checks).then((r) => {
      const bad = r.find((x) => x.status === 'rejected');
      // A failed check leaves the token unverified. The full report covers the same points: retried only if it does not.
      if (bad && !this.security.get(address)?.deepAt) throw (bad as PromiseRejectedResult).reason;
    });
    await Promise.race([all, settled]);
    all.catch(() => {}); // when the race was already won
    look();
    if (stopped) return;
    if (!token) throw new NotListedError('aucun marché ne le cote encore');
    this.askReport(address);
  }

  /** Asks for the full report as soon as the token deserves it, not at the next second. */
  askReport(address: string) {
    if (!this.deepQueue.has(address) && this.security.dueDeep(address, Date.now()) && this.hooks.promising(address)) this.deepPool.add(address, this.hooks.priority(address));
  }

  get status() {
    return { running: this.pool.running.size + this.deepPool.running.size, waiting: this.queue.size + this.deepQueue.size, parked: this.queue.parkedSize };
  }

  toJSON(): Job[] {
    const now = Date.now();
    return [...[...this.pool.running].map(([address, at]) => ({ address, priority: this.hooks.priority(address), detectedAt: at, queuedAt: now, attempts: 0, notBefore: 0 })), ...this.queue.toJSON()];
  }

  restore(saved: unknown): number {
    const n = this.queue.restore(saved, Date.now(), RESTORE_MAX_AGE_MS);
    if (n) this.pool.pump();
    return n;
  }

  clear() {
    this.queue.clear();
    this.deepQueue.clear();
  }

  stop() {
    this.pool.stop();
    this.deepPool.stop();
  }
}
