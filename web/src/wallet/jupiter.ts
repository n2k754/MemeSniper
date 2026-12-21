import { defaultFetcher, getJSON, postJSON, HttpError, type Fetcher } from './http';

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

/** Jupiter Swap API v1: builds unsigned swap transactions. Signing happens on this device. */
export class JupiterClient {
  constructor(public baseURL: string, public apiKey = '', private fetcher: Fetcher = defaultFetcher) {}

  private get headers(): Record<string, string> {
    return this.apiKey ? { 'x-api-key': this.apiKey } : {};
  }

  private url(path: string) {
    return this.baseURL.replace(/\/+$/, '') + '/' + path;
  }

  async quote(inputMint: string, outputMint: string, amount: bigint, slippageBps: number): Promise<JupiterQuote> {
    if (amount <= 0n) throw new HttpError(0, 'Montant invalide.');
    const q = new URLSearchParams({
      inputMint, outputMint, amount: amount.toString(), slippageBps: String(slippageBps), restrictIntermediateTokens: 'true',
    });
    return parseQuote(await getJSON(this.fetcher, `${this.url('quote')}?${q}`, this.headers));
  }

  /** Base64 unsigned transaction for `quote`, paid and signed by `userPublicKey`. */
  async swapTransaction(quote: JupiterQuote, userPublicKey: string, maxPriorityFeeLamports: number): Promise<string> {
    const r = await postJSON<{ swapTransaction: string }>(this.fetcher, this.url('swap'), {
      quoteResponse: quote.raw,
      userPublicKey,
      wrapAndUnwrapSol: true,
      dynamicComputeUnitLimit: true,
      dynamicSlippage: false,
      prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: maxPriorityFeeLamports, priorityLevel: 'veryHigh' } },
    }, this.headers);
    if (typeof r.swapTransaction !== 'string') throw new HttpError(0, 'Réponse Jupiter invalide.');
    return r.swapTransaction;
  }
}
