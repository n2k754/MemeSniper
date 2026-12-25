/** Everything here is measured in the running app. A value nobody measured yet is undefined, never a guess. */
export interface Latency {
  count: number;
  avg: number;
  p50: number;
  p95: number;
  p99: number;
}

export type Timing =
  /** Waiting for a free worker. */
  | 'queue'
  /** All independent checks of one token. */
  | 'analysis'
  /** From the moment the app learns that a token exists to its first final verdict. */
  | 'decision'
  /** From the decision to trade to the signed transaction leaving. */
  | 'send'
  /** From the decision to trade to the confirmation by the chain. */
  | 'confirm'
  /** From an event in a pool to the end of the check of the position it concerns. */
  | 'watch'
  /** Answer time of the user's Solana RPC. */
  | 'rpc';

export type Counter = 'detected' | 'analysed' | 'approved' | 'rejected' | 'failed' | 'retried' | 'duplicates' | 'parked' | 'lost' | 'recovered' | 'attempts' | 'buys' | 'orders' | 'orderFailures';

const KEEP = 1_000;
const WINDOW_S = 60;

const at = (sorted: number[], q: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))];

export function latencyOf(samples: number[]): Latency | undefined {
  if (!samples.length) return undefined;
  const s = [...samples].sort((a, b) => a - b);
  return { count: s.length, avg: s.reduce((x, y) => x + y, 0) / s.length, p50: at(s, 0.5), p95: at(s, 0.95), p99: at(s, 0.99) };
}

export class Perf {
  startedAt: number;
  private counts = new Map<Counter, number>();
  /** Events of each of the last seconds. */
  private seconds = new Map<Counter, Map<number, number>>();
  private samples = new Map<Timing, number[]>();

  constructor(now = Date.now()) {
    this.startedAt = now;
  }

  count(c: Counter, n = 1, now = Date.now()) {
    this.counts.set(c, (this.counts.get(c) ?? 0) + n);
    const s = Math.floor(now / 1000);
    let m = this.seconds.get(c);
    if (!m) this.seconds.set(c, (m = new Map()));
    m.set(s, (m.get(s) ?? 0) + n);
    if (m.size > WINDOW_S * 2) for (const k of m.keys()) if (k < s - WINDOW_S) m.delete(k);
  }

  time(t: Timing, ms: number) {
    if (!Number.isFinite(ms) || ms < 0) return;
    let l = this.samples.get(t);
    if (!l) this.samples.set(t, (l = []));
    l.push(ms);
    if (l.length > KEEP) l.splice(0, l.length - KEEP);
  }

  total(c: Counter) {
    return this.counts.get(c) ?? 0;
  }

  /** Per second, over the last minute (or since the start if shorter). */
  rate(c: Counter, now = Date.now()) {
    const s = Math.floor(now / 1000);
    let n = 0;
    for (const [k, v] of this.seconds.get(c) ?? []) if (k > s - WINDOW_S) n += v;
    return n / Math.min(WINDOW_S, Math.max(1, (now - this.startedAt) / 1000));
  }

  latency(t: Timing) {
    return latencyOf(this.samples.get(t) ?? []);
  }

  /** Starts the measurements again: figures of two data sources must not be mixed. */
  reset(now = Date.now()) {
    this.startedAt = now;
    this.counts.clear();
    this.seconds.clear();
    this.samples.clear();
  }

  toJSON() {
    return {
      since: new Date(this.startedAt).toISOString(), counts: Object.fromEntries(this.counts),
      latencyMs: Object.fromEntries([...this.samples].map(([k, v]) => [k, latencyOf(v)])),
    };
  }
}
