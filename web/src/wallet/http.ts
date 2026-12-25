export class HttpError extends Error {
  constructor(public status: number, message: string, public retryAfterMs?: number) {
    super(message);
  }
}

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

export const defaultFetcher: Fetcher = (url, init) => fetch(url, init);

/** Replaced in tests so retries do not really wait. */
export const clock = { sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)), now: () => Date.now() };

/** Worth another try: no answer, too many requests, or a server fault. */
export const isTransient = (e: unknown) => e instanceof HttpError && (e.status === 0 || e.status === 429 || e.status >= 500);

/** Repeats a safe-to-repeat request, waiting longer each time or as long as the server asks. */
export async function withRetry<T>(run: () => Promise<T>, retries = 2, baseMs = 400): Promise<T> {
  for (let n = 0; ; n++) {
    try {
      return await run();
    } catch (e) {
      if (n >= retries || !isTransient(e)) throw e;
      const asked = (e as HttpError).retryAfterMs;
      if (asked !== undefined && asked > 10_000) throw e; // too long to hold the caller
      await clock.sleep(asked ?? baseMs * 2 ** n * (0.75 + Math.random() * 0.5));
    }
  }
}

/** Reads only: may be repeated. */
export async function getJSON<T>(fetcher: Fetcher, url: string, headers: Record<string, string> = {}, timeoutMs = 15_000, retries = 2): Promise<T> {
  return withRetry(() => requestJSON<T>(fetcher, url, { method: 'GET', headers }, timeoutMs), retries);
}

/** Sent once. The caller decides whether repeating is harmless. */
export async function postJSON<T>(fetcher: Fetcher, url: string, body: unknown, headers: Record<string, string> = {}, timeoutMs = 20_000): Promise<T> {
  return requestJSON<T>(fetcher, url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) }, timeoutMs);
}

function retryAfter(res: Response): number | undefined {
  const v = res.headers?.get?.('retry-after');
  if (!v) return undefined;
  const s = Number(v);
  return Number.isFinite(s) ? Math.max(0, s * 1000) : Math.max(0, Date.parse(v) - Date.now()) || undefined;
}

async function requestJSON<T>(fetcher: Fetcher, url: string, init: RequestInit, timeoutMs: number): Promise<T> {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : undefined;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : undefined;
  try {
    const res = await fetcher(url, { ...init, signal: ctrl?.signal });
    const text = await res.text();
    if (!res.ok) {
      let detail = text.slice(0, 200);
      try {
        const j = JSON.parse(text);
        const d = j.error?.message ?? j.error ?? j.message ?? detail;
        detail = typeof d === 'string' ? d : JSON.stringify(d).slice(0, 200);
      } catch {
        /* not JSON */
      }
      throw new HttpError(res.status, `HTTP ${res.status} : ${detail}`, retryAfter(res));
    }
    return JSON.parse(text) as T;
  } catch (e) {
    if (e instanceof HttpError) throw e;
    if ((e as Error)?.name === 'AbortError') throw new HttpError(0, 'Délai dépassé (pas de réponse du serveur).');
    throw new HttpError(0, `Réseau indisponible : ${(e as Error)?.message ?? e}`);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Keeps a service under its request limit. Background reads only use part of the allowance,
 * so an order never waits behind them.
 */
export class RateGate {
  private stamps: number[] = [];
  private blockedUntil = 0;

  /** `limit` can be a setting that changes. `background` is the share left to work that is not an order. */
  constructor(private max: number | (() => number), private windowMs: number, public background?: number) {}

  get limit() {
    return Math.max(1, typeof this.max === 'number' ? this.max : this.max());
  }

  private used(now: number) {
    this.stamps = this.stamps.filter((t) => now - t < this.windowMs);
    return this.stamps.length;
  }

  /** For background work: takes a slot now or says no. */
  tryTake(now = clock.now()) {
    if (now < this.blockedUntil || this.used(now) >= Math.min(this.limit, this.background ?? this.limit)) return false;
    this.stamps.push(now);
    return true;
  }

  /** Milliseconds until tryTake can work again. */
  nextIn(now = clock.now()) {
    const share = Math.min(this.limit, this.background ?? this.limit);
    const free = this.used(now) < share ? 0 : this.stamps[this.stamps.length - share] + this.windowMs - now;
    return Math.max(0, free, this.blockedUntil - now);
  }

  private urgent: (() => void)[] = [];
  private normal: (() => void)[] = [];
  private serving = false;

  /** Waits for the next free slot. First come, first served; `first` goes before the others. */
  take(first = false): Promise<void> {
    return new Promise((resolve) => {
      (first ? this.urgent : this.normal).push(resolve);
      if (!this.serving) void this.serve();
    });
  }

  private async serve() {
    this.serving = true;
    try {
      while (this.urgent.length || this.normal.length) {
        const now = clock.now();
        const used = this.used(now);
        if (now >= this.blockedUntil && used < this.limit) {
          this.stamps.push(now);
          (this.urgent.shift() ?? this.normal.shift())!();
          continue;
        }
        const free = used < this.limit ? 0 : this.stamps[used - this.limit] + this.windowMs - now;
        await clock.sleep(Math.max(5, Math.min(1_000, Math.max(this.blockedUntil - now, free))));
      }
    } finally {
      this.serving = false;
    }
  }

  /** A request sent outside this gate, such as an order: it counts, so that the others give way. */
  note() {
    this.stamps.push(clock.now());
  }

  /** The service said 429: background work stops for a while, orders only briefly. */
  pushBack(ms: number) {
    this.blockedUntil = Math.max(this.blockedUntil, clock.now() + ms);
  }
}
