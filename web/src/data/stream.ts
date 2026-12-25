import { readEvents, type ChainEvent } from './chainEvents';

type Socket = Pick<WebSocket, 'send' | 'close' | 'readyState'> & {
  onopen: ((e: Event) => unknown) | null;
  onclose: ((e: CloseEvent) => unknown) | null;
  onerror: ((e: Event) => unknown) | null;
  onmessage: ((e: MessageEvent) => unknown) | null;
};

export type StreamState = 'off' | 'connecting' | 'live' | 'retrying';

/** What an address may have missed while the connection was down. */
export interface Gap {
  /** Last transaction received, if any. */
  until?: string;
  /** Last sign of life. */
  since: number;
}

/** https://host/?key → wss://host/?key: every Solana provider serves both at the same address. */
export const wsFromRpc = (url: string) => url.replace(/^https:/, 'wss:');

const FIRST_RETRY_MS = 1_000;
const MAX_RETRY_MS = 30_000;
/** No launch on the whole chain for this long means a dead connection. */
const SILENCE_MS = 45_000;

/**
 * Live connection to Solana. Subscriptions are wishes: they are sent again after every reconnection,
 * so a dropped socket never silently stops the surveillance.
 */
export class SolanaStream {
  state: StreamState = 'off';
  reconnects = 0;
  events = 0;
  lastMessageAt = 0;
  lastError?: string;

  private socket?: Socket;
  private url?: string;
  private wanted = new Set<string>();
  /** Request id → address, then subscription id → address. */
  private asked = new Map<number, string>();
  private active = new Map<number, string>();
  /** Address → since when nothing of it can have been missed. */
  private hearing = new Map<string, number>();
  private nextId = 1;
  private failures = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private seen = new Set<string>();
  private lastSignature = new Map<string, string>();
  private gaps = new Map<string, Gap>();
  /** Orders waiting for their confirmation: signature → who to tell. */
  private confirms = new Map<string, { promise: Promise<void>; tell: () => void }>();
  private confirmSubs = new Map<number, string>();

  duplicates = 0;
  /** The connection is back and listening again to this address: time to ask what was missed. */
  onGap: (address: string, gap: Gap) => void = () => {};

  constructor(
    private onEvents: (events: ChainEvent[], signature: string) => void,
    private changed: () => void = () => {},
    private open: (url: string) => Socket = (url) => new WebSocket(url),
  ) {}

  /** undefined closes the connection. */
  connect(url: string | undefined) {
    if (url === this.url) return;
    this.stop();
    this.url = url;
    this.failures = 0;
    if (url) this.dial();
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.url = undefined;
    this.drop();
    this.gaps.clear();
    this.lastSignature.clear();
    this.set('off');
  }

  /** The addresses to listen to. Anything else is unsubscribed. */
  watch(addresses: Iterable<string>) {
    const next = new Set(addresses);
    const added = [...next].filter((a) => !this.wanted.has(a));
    this.wanted = next;
    for (const m of [this.gaps, this.lastSignature]) for (const a of m.keys()) if (!next.has(a)) m.delete(a);
    if (this.state !== 'live') return;
    for (const a of added) this.subscribe(a);
    for (const [sub, a] of this.active) {
      if (next.has(a)) continue;
      this.active.delete(sub);
      this.hearing.delete(a);
      this.send('logsUnsubscribe', [sub]);
    }
  }

  /** Called every second: replaces a connection that went quiet without closing. */
  check(now = Date.now()) {
    if (this.state === 'live' && this.wanted.size > 0 && now - this.lastMessageAt > SILENCE_MS) this.lost('plus aucun message reçu');
  }

  /** Resolves when the chain confirms this transaction. undefined when there is no live connection to hear it from. */
  confirmation(signature: string): Promise<void> | undefined {
    if (this.state !== 'live') return undefined;
    const known = this.confirms.get(signature);
    if (known) return known.promise;
    let tell = () => {};
    const promise = new Promise<void>((r) => { tell = r; });
    this.confirms.set(signature, { promise, tell });
    this.askConfirmation(signature);
    // Nobody waits longer than this for an order.
    setTimeout(() => this.confirms.delete(signature), 120_000);
    return promise;
  }

  private askConfirmation(signature: string) {
    this.asked.set(this.send('signatureSubscribe', [signature, { commitment: 'confirmed' }]), `sig:${signature}`);
  }

  private confirmed(signature: string) {
    this.confirms.get(signature)?.tell();
    this.confirms.delete(signature);
  }

  /** Listening to this address without a break since then. undefined = not listening. */
  hearingSince(address: string | undefined) {
    return address === undefined || this.state !== 'live' ? undefined : this.hearing.get(address);
  }

  private set(s: StreamState) {
    if (this.state === s) return;
    this.state = s;
    this.changed();
  }

  private drop() {
    const s = this.socket;
    this.socket = undefined;
    this.asked.clear();
    this.active.clear();
    this.hearing.clear();
    this.confirmSubs.clear();
    if (!s) return;
    s.onopen = s.onclose = s.onerror = s.onmessage = null;
    try {
      s.close();
    } catch {
      /* already closed */
    }
  }

  private dial() {
    if (!this.url) return;
    this.set(this.failures ? 'retrying' : 'connecting');
    let s: Socket;
    try {
      s = this.open(this.url);
    } catch {
      return this.lost('adresse WebSocket refusée');
    }
    this.socket = s;
    s.onopen = () => {
      this.lastMessageAt = Date.now();
      this.lastError = undefined;
      this.set('live');
      for (const a of this.wanted) this.subscribe(a);
      for (const sig of this.confirms.keys()) this.askConfirmation(sig);
    };
    s.onmessage = (e) => this.read(String(e.data));
    s.onclose = () => this.lost('connexion coupée');
    s.onerror = () => this.lost('connexion refusée ou perdue');
  }

  private lost(why: string) {
    if (!this.url) return;
    // Only what was really being listened to has a hole.
    if (this.state === 'live') for (const a of this.active.values()) if (!this.gaps.has(a)) this.gaps.set(a, { until: this.lastSignature.get(a), since: this.lastMessageAt });
    this.drop();
    this.lastError = why;
    this.failures++;
    this.reconnects++;
    this.set('retrying');
    if (this.timer) clearTimeout(this.timer);
    const wait = Math.min(MAX_RETRY_MS, FIRST_RETRY_MS * 2 ** (this.failures - 1)) * (0.75 + Math.random() * 0.5);
    this.timer = setTimeout(() => this.dial(), wait);
  }

  private send(method: string, params: unknown[]) {
    const id = this.nextId++;
    this.socket?.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    return id;
  }

  private subscribe(address: string) {
    this.asked.set(this.send('logsSubscribe', [{ mentions: [address] }, { commitment: 'processed' }]), address);
  }

  private read(raw: string) {
    this.lastMessageAt = Date.now();
    let m: { id?: number; result?: unknown; error?: { message?: string }; method?: string;
      params?: { subscription: number; result?: { value?: { signature: string; err: unknown; logs?: string[] } } } };
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    if (m.id !== undefined) {
      const address = this.asked.get(m.id);
      this.asked.delete(m.id);
      if (address === undefined) return;
      if (address.startsWith('sig:')) {
        if (typeof m.result === 'number') this.confirmSubs.set(m.result, address.slice(4));
        return;
      }
      if (typeof m.result !== 'number') {
        this.lastError = m.error?.message ?? 'abonnement refusé';
        return;
      }
      if (!this.wanted.has(address)) {
        this.send('logsUnsubscribe', [m.result]);
        return;
      }
      this.active.set(m.result, address);
      this.hearing.set(address, Date.now());
      const gap = this.gaps.get(address);
      this.gaps.delete(address);
      if (gap) this.onGap(address, gap);
      return;
    }
    if (m.method === 'signatureNotification' && m.params) {
      const sig = this.confirmSubs.get(m.params.subscription);
      this.confirmSubs.delete(m.params.subscription);
      if (sig) this.confirmed(sig);
      return;
    }
    const v = m.params?.result?.value;
    const address = m.params && this.active.get(m.params.subscription);
    if (m.method !== 'logsNotification' || !v || !address || v.err !== null || !v.logs) return;
    this.failures = 0; // it works: the next drop reconnects quickly
    this.lastSignature.set(address, v.signature);
    this.inject(v.signature, v.logs);
  }

  /** One transaction, from the live connection or read again after a cut. Returns false if it was already handled. */
  inject(signature: string, logs: string[]): boolean {
    // A transaction touching two watched addresses is delivered twice.
    if (this.seen.has(signature)) {
      this.duplicates++;
      return false;
    }
    this.seen.add(signature);
    if (this.seen.size > 4_000) this.seen = new Set([...this.seen].slice(2_000));
    const events = readEvents(logs);
    if (!events.length) return true;
    this.events += events.length;
    this.onEvents(events, signature);
    return true;
  }

  has(signature: string) {
    return this.seen.has(signature);
  }
}
