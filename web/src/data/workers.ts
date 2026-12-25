import type { AnalysisQueue, Job } from '../core/queue';
import type { RateGate } from '../wallet/http';

export interface PoolOptions {
  workers: number;
  timeoutMs: number;
  retries: number;
}

export interface PoolHooks {
  /** `waitMs` in line, `workMs` at work. */
  done?: (job: Job, waitMs: number, workMs: number) => void;
  retried?: (job: Job, error: Error) => void;
  /** Every try failed. */
  failed?: (job: Job, error: Error) => void;
}

export class TimeoutError extends Error {}

export const withTimeout = <T,>(p: Promise<T>, ms: number): Promise<T> =>
  new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new TimeoutError(`pas de réponse en ${(ms / 1000).toFixed(0)} s`)), ms);
    p.then(resolve, reject).finally(() => clearTimeout(t));
  });

/** A fixed number of workers on one line. A slow or failing token holds one worker at most `timeoutMs`, never the line. */
export class WorkerPool {
  /** Address → start time. */
  readonly running = new Map<string, number>();
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = false;

  constructor(readonly queue: AnalysisQueue, private options: () => PoolOptions, private run: (job: Job) => Promise<void>, private hooks: PoolHooks = {}, private gate?: RateGate) {}

  /** Returns false for a token already in line or at work. */
  add(address: string, priority: number, now = Date.now(), detectedAt = now, pool?: string): boolean {
    if (this.running.has(address) || !this.queue.push(address, priority, now, detectedAt, pool)) return false;
    this.pump();
    return true;
  }

  pump() {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    const max = Math.max(1, this.options().workers);
    while (this.running.size < max) {
      const now = Date.now();
      const wait = this.queue.nextIn(now);
      if (wait === undefined) return;
      if (wait > 0) return this.later(wait);
      if (this.gate && !this.gate.tryTake()) return this.later(this.gate.nextIn());
      const job = this.queue.pop(now);
      if (!job) return;
      void this.work(job, now);
    }
  }

  private later(ms: number) {
    this.timer = setTimeout(() => this.pump(), Math.max(10, ms));
  }

  private async work(job: Job, start: number) {
    this.running.set(job.address, start);
    const { timeoutMs, retries } = this.options();
    try {
      await withTimeout(this.run(job), timeoutMs);
      this.running.delete(job.address);
      this.hooks.done?.(job, start - job.queuedAt, Date.now() - start);
    } catch (e) {
      this.running.delete(job.address);
      const asked = (e as { retryAfterMs?: number }).retryAfterMs;
      if (job.attempts < retries && !this.stopped) {
        this.queue.retry(job, Date.now(), Math.max(asked ?? 0, 500 * 2 ** job.attempts));
        this.hooks.retried?.(job, e as Error);
      } else this.hooks.failed?.(job, e as Error);
    }
    this.pump();
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }
}

/** Groups questions asked within a few milliseconds into one request. */
export class Batcher<K, V> {
  private waiting = new Map<K, { resolve: (v: V | undefined) => void; reject: (e: unknown) => void }[]>();
  private timer?: ReturnType<typeof setTimeout>;

  /** `slot`: permission of the service's allowance. Questions that arrive while waiting for it join the same request. */
  constructor(private ask: (keys: K[]) => Promise<Map<K, V>>, private max: number, private slot: () => Promise<void> = async () => {}, private waitMs = 15) {}

  /** undefined = the service answered that it does not know this key. */
  get(key: K): Promise<V | undefined> {
    return new Promise((resolve, reject) => {
      const l = this.waiting.get(key);
      if (l) l.push({ resolve, reject });
      else this.waiting.set(key, [{ resolve, reject }]);
      this.timer ??= setTimeout(() => void this.flush(), this.waitMs);
    });
  }

  private async flush() {
    await this.slot();
    this.timer = undefined;
    const batch = new Map([...this.waiting].slice(0, this.max));
    for (const k of batch.keys()) this.waiting.delete(k);
    if (this.waiting.size) this.timer = setTimeout(() => void this.flush(), 0);
    this.ask([...batch.keys()]).then(
      (r) => { for (const [k, l] of batch) for (const x of l) x.resolve(r.get(k)); },
      (e) => { for (const l of batch.values()) for (const x of l) x.reject(e); },
    );
  }
}
