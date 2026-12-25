import { PUBLIC_RPC } from '../core/settings';
import type { AccountInfo } from '../data/chainChecks';
import { clock, defaultFetcher, HttpError, isTransient, postJSON, withRetry, type Fetcher } from './http';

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

/** Exact effect of a confirmed transaction on the wallet, read from the chain. */
export interface TransactionEffect {
  lamports: bigint;
  units: bigint;
}

/** Rules a Token-2022 mint can carry to block or seize its holders' tokens. */
export function mintTraps(extensions: { extension: string; state?: Record<string, unknown> }[]): { traps: string[]; transferFeePercent: number } {
  const traps: string[] = [];
  let transferFeePercent = 0;
  for (const { extension, state } of extensions) {
    if (extension === 'permanentDelegate' && state?.delegate) traps.push('le créateur peut reprendre vos tokens');
    if (extension === 'transferHook' && state?.programId) traps.push('chaque transfert passe par un programme du créateur');
    else if (extension === 'transferHook' && state?.authority) traps.push('le créateur peut bloquer les ventes plus tard');
    if (extension === 'pausableConfig' && state?.authority) traps.push('le créateur peut bloquer tous les transferts');
    if (extension === 'defaultAccountState' && state?.accountState === 'frozen') traps.push('les wallets sont gelés par défaut');
    if (extension === 'nonTransferable') traps.push('token impossible à transférer');
    if (extension === 'transferFeeConfig') {
      const fee = (k: string) => Number((state?.[k] as { transferFeeBasisPoints?: number } | undefined)?.transferFeeBasisPoints ?? 0) / 100;
      transferFeePercent = Math.max(fee('newerTransferFee'), fee('olderTransferFee'));
      if (state?.transferFeeConfigAuthority) traps.push('le créateur peut changer la taxe à tout moment');
    }
  }
  return { traps, transferFeePercent };
}

export interface MintInfo {
  decimals: number;
  mintAuthorityRevoked: boolean;
  freezeAuthorityRevoked: boolean;
  traps: string[];
  transferFeePercent: number;
}

const SEND_TRIES = 4;
const MAX_SEND_WAIT_MS = 2_000;
/** JSON-RPC errors that say "try elsewhere" rather than "your request is wrong". */
const BUSY_CODES = new Set([403, 429, -32005, -32004, -32016]);

/**
 * Minimal Solana JSON-RPC client. Reads are repeated and move on to the next endpoint when one fails.
 * Error messages never contain the endpoint, which often carries a private key.
 */
export class SolanaRPC {
  readonly endpoints: string[];

  constructor(endpoints: string | string[], private fetcher: Fetcher = defaultFetcher) {
    this.endpoints = [endpoints].flat().filter(Boolean);
  }

  get endpoint() {
    return this.endpoints[0];
  }

  /** Told of every request. */
  onRequest: () => void = () => {};

  private async post<T>(endpoint: string, method: string, params: unknown[]): Promise<T> {
    this.onRequest();
    let r: { result?: T; error?: { code: number; message: string } };
    try {
      r = await postJSON(this.fetcher, endpoint, { jsonrpc: '2.0', id: 1, method, params }, {}, 15_000);
    } catch (e) {
      if (e instanceof HttpError && e.status === 403 && endpoint.startsWith(PUBLIC_RPC))
        throw new HttpError(403, "Le RPC public de Solana refuse les applications. Ajoutez votre propre RPC (gratuit chez Helius) dans Réglages › Connexion Solana.");
      throw e;
    }
    if (r.error) throw new RPCError(r.error.code, r.error.message);
    if (r.result === undefined) throw new RPCError(-1, 'résultat vide');
    return r.result;
  }

  /** Safe to repeat: used for every request except sending. */
  async call<T>(method: string, params: unknown[]): Promise<T> {
    let last: unknown;
    for (const [i, endpoint] of this.endpoints.entries()) {
      try {
        return await withRetry(() => this.post<T>(endpoint, method, params), i === this.endpoints.length - 1 ? 2 : 1, 300);
      } catch (e) {
        last = e;
        const elsewhere = e instanceof HttpError || (e instanceof RPCError && BUSY_CODES.has(e.code));
        if (!elsewhere) throw e;
      }
    }
    throw last ?? new RPCError(-1, 'aucun RPC configuré');
  }

  /** Up to 100 accounts in one request, in the same order. null = does not exist. */
  async accounts(addresses: string[]): Promise<(AccountInfo | null)[]> {
    return (await this.call<{ value: (AccountInfo | null)[] }>('getMultipleAccounts', [addresses, { encoding: 'jsonParsed', commitment: 'confirmed' }])).value;
  }

  /** The twenty largest token accounts. */
  async largestAccounts(mint: string): Promise<{ address: string; amount: string }[]> {
    return (await this.call<{ value: { address: string; amount: string }[] }>('getTokenLargestAccounts', [mint, { commitment: 'confirmed' }])).value;
  }

  async tokenAmount(owner: string, mint: string): Promise<bigint> {
    type Acc = { account: { data: { parsed: { info: { tokenAmount: { amount: string } } } } } };
    const r = await this.call<{ value: Acc[] }>('getTokenAccountsByOwner', [owner, { mint }, { encoding: 'jsonParsed', commitment: 'confirmed' }]);
    return r.value.reduce((s, a) => s + BigInt(a.account.data.parsed.info.tokenAmount.amount), 0n);
  }

  /** Transactions of an address since `until`, most recent first. */
  async signatures(address: string, until: string | undefined, limit: number): Promise<{ signature: string; err: unknown; blockTime?: number | null }[]> {
    return this.call('getSignaturesForAddress', [address, { limit, until, commitment: 'confirmed' }]);
  }

  async logs(signature: string): Promise<string[] | undefined> {
    const r = await this.call<{ meta: { err: unknown; logMessages?: string[] | null } | null } | null>('getTransaction', [signature, { encoding: 'json', commitment: 'confirmed', maxSupportedTransactionVersion: 1 }]);
    return r?.meta && !r.meta.err ? r.meta.logMessages ?? [] : undefined;
  }

  async slot(): Promise<number> {
    return this.call<number>('getSlot', [{ commitment: 'processed' }]);
  }

  async blockHeight(): Promise<number> {
    return this.call<number>('getBlockHeight', [{ commitment: 'confirmed' }]);
  }

  async mintInfo(mint: string): Promise<MintInfo> {
    type Info = { decimals: number; mintAuthority: string | null; freezeAuthority: string | null; extensions?: { extension: string; state?: Record<string, unknown> }[] };
    const r = await this.call<{ value: { data?: { parsed?: { type?: string; info?: Info } } } | null }>('getAccountInfo', [mint, { encoding: 'jsonParsed', commitment: 'confirmed' }]);
    const parsed = r.value?.data?.parsed;
    if (parsed?.type !== 'mint' || !parsed.info) throw new RPCError(-1, "cette adresse n'est pas un token");
    const i = parsed.info;
    return { decimals: i.decimals, mintAuthorityRevoked: !i.mintAuthority, freezeAuthorityRevoked: !i.freezeAuthority, ...mintTraps(i.extensions ?? []) };
  }

  /** Runs the signed transaction on the node without sending it. undefined = it would succeed. */
  async simulate(base64Tx: string): Promise<string | undefined> {
    const r = await this.call<{ value: { err: unknown; logs?: string[] | null } }>('simulateTransaction', [base64Tx, { encoding: 'base64', sigVerify: true, commitment: 'confirmed' }]);
    if (r.value.err === null || r.value.err === undefined) return undefined;
    const line = [...(r.value.logs ?? [])].reverse().find((l) => /error|failed|insufficient|exceeded/i.test(l));
    return `${JSON.stringify(r.value.err)}${line ? ` · ${line.slice(0, 140)}` : ''}`;
  }

  /** What a confirmed transaction did to the wallet. undefined while the node does not have it yet. */
  async effect(signature: string, owner: string, mint: string): Promise<TransactionEffect | undefined> {
    type Bal = { mint: string; owner?: string; uiTokenAmount: { amount: string } };
    type Tx = { meta: { err: unknown; preBalances: number[]; postBalances: number[]; preTokenBalances?: Bal[]; postTokenBalances?: Bal[] } | null;
      transaction: { message: { accountKeys: ({ pubkey: string } | string)[] } } };
    const r = await this.call<Tx | null>('getTransaction', [signature, { encoding: 'jsonParsed', commitment: 'confirmed', maxSupportedTransactionVersion: 1 }]);
    if (!r?.meta || r.meta.err) return undefined;
    const i = r.transaction.message.accountKeys.findIndex((k) => (typeof k === 'string' ? k : k.pubkey) === owner);
    if (i < 0) return undefined;
    const sum = (l: Bal[] = []) => l.filter((b) => b.mint === mint && b.owner === owner).reduce((s, b) => s + BigInt(b.uiTokenAmount.amount), 0n);
    return { lamports: BigInt(r.meta.postBalances[i]) - BigInt(r.meta.preBalances[i]), units: sum(r.meta.postTokenBalances) - sum(r.meta.preTokenBalances) };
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

  /**
   * Sends to every endpoint. A signed transaction has one identity: sending it again can never run it twice.
   * An RPCError means every node refused it; an HttpError means that nobody knows whether it went through.
   */
  async sendTransaction(base64Tx: string): Promise<string> {
    for (let tries = 1; ; tries++) {
      try {
        return await this.sendOnce(base64Tx);
      } catch (e) {
        // Too many requests: it was not even looked at. A short wait beats starting the whole order again.
        if (!(e instanceof HttpError && e.status === 429) || tries === SEND_TRIES || (e.retryAfterMs ?? 0) > MAX_SEND_WAIT_MS) throw e;
        await clock.sleep(e.retryAfterMs ?? 400 * tries);
      }
    }
  }

  private async sendOnce(base64Tx: string): Promise<string> {
    const params = [base64Tx, { encoding: 'base64', skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 3 }];
    let unsure: unknown;
    let refused: unknown;
    for (const endpoint of this.endpoints) {
      try {
        return await this.post<string>(endpoint, 'sendTransaction', params);
      } catch (e) {
        // A plain refusal (403, 429) never reached the network.
        if (e instanceof RPCError || !isTransient(e) || (e as HttpError).status === 429) refused = e;
        else unsure = e;
      }
    }
    throw unsure ?? refused ?? new RPCError(-1, 'aucun RPC configuré');
  }

  async status(signature: string, searchHistory = false): Promise<Confirmation> {
    const r = await this.call<{ value: ({ confirmationStatus?: string; err: unknown } | null)[] }>('getSignatureStatuses', [
      [signature], { searchTransactionHistory: searchHistory },
    ]);
    const s = r.value[0];
    if (!s) return { status: 'pending' };
    if (s.err !== null && s.err !== undefined) return { status: 'failed', reason: JSON.stringify(s.err) };
    return s.confirmationStatus === 'confirmed' || s.confirmationStatus === 'finalized' ? { status: 'confirmed' } : { status: 'pending' };
  }

  /** Waits for the chain's answer, sending the same transaction again every few seconds so it is not forgotten. */
  async waitForConfirmation(signature: string, timeoutMs = 60_000, pollMs = 700, resend?: () => Promise<unknown>, announced?: Promise<void>): Promise<Confirmation> {
    // The live connection usually hears about it first. It only triggers the question: the answer still comes from here.
    let told = false;
    const wake = announced?.then(() => { told = true; });
    const deadline = clock.now() + timeoutMs;
    let nextSend = clock.now() + 3_000;
    while (clock.now() < deadline) {
      try {
        const s = await this.status(signature);
        if (s.status !== 'pending') return s;
      } catch {
        /* the node is unreachable for now: the transaction may still be confirmed */
      }
      if (resend && clock.now() >= nextSend) {
        nextSend = clock.now() + 3_000;
        void resend().catch(() => {});
      }
      await (wake && !told ? Promise.race([clock.sleep(pollMs), wake]) : clock.sleep(told ? Math.min(pollMs, 250) : pollMs));
    }
    return { status: 'pending' };
  }
}
