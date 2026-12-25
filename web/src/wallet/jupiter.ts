import { defaultFetcher, getJSON, postJSON, HttpError, RateGate, withRetry, type Fetcher } from './http';

export interface JupiterQuote {
  inputMint: string;
  outputMint: string;
  inAmount: bigint;
  outAmount: bigint;
  /** Minimum output after slippage. */
  otherAmountThreshold: bigint;
  priceImpactPercent: number;
  slippageBps: number;
  /** The quote exactly as returned, sent back unchanged to build the swap. */
  raw: unknown;
}

export function parseQuote(raw: unknown): JupiterQuote {
  const w = raw as Record<string, unknown>;
  try {
    const impact = Number(w.priceImpactPct ?? '0') * 100; // a fraction: "0.0123" = 1.23 %
    return {
      inputMint: String(w.inputMint),
      outputMint: String(w.outputMint),
      inAmount: BigInt(String(w.inAmount)),
      outAmount: BigInt(String(w.outAmount)),
      otherAmountThreshold: BigInt(String(w.otherAmountThreshold)),
      priceImpactPercent: Math.abs(Number.isFinite(impact) ? impact : 0),
      slippageBps: Number(w.slippageBps),
      raw,
    };
  } catch {
    throw new HttpError(0, 'Réponse Jupiter invalide.');
  }
}

/** One allowance for everything asked from Jupiter: 5 requests per 10 s without a key (measured on their headers). */
export const jupiterGate = new RateGate(5, 10_000, 4);
/** A free key allows 60 requests per minute, counted apart from the keyless ones: orders then share with nobody. */
export const keyedGate = new RateGate(55, 60_000);

/** Jupiter Swap API v1: builds unsigned swap transactions. Signing happens on this device. */
export class JupiterClient {
  constructor(public baseURL: string, public apiKey = '', private fetcher: Fetcher = defaultFetcher) {}

  private get headers(): Record<string, string> {
    return this.apiKey ? { 'x-api-key': this.apiKey } : {};
  }

  private get gate() {
    return this.apiKey ? keyedGate : jupiterGate;
  }

  /** A request would leave at once. */
  get isFree() {
    return this.gate.nextIn() === 0;
  }

  private url(path: string) {
    return this.baseURL.replace(/\/+$/, '') + '/' + path;
  }

  async quote(inputMint: string, outputMint: string, amount: bigint, slippageBps: number): Promise<JupiterQuote> {
    if (amount <= 0n) throw new HttpError(0, 'Montant invalide.');
    const q = new URLSearchParams({
      inputMint, outputMint, amount: amount.toString(), slippageBps: String(slippageBps), restrictIntermediateTokens: 'true',
    });
    await this.gate.take();
    return parseQuote(await getJSON(this.fetcher, `${this.url('quote')}?${q}`, this.headers));
  }

  /** Unsigned transaction for `quote`, paid and signed by `userPublicKey`. Building one sends nothing, so it may be repeated. */
  async swapTransaction(quote: JupiterQuote, userPublicKey: string, maxPriorityFeeLamports: number): Promise<{ base64: string; lastValidBlockHeight?: number }> {
    await this.gate.take();
    const r = await withRetry(() => postJSON<{ swapTransaction: string; lastValidBlockHeight?: number }>(this.fetcher, this.url('swap'), {
      quoteResponse: quote.raw,
      userPublicKey,
      wrapAndUnwrapSol: true,
      dynamicComputeUnitLimit: true,
      dynamicSlippage: false,
      prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: maxPriorityFeeLamports, priorityLevel: 'veryHigh' } },
    }, this.headers));
    if (typeof r.swapTransaction !== 'string') throw new HttpError(0, 'Réponse Jupiter invalide.');
    return { base64: r.swapTransaction, lastValidBlockHeight: typeof r.lastValidBlockHeight === 'number' ? r.lastValidBlockHeight : undefined };
  }
}
