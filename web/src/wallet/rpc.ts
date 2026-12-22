import { defaultFetcher, postJSON, type Fetcher } from './http';

export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';

export class RPCError extends Error {
  constructor(public code: number, message: string) {
    super(`Erreur RPC ${code} : ${message}`);
  }
}

export interface TokenBalance {
  mint: string;
  /** Raw amount in base units. */
  amount: bigint;
  decimals: number;
}

export const uiAmount = (b: TokenBalance) => Number(b.amount) / 10 ** b.decimals;

export type Confirmation = { status: 'pending' } | { status: 'confirmed' } | { status: 'failed'; reason: string };

/** Minimal Solana JSON-RPC client: balances, token accounts, send and confirm. */
export class SolanaRPC {
  constructor(public endpoint: string, private fetcher: Fetcher = defaultFetcher) {}

  async call<T>(method: string, params: unknown[]): Promise<T> {
    const r = await postJSON<{ result?: T; error?: { code: number; message: string } }>(this.fetcher, this.endpoint, {
      jsonrpc: '2.0', id: 1, method, params,
    });
    if (r.error) throw new RPCError(r.error.code, r.error.message);
    if (r.result === undefined) throw new RPCError(-1, 'résultat vide');
    return r.result;
  }

  async balanceLamports(address: string): Promise<bigint> {
    const r = await this.call<{ value: number }>('getBalance', [address, { commitment: 'confirmed' }]);
    return BigInt(r.value);
  }

  async tokenBalances(owner: string): Promise<TokenBalance[]> {
    type Acc = { account: { data: { parsed: { info: { mint: string; tokenAmount: { amount: string; decimals: number } } } } } };
    const merged = new Map<string, TokenBalance>();
    const results = await Promise.all([TOKEN_PROGRAM, TOKEN_2022_PROGRAM].map((programId) =>
      this.call<{ value: Acc[] }>('getTokenAccountsByOwner', [owner, { programId }, { encoding: 'jsonParsed', commitment: 'confirmed' }])));
    for (const r of results) {
      for (const acc of r.value) {
        const info = acc.account.data.parsed.info;
        const prev = merged.get(info.mint)?.amount ?? 0n;
        merged.set(info.mint, { mint: info.mint, amount: prev + BigInt(info.tokenAmount.amount), decimals: info.tokenAmount.decimals });
      }
    }
    return [...merged.values()].filter((b) => b.amount > 0n).sort((a, b) => a.mint.localeCompare(b.mint));
  }

  async tokenDecimals(mint: string): Promise<number> {
    return (await this.call<{ value: { decimals: number } }>('getTokenSupply', [mint])).value.decimals;
  }

  async sendTransaction(base64Tx: string): Promise<string> {
    return this.call<string>('sendTransaction', [base64Tx, { encoding: 'base64', skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 3 }]);
  }

  async status(signature: string): Promise<Confirmation> {
    const r = await this.call<{ value: ({ confirmationStatus?: string; err: unknown } | null)[] }>('getSignatureStatuses', [
      [signature], { searchTransactionHistory: false },
    ]);
    const s = r.value[0];
    if (!s) return { status: 'pending' };
    if (s.err !== null && s.err !== undefined) return { status: 'failed', reason: JSON.stringify(s.err) };
    return s.confirmationStatus === 'confirmed' || s.confirmationStatus === 'finalized' ? { status: 'confirmed' } : { status: 'pending' };
  }

  async waitForConfirmation(signature: string, timeoutMs = 60_000, pollMs = 700): Promise<Confirmation> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const s = await this.status(signature);
      if (s.status !== 'pending') return s;
      await new Promise((r) => setTimeout(r, pollMs));
    }
    return { status: 'pending' };
  }
}
