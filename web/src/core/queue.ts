/** One token waiting to be analysed. */
export interface Job {
  address: string;
  /** Its pool, when the detection already named it. */
  pool?: string;
  /** 0…100, higher first. */
  priority: number;
  detectedAt: number;
  queuedAt: number;
  attempts: number;
  /** A retry waits until then. */
  notBefore: number;
}

/** What is known about a token when it is queued. Everything is optional: a new token has almost nothing. */
export interface PriorityInput {
  now: number;
  createdAt?: number;
  liquidityUSD?: number;
  minLiquidityUSD: number;
  txns5m?: number;
  risk?: number;
  critical?: boolean;
  topHoldersPercent?: number;
  opportunity?: number;
  held?: boolean;
}

const ramp = (v: number, lo: number, hi: number) => Math.min(1, Math.max(0, (v - lo) / (hi - lo)));

/** Fresh, liquid, active and little-risky tokens first. A token already held always comes before the rest. */
export function priorityOf(x: PriorityInput): number {
  if (x.held) return 100;
  if (x.critical) return 0;
  const ageMin = x.createdAt === undefined ? 0 : Math.max(0, (x.now - x.createdAt) / 60_000);
  const p =
    25 * (1 - ramp(ageMin, 1, 60)) +
    25 * (x.liquidityUSD === undefined ? 0 : ramp(x.liquidityUSD, x.minLiquidityUSD * 0.5, x.minLiquidityUSD * 4)) +
    15 * ramp(x.txns5m ?? 0, 0, 150) +
    20 * ((x.opportunity ?? 40) / 100) +
    8 * (1 - ramp(x.risk ?? 40, 0, 80)) +
    6 * (1 - ramp(x.topHoldersPercent ?? 30, 15, 60));
  return Math.round(Math.min(99, p));
}

/** Every such pick goes to the token waiting the longest, whatever its priority. */
const FAIR_EVERY = 4;
/** Priority gained per second of waiting. */
const AGING = 2;
const MAX_PARKED = 5_000;

/**
 * Bounded waiting line without duplicates. When it is full, the least promising tokens are parked and come back
 * as soon as there is room. Only beyond 5,000 parked tokens is one given up, and `onLost` says so.
 */
export class AnalysisQueue {
  private jobs = new Map<string, Job>();
  private parked = new Map<string, Job>();
  private picks = 0;
  onParked: (address: string) => void = () => {};
  onLost: (address: string) => void = () => {};

  constructor(private limit: () => number) {}

  get size() {
    return this.jobs.size;
  }

  get parkedSize() {
    return this.parked.size;
  }

  has(address: string) {
    return this.jobs.has(address) || this.parked.has(address);
  }

  /** Returns false when the token was already waiting; its priority is then raised if needed. */
  push(address: string, priority: number, now: number, detectedAt = now, pool?: string): boolean {
    const old = this.jobs.get(address) ?? this.parked.get(address);
    if (old) {
      old.priority = Math.max(old.priority, priority);
      old.pool ??= pool;
      if (this.parked.has(address)) this.refill(now);
      return false;
    }
    this.insert({ address, pool, priority, detectedAt, queuedAt: now, attempts: 0, notBefore: 0 }, now);
    return true;
  }

  /** Puts a job back after a failure. */
  retry(job: Job, now: number, delayMs: number) {
    if (this.has(job.address)) return;
    this.insert({ ...job, attempts: job.attempts + 1, queuedAt: now, notBefore: now + delayMs }, now);
  }

  private weight = (j: Job, now: number) => j.priority + ((now - j.queuedAt) / 1000) * AGING;

  private insert(job: Job, now: number) {
    this.jobs.set(job.address, job);
    if (this.jobs.size <= Math.max(1, this.limit())) return;
    let worst = job;
    for (const j of this.jobs.values()) if (this.weight(j, now) < this.weight(worst, now)) worst = j;
    this.jobs.delete(worst.address);
    this.parked.set(worst.address, worst);
    this.onParked(worst.address);
    if (this.parked.size > MAX_PARKED) {
      const oldest = this.parked.keys().next().value!;
      this.parked.delete(oldest);
      this.onLost(oldest);
    }
  }

  private refill(now: number) {
    while (this.parked.size && this.jobs.size < Math.max(1, this.limit())) {
      let best: Job | undefined;
      for (const j of this.parked.values()) if (!best || this.weight(j, now) > this.weight(best, now)) best = j;
      this.parked.delete(best!.address);
      this.jobs.set(best!.address, best!);
    }
  }

  /** The next token to analyse, if one is ready. */
  pop(now: number): Job | undefined {
    const fair = this.picks % FAIR_EVERY === FAIR_EVERY - 1;
    let pick: Job | undefined;
    for (const j of this.jobs.values()) {
      if (j.notBefore > now) continue;
      if (!pick || (fair ? j.queuedAt < pick.queuedAt : this.weight(j, now) > this.weight(pick, now))) pick = j;
    }
    if (!pick) return undefined;
    this.picks++;
    this.jobs.delete(pick.address);
    this.refill(now);
    return pick;
  }

  /** Milliseconds until a waiting retry is ready; undefined when nothing waits. */
  nextIn(now: number): number | undefined {
    let m: number | undefined;
    for (const j of this.jobs.values()) m = Math.min(m ?? Infinity, Math.max(0, j.notBefore - now));
    return m;
  }

  delete(address: string) {
    this.jobs.delete(address);
    this.parked.delete(address);
  }

  clear() {
    this.jobs.clear();
    this.parked.clear();
  }

  toJSON(): Job[] {
    return [...this.jobs.values(), ...this.parked.values()];
  }

  /** Takes up the line left by the previous run. Tokens too old to matter are skipped. */
  restore(saved: unknown, now: number, maxAgeMs: number): number {
    if (!Array.isArray(saved)) return 0;
    let n = 0;
    for (const j of saved as Job[]) {
      if (!j || typeof j.address !== 'string' || !Number.isFinite(j.detectedAt) || !Number.isFinite(j.priority) || now - j.detectedAt > maxAgeMs) continue;
      if (this.push(j.address, j.priority, now, j.detectedAt, typeof j.pool === 'string' ? j.pool : undefined)) n++;
    }
    return n;
  }
}
