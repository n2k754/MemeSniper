/** Without a trade heard in the pool after this long, a real quote is asked for. */
const LISTEN_MS = 3_000;
/** A loss is not held back forever by a price nobody confirms. */
const LOSS_WAIT_MS = 8_000;
const KEEP_MS = 30_000;
const MAX = 8;
/** Repeated quotes for one token leave some allowance to the others. */
const ASK_AGAIN_MS = 4_000;

/**
 * Market sites publish prices several seconds old: 5 to 12 % away from the pool for three active tokens out of
 * seven when measured. Nothing is bought, and no profit is taken, before the price is confirmed: by a trade heard in
 * the pool itself, or by a quote for the real amount.
 */
export class PriceCheck {
  private since = new Map<string, number>();
  private last = new Map<string, number>();
  private asked = new Map<string, number>();
  private asking = false;

  constructor(
    private isReal: (address: string, now: number) => boolean,
    /** Can a trade of this token be heard? */
    private hears: (address: string) => boolean,
    /** Free to ask a quote right now? */
    private canAsk: () => boolean,
    /** Asks a quote and hands the price over. */
    private ask: (address: string) => Promise<void>,
  ) {}

  /** The price can be acted on. Otherwise, remembers that it is needed. */
  ready(address: string, now: number, loss = false): boolean {
    if (this.isReal(address, now)) {
      this.since.delete(address);
      return true;
    }
    if (!this.since.has(address)) {
      if (this.since.size >= MAX && !loss) return false; // the best ones asked first
      this.since.set(address, now);
    }
    this.last.set(address, now);
    return loss && now - this.since.get(address)! >= LOSS_WAIT_MS;
  }

  /** The tokens whose pool is worth listening to. */
  wanted(now: number): string[] {
    for (const a of this.since.keys()) {
      if (now - (this.last.get(a) ?? 0) <= KEEP_MS && !this.isReal(a, now)) continue;
      this.since.delete(a);
      this.last.delete(a);
      this.asked.delete(a);
    }
    return [...this.since.keys()];
  }

  /** Called after each decision and every second. One quote at a time. */
  async step(now: number): Promise<void> {
    if (this.asking || !this.canAsk()) return;
    const due = this.wanted(now)
      .filter((a) => (!this.hears(a) || now - this.since.get(a)! >= LISTEN_MS) && now - (this.asked.get(a) ?? 0) >= ASK_AGAIN_MS)
      .sort((a, b) => (this.asked.get(a) ?? 0) - (this.asked.get(b) ?? 0))[0];
    if (!due) return;
    this.asking = true;
    this.asked.set(due, now);
    try {
      await this.ask(due);
    } catch {
      /* no quote, no confirmation: asked again later */
    } finally {
      this.asking = false;
    }
  }

  clear() {
    this.since.clear();
    this.last.clear();
    this.asked.clear();
  }
}
