import { PositionLedger, TradingError, type LedgerData } from '../core/ledger';
import { defaultSettings, type LiveSettings } from '../core/settings';
import type { Position, Token, TokenRef, Trade, TradeReason } from '../core/types';
import { startOfDay, tokenRef } from '../core/types';
import { WSOL_MINT } from '../data/dexscreener';
import { checkDrift, checkLiveBuy, checkLiveSell, checkQuote } from '../wallet/guard';
import { JupiterClient, type JupiterQuote } from '../wallet/jupiter';
import { importKeypair, type SolanaKeypair } from '../wallet/keypair';
import { clock } from '../wallet/http';
import { RPCError, SolanaRPC, type TokenBalance } from '../wallet/rpc';
import { WireTransaction, lamportsToSol, solToLamports } from '../wallet/tx';
import { openVault, sealKeypair, type VaultBlob } from '../wallet/vault';

/** A quoted real-money order waiting for confirmation. */
interface WalletRead {
  lamports: bigint;
  tokens: Awaited<ReturnType<SolanaRPC['tokenBalances']>>;
  /** Changes with every order: tells whether this one was alone. */
  epoch: number;
  at: number;
  /** Rank of the question, given when it was asked: answers can cross. */
  rank: number;
}

export interface LiveOrderPreview {
  side: 'buy' | 'sell';
  token: TokenRef;
  marketPriceSOL: number;
  quote: JupiterQuote;
  tokenDecimals: number;
  positionId?: string;
  byBot: boolean;
  quotedAt: number;
  /** When the decision was taken: the measured delays start there. */
  decidedAt?: number;
  /** What the wallet held just before. */
  before?: WalletRead;
  /** Sells: whether the whole position is sold. */
  isFullExit: boolean;
  urgency?: Urgency;
}

/** Getting out of a collapsing pool matters more than the price: the impact limit no longer applies, and an emergency accepts more slippage. */
export type Urgency = 'normal' | 'loss' | 'emergency';

const scale = (o: LiveOrderPreview) => 10 ** o.tokenDecimals;
/** SOL in for buys, tokens in for sells. */
export const previewInput = (o: LiveOrderPreview) => (o.side === 'buy' ? lamportsToSol(o.quote.inAmount) : Number(o.quote.inAmount) / scale(o));
/** Tokens out for buys, SOL out for sells. */
export const previewOutput = (o: LiveOrderPreview) => (o.side === 'buy' ? Number(o.quote.outAmount) / scale(o) : lamportsToSol(o.quote.outAmount));
export const previewMinimum = (o: LiveOrderPreview) =>
  o.side === 'buy' ? Number(o.quote.otherAmountThreshold) / scale(o) : lamportsToSol(o.quote.otherAmountThreshold);

export class LiveError extends Error {}

/**
 * A signed order, saved before it is sent. Until the chain says what became of it, nothing else
 * may be bought or sold on that token, even after the app was closed and opened again.
 */
export interface PendingOrder {
  signature: string;
  side: 'buy' | 'sell';
  token: TokenRef;
  sentAt: number;
  lastValidBlockHeight?: number;
  marketPriceSOL: number;
  tokenDecimals: number;
  /** Raw amounts of the quote, as text: JSON has no bigint. */
  inAmount: string;
  outAmount: string;
  positionId?: string;
  isFullExit: boolean;
  byBot: boolean;
  reason: TradeReason;
  signalId?: string;
  decidedAt?: number;
}

export interface Halt {
  at: number;
  reason: string;
}

/** Everything an order did, as measured. */
interface Effect {
  lamports: bigint;
  units: bigint;
}

const QUOTE_MAX_AGE_MS = 20_000;
/** A wallet reading this recent still describes the moment before the order. */
const READ_MAX_AGE_MS = 5_000;
/** Without a block height to compare with, a transaction unseen for this long can no longer land (a blockhash lives about 90 s). */
const EXPIRED_MS = 180_000;
const RECONCILE_EVERY_MS = 4_000;

/**
 * Real-money trading from the imported wallet: Jupiter quote → unsigned transaction → signature in
 * this browser → RPC submission → confirmation → ledger entry from measured balance changes.
 */
export class LiveService {
  ledger: PositionLedger;
  vault?: VaultBlob;
  private session?: { keypair: SolanaKeypair; expiresAt: number };
  solBalance?: number;
  tokenBalances: TokenBalance[] = [];
  balanceError?: string;
  /** Orders between their preparation and the chain's answer, by token. One per token; sales of different tokens run side by side. */
  private busy = new Map<string, { side: 'buy' | 'sell'; symbol: string; status?: string }>();
  /** Changes each time an order starts or ends: tells whether a balance read twice was moved by another order. */
  private epoch = 0;
  /** Balance answers asked before this one are out of date. */
  private balanceAsked = 0;
  private balanceFrom = 0;
  /** At most one per token. */
  pending: PendingOrder[] = [];
  /** Emergency stop: no order can be signed while it is set, except sales the user asks for. */
  halt?: Halt;
  /** Orders that failed in a row, for whatever reason. */
  failures = 0;
  rpcState: { ok?: boolean; ms?: number; error?: string } = {};
  /** Told when an order was sent, confirmed or failed. */
  onOrder: (step: 'sent' | 'confirmed' | 'failed', ms: number) => void = () => {};
  /** Resolves when the live connection hears that a transaction is confirmed. */
  announced: (signature: string) => Promise<void> | undefined = () => undefined;
  private lastReconcile = 0;
  private reconciling = false;
  private peaksDirty = false;
  private lastPeakSave = 0;

  constructor(
    private settings: () => LiveSettings,
    private persist: (ledger: LedgerData, vault: VaultBlob | undefined) => void,
    private changed: () => void,
    saved?: { ledger?: LedgerData; vault?: VaultBlob; pending?: PendingOrder[]; halt?: Halt },
    private persistOrders: (pending: PendingOrder[], halt: Halt | undefined) => void = () => {},
    /** Replaced in tests. */
    private connect: { rpc?: (urls: string[]) => SolanaRPC; jupiter?: (base: string, key: string) => JupiterClient } = {},
  ) {
    this.ledger = saved?.ledger ? PositionLedger.fromJSON(saved.ledger) : new PositionLedger('live');
    this.vault = saved?.vault;
    this.pending = Array.isArray(saved?.pending) ? saved.pending.filter((o) => o && typeof o.signature === 'string' && !!o.token?.address) : [];
    this.halt = saved?.halt && typeof saved.halt.reason === 'string' ? saved.halt : undefined;
  }

  private saveOrders() {
    this.persistOrders(this.pending, this.halt);
  }

  setHalt(halt: Halt | undefined) {
    this.halt = halt;
    this.saveOrders();
    this.changed();
  }

  pendingFor(address: string) {
    return this.pending.find((o) => o.token.address === address);
  }

  get hasWallet() {
    return !!this.vault;
  }

  get address() {
    return this.vault?.address;
  }

  get sessionExpiresAt() {
    return this.session && this.session.expiresAt > Date.now() ? this.session.expiresAt : undefined;
  }

  get isUnlocked() {
    return this.sessionExpiresAt !== undefined;
  }

  private save() {
    this.persist(this.ledger.toJSON(), this.vault);
  }

  get isBusy() {
    return this.busy.size > 0;
  }

  isBusyWith(address: string) {
    return this.busy.has(address);
  }

  /** A purchase in progress: the next one waits, so two can never spend the same SOL. */
  get isBuying() {
    return [...this.busy.values()].some((b) => b.side === 'buy');
  }

  get status() {
    const l = [...this.busy.values()].filter((b) => b.status);
    return l.length ? l.map((b) => (l.length > 1 ? `${b.symbol} : ${b.status}` : b.status)).join(' · ') : undefined;
  }

  private set(address: string, status: string) {
    const b = this.busy.get(address);
    if (b) b.status = status;
    this.changed();
  }

  rpc() {
    const { rpcURL, rpcBackupURL } = this.settings();
    // The address often holds a private key: never repeat it in a message.
    for (const url of [rpcURL, rpcBackupURL]) if (url && !/^https:\/\//.test(url)) throw new LiveError('URL RPC invalide : elle doit commencer par https://');
    const urls = [rpcURL, rpcBackupURL].filter(Boolean);
    return this.connect.rpc?.(urls) ?? new SolanaRPC(urls);
  }

  /** Can the Solana RPC be used from this app? */
  async checkRpc() {
    const start = Date.now();
    try {
      await this.rpc().slot();
      this.rpcState = { ok: true, ms: Date.now() - start };
    } catch (e) {
      this.rpcState = { ok: false, error: (e as Error).message };
    }
    this.changed();
    return this.rpcState;
  }

  /** A new address is tried at once, and the balance read again through it. */
  async rpcChanged() {
    this.rpcState = {};
    this.balanceError = undefined;
    if ((await this.checkRpc()).ok) await this.refreshBalances();
  }

  jupiter() {
    const s = this.settings();
    if (!/^https:\/\//.test(s.jupiterBaseURL)) throw new LiveError('URL Jupiter invalide : elle doit commencer par https://');
    // The keyless host has no use for a key: with one, use the main API and its own rate limit.
    const base = s.jupiterApiKey && s.jupiterBaseURL === defaultSettings.live.jupiterBaseURL ? 'https://api.jup.ag/swap/v1' : s.jupiterBaseURL;
    return this.connect.jupiter?.(base, s.jupiterApiKey) ?? new JupiterClient(base, s.jupiterApiKey);
  }

  // Wallet

  /** Parses the key or phrase. Throws a readable error. Nothing is stored. */
  preview(input: string, passphrase = '', account = 0) {
    return importKeypair(input, passphrase, account);
  }

  async importWallet(kp: SolanaKeypair, password: string) {
    this.vault = await sealKeypair(kp, password);
    this.session = undefined;
    this.solBalance = undefined;
    this.tokenBalances = [];
    this.save();
    this.changed();
  }

  removeWallet() {
    this.vault = undefined;
    this.session = undefined;
    this.solBalance = undefined;
    this.tokenBalances = [];
    this.save();
    this.changed();
  }

  async unlock(password: string) {
    if (!this.vault) throw new LiveError("Importez d'abord un wallet.");
    const kp = await openVault(this.vault, password);
    this.session = { keypair: kp, expiresAt: Date.now() + Math.max(1, this.settings().sessionMinutes) * 60_000 };
    this.changed();
  }

  lock() {
    this.session = undefined;
    this.changed();
  }

  /** Drops an expired session. Returns true if it just expired. */
  checkSession() {
    if (this.session && this.session.expiresAt <= Date.now()) {
      this.session = undefined;
      this.changed();
      return true;
    }
    return false;
  }

  /** Requests of the orders, so that the rest of the app can give way. */
  onRequest: () => void = () => {};
  private orderRpc() {
    const rpc = this.rpc();
    rpc.onRequest = () => this.onRequest();
    return rpc;
  }

  private reading?: Promise<WalletRead>;
  /** Several sales at once share one reading. `fresh`: something just changed, an earlier reading is not enough. */
  private readWallet(fresh = false): Promise<WalletRead> {
    if (this.reading && !fresh) return this.reading;
    const owner = this.vault!.address;
    const rpc = this.orderRpc();
    const epoch = this.epoch;
    const at = Date.now();
    const rank = ++this.balanceAsked;
    const p: Promise<WalletRead> = Promise.all([rpc.balanceLamports(owner), rpc.tokenBalances(owner)])
      .then(([lamports, tokens]) => ({ lamports, tokens, epoch, at, rank }))
      .finally(() => { if (this.reading === p) this.reading = undefined; });
    this.reading = p;
    return p;
  }

  async refreshBalances(fresh = true): Promise<WalletRead | undefined> {
    if (!this.vault) return;
    let read: WalletRead | undefined;
    try {
      read = await this.readWallet(fresh);
      // Answers can cross: an older one, or one from before an order was booked, never replaces a newer figure.
      if (read.rank > this.balanceFrom) {
        this.balanceFrom = read.rank;
        this.solBalance = lamportsToSol(read.lamports);
        this.tokenBalances = read.tokens;
      }
      this.balanceError = undefined;
      this.rpcState = { ...this.rpcState, ok: true, error: undefined };
    } catch (e) {
      this.balanceError = (e as Error).message;
      this.rpcState = { ok: false, error: this.balanceError };
    }
    this.changed();
    return read;
  }

  /** Purchases still waiting for the chain count as spent. */
  spentToday(now = Date.now()) {
    const waiting = this.pending.filter((o) => o.side === 'buy').reduce((s, o) => s + lamportsToSol(BigInt(o.inAmount)), 0);
    return this.ledger.buySpendSince(startOfDay(now)) + waiting;
  }

  markProcessed(signalId: string) {
    this.ledger.markProcessed(signalId);
    this.save();
  }

  /** Raises the peak of open gems. Saved at most every 5 s, since prices move constantly. */
  trackPeaks(prices: Record<string, number>, now: number) {
    if (this.ledger.trackPeaks(prices)) this.peaksDirty = true;
    if (!this.peaksDirty || now - this.lastPeakSave < 5_000) return;
    this.savePeaks(now);
  }

  savePeaks(now = Date.now()) {
    if (!this.peaksDirty) return;
    this.peaksDirty = false;
    this.lastPeakSave = now;
    this.save();
  }

  markGem(positionId: string, score: number, priceSOL: number, at: number) {
    this.ledger.markGem(positionId, score, priceSOL, at);
    this.save();
  }

  /** What a sale of `fraction` would really earn at the quoted price, worst-case priority fee included. */
  quotedProfitSOL(position: Position, preview: LiveOrderPreview, fraction = 1) {
    return previewOutput(preview) - this.maxNetworkFeeSOL - position.costBasisSOL * fraction;
  }

  get maxNetworkFeeSOL() {
    return (this.settings().maxPriorityFeeLamports + 5_000) / 1e9;
  }

  remainingToday(now = Date.now()) {
    return Math.max(0, this.settings().maxDailySpendSOL - this.spentToday(now));
  }

  // Prepare

  private slippageFor(urgency: Urgency = 'normal') {
    const bps = this.settings().slippageBps;
    return urgency === 'emergency' ? Math.min(5_000, Math.max(bps, 2_000)) : bps;
  }

  private refusePending(token: TokenRef) {
    if (this.pendingFor(token.address)) throw new LiveError(`Un ordre sur ${token.symbol} attend encore la réponse de la blockchain.`);
  }

  async prepareBuy(token: Token, amountSOL: number, byBot: boolean, maxRoundTripLossPercent = 0): Promise<LiveOrderPreview> {
    const decidedAt = Date.now();
    if (this.halt) throw new LiveError('Arrêt d’urgence actif : aucun achat possible.');
    this.refusePending(token);
    if (this.solBalance === undefined) await this.refreshBalances();
    const why = checkLiveBuy({
      token, amountSOL, settings: this.settings(), hasWallet: this.hasWallet, walletSOL: this.solBalance ?? 0, spentTodaySOL: this.spentToday(), byBot,
    });
    if (why) throw new LiveError(why);
    const jup = this.jupiter();
    const [mint, quote] = await Promise.all([
      this.orderRpc().mintInfo(token.address),
      jup.quote(WSOL_MINT, token.address, solToLamports(amountSOL), this.settings().slippageBps),
    ]);
    // Last word on the token's rules: the chain itself, just before paying.
    if (byBot) {
      const danger = !mint.mintAuthorityRevoked ? 'mint authority active' : !mint.freezeAuthorityRevoked ? 'freeze authority active' : mint.traps[0] ?? (mint.transferFeePercent > 0 ? 'taxe à chaque transfert' : undefined);
      if (danger) throw new LiveError(`Refusé par la vérification on-chain : ${danger}.`);
    }
    const decimals = mint.decimals;
    const bad = checkQuote(quote, this.settings()) ?? (byBot ? checkDrift(quote, decimals, token.priceSOL, this.settings()) : undefined);
    if (bad) throw new LiveError(bad);
    if (maxRoundTripLossPercent > 0) {
      let back;
      try {
        back = await jup.quote(token.address, WSOL_MINT, quote.outAmount, this.settings().slippageBps);
      } catch (e) {
        throw new LiveError(`Revente impossible à vérifier, achat refusé (honeypot possible) : ${(e as Error).message}`);
      }
      const loss = (1 - Number(back.outAmount) / Number(quote.inAmount)) * 100;
      if (loss > maxRoundTripLossPercent) throw new LiveError(`Revendre tout de suite ferait perdre ${loss.toFixed(0)} % : achat refusé.`);
    }
    return {
      side: 'buy', token: tokenRef(token), marketPriceSOL: token.priceSOL, quote, tokenDecimals: decimals,
      positionId: this.ledger.openPosition(token.address)?.id, byBot, quotedAt: Date.now(), decidedAt, isFullExit: false,
    };
  }

  async prepareSell(position: Position, fraction: number, marketPriceSOL: number, byBot: boolean, urgency: Urgency = 'normal'): Promise<LiveOrderPreview> {
    if (!(fraction > 0 && fraction <= 1)) throw new TradingError('invalidQuantity', 'Quantité invalide.');
    const decidedAt = Date.now();
    this.refusePending(position.token);
    const before = await this.refreshBalances(false);
    const why = checkLiveSell({ token: position.token, settings: this.settings(), hasWallet: this.hasWallet, walletSOL: this.solBalance ?? 0 });
    if (why) throw new LiveError(why);
    const bal = this.tokenBalances.find((b) => b.mint === position.token.address);
    if (!bal || bal.amount <= 0n) throw new LiveError('Ce wallet ne détient pas ce token.');
    const units = BigInt(Math.floor(position.quantity * 10 ** bal.decimals));
    let amount: bigint;
    if (fraction >= 1) {
      // The position's quantity, or the whole balance if it is smaller or within rounding of it.
      amount = bal.amount <= units + units / 1000n ? bal.amount : units;
    } else {
      const part = BigInt(Math.floor(Number(units) * fraction));
      amount = part < bal.amount ? part : bal.amount;
    }
    if (amount <= 0n) throw new TradingError('invalidQuantity', 'Quantité invalide.');
    const quote = await this.jupiter().quote(position.token.address, WSOL_MINT, amount, this.slippageFor(urgency));
    const bad = urgency === 'normal' ? checkQuote(quote, this.settings()) : undefined;
    if (bad) throw new LiveError(bad);
    return {
      side: 'sell', token: position.token, marketPriceSOL, quote, tokenDecimals: bal.decimals,
      positionId: position.id, byBot, quotedAt: Date.now(), decidedAt, before, isFullExit: fraction >= 1, urgency,
    };
  }

  // Execute

  /** Every condition checked again at the last moment, whatever was checked before. */
  private authorize(o: LiveOrderPreview): SolanaKeypair {
    const s = this.settings();
    if (!s.isEnabled || !s.riskAcknowledged) throw new LiveError('Le trading réel est désactivé. Activez-le dans Réglages › Wallet.');
    if (o.byBot && !s.allowBot) throw new LiveError("Le bot n'est pas autorisé à trader en réel.");
    if (this.halt && (o.byBot || o.side === 'buy')) throw new LiveError('Arrêt d’urgence actif : ordre refusé.');
    this.refusePending(o.token);
    if (o.side === 'buy') {
      const amount = lamportsToSol(o.quote.inAmount);
      if (amount > s.maxTradeSOL + 1e-9) throw new LiveError(`Au-dessus de votre plafond par trade (${s.maxTradeSOL.toFixed(3)} SOL).`);
      if (amount > this.remainingToday() + 1e-9) throw new LiveError('Au-dessus de votre plafond de dépense du jour.');
    }
    if (!this.session || this.session.expiresAt <= Date.now()) throw new LiveError('Wallet verrouillé : entrez votre mot de passe.');
    return this.session.keypair;
  }

  async execute(preview: LiveOrderPreview, reason: TradeReason, signalId?: string): Promise<Trade> {
    const mint = preview.token.address;
    if (this.busy.has(mint)) throw new LiveError(`Un autre ordre réel sur ${preview.token.symbol} est en cours.`);
    if (preview.side === 'buy' && this.isBuying) throw new LiveError('Un autre achat réel est en cours.');
    this.authorize(preview);
    const owner = this.vault?.address;
    if (!owner) throw new LiveError("Importez d'abord un wallet.");
    this.busy.set(mint, { side: preview.side, symbol: preview.token.symbol });
    // Read a moment ago for this very sale: no need to ask again.
    const known = preview.before && Date.now() - preview.before.at < READ_MAX_AGE_MS ? preview.before : undefined;
    let alone = this.busy.size === 1 && (!known || known.epoch === this.epoch);
    const epoch = ++this.epoch;
    const decidedAt = preview.decidedAt ?? Date.now();
    try {
      const rpc = this.orderRpc();
      const jup = this.jupiter();
      const order = { ...preview };
      if (Date.now() - order.quotedAt > QUOTE_MAX_AGE_MS) {
        this.set(mint, 'Actualisation de la quote…');
        order.quote = await jup.quote(order.quote.inputMint, order.quote.outputMint, order.quote.inAmount, this.slippageFor(order.urgency));
        order.quotedAt = Date.now();
        const bad = (order.urgency ?? 'normal') === 'normal' ? checkQuote(order.quote, this.settings()) : undefined;
        if (bad) throw new LiveError(bad);
      }
      this.set(mint, 'Construction du swap…');
      const [read, unsigned] = await Promise.all([
        known ?? this.readWallet(),
        jup.swapTransaction(order.quote, owner, this.settings().maxPriorityFeeLamports),
      ]);
      if (!known) alone &&= read.epoch === epoch;
      const before = { lamports: read.lamports, units: read.tokens.find((t) => t.mint === mint)?.amount ?? 0n };
      const tx = WireTransaction.fromBase64(unsigned.base64);
      // Settings, lock and emergency stop may have changed while waiting.
      const keypair = this.authorize(order);
      if (!tx.feePayer.every((b, i) => b === keypair.publicKey[i]))
        throw new LiveError("La transaction n'est pas payée par votre wallet : signature refusée.");
      tx.sign(keypair);
      const signed = tx.toBase64();
      this.set(mint, 'Simulation de la transaction…');
      const problem = await rpc.simulate(signed).catch((e) => {
        if (e instanceof RPCError) return undefined; // not offered by this RPC: the node still checks before accepting it
        throw e;
      });
      if (problem) throw new LiveError(`Refusée par la simulation, rien n'a été envoyé : ${problem}`);
      this.authorize(order);

      const o: PendingOrder = {
        signature: tx.signature, side: order.side, token: order.token, sentAt: Date.now(), lastValidBlockHeight: unsigned.lastValidBlockHeight,
        marketPriceSOL: order.marketPriceSOL, tokenDecimals: order.tokenDecimals, inAmount: String(order.quote.inAmount), outAmount: String(order.quote.outAmount),
        positionId: order.positionId, isFullExit: order.isFullExit, byBot: order.byBot, reason, signalId, decidedAt,
      };
      // Saved first: if the app dies now, the next start still looks for it.
      this.pending.push(o);
      this.saveOrders();
      this.set(mint, 'Envoi…');
      const heard = this.announced(o.signature);
      try {
        await rpc.sendTransaction(signed);
      } catch (e) {
        // A clear refusal: it never left. Anything else may have reached the network, so keep watching.
        if (e instanceof RPCError || (e as { status?: number }).status === 403 || (e as { status?: number }).status === 429) {
          this.forget(o);
          throw e;
        }
      }
      this.onOrder('sent', Date.now() - decidedAt);
      this.set(mint, 'Confirmation sur la blockchain…');
      const c = await rpc.waitForConfirmation(o.signature, 60_000, 700, () => rpc.sendTransaction(signed), heard);
      if (c.status === 'pending') throw new LiveError(`Pas encore confirmée par la blockchain. ${order.token.symbol} est bloqué et l'app continue de vérifier. Signature : ${o.signature}`);
      if (c.status === 'failed') {
        this.forget(o);
        throw new LiveError(`Transaction échouée on-chain (${c.reason}). Signature : ${o.signature}`);
      }
      this.onOrder('confirmed', Date.now() - decidedAt);
      const trade = this.book(o, await this.measure(rpc, owner, o, before, () => alone && epoch === this.epoch));
      this.failures = 0;
      void this.refreshBalances();
      return trade;
    } catch (e) {
      this.failures++;
      if (!this.pendingFor(mint)) this.onOrder('failed', Date.now() - decidedAt); // without an answer yet, nothing failed
      throw e;
    } finally {
      this.busy.delete(mint);
      this.epoch++;
      this.changed();
    }
  }

  private forget(o: PendingOrder) {
    this.pending = this.pending.filter((x) => x.signature !== o.signature);
    this.saveOrders();
  }

  /** The transaction's own record if the node has it, else the change of the balances. */
  private async measure(rpc: SolanaRPC, owner: string, o: PendingOrder, before?: Effect, alone = () => true): Promise<Effect | undefined> {
    for (let i = 0; i < 3; i++) {
      try {
        const e = await rpc.effect(o.signature, owner, o.token.address);
        if (e) return e;
      } catch (e) {
        if (e instanceof RPCError) break;
      }
      await clock.sleep(600);
    }
    if (!before) return undefined;
    try {
      const after = await this.balances(rpc, owner, o.token.address);
      // Another order moved the SOL balance too: only the token's own balance still says something.
      return { lamports: alone() ? after.lamports - before.lamports : 0n, units: after.units - before.units };
    } catch {
      return undefined;
    }
  }

  /**
   * Asks the chain about orders left without an answer. Returns what was settled.
   * Called every few seconds; does nothing when there is no such order.
   */
  async reconcile(now = Date.now()): Promise<{ order: PendingOrder; outcome: 'confirmed' | 'failed' | 'expired'; trade?: Trade }[]> {
    if (!this.pending.length || this.reconciling || now - this.lastReconcile < RECONCILE_EVERY_MS) return [];
    this.lastReconcile = now;
    this.reconciling = true;
    const settled: Awaited<ReturnType<LiveService['reconcile']>> = [];
    try {
      const rpc = this.rpc();
      const owner = this.vault?.address;
      for (const o of [...this.pending]) {
        if (this.busy.has(o.token.address)) continue; // still followed by the order itself
        const c = await rpc.status(o.signature, true);
        if (c.status === 'failed') {
          this.forget(o);
          settled.push({ order: o, outcome: 'failed' });
        } else if (c.status === 'confirmed') {
          settled.push({ order: o, outcome: 'confirmed', trade: this.book(o, owner ? await this.measure(rpc, owner, o) : undefined) });
        } else if (o.lastValidBlockHeight ? (await rpc.blockHeight()) > o.lastValidBlockHeight + 20 && now - o.sentAt > 60_000 : now - o.sentAt > EXPIRED_MS) {
          // Read once more: it may have landed between the two questions.
          if ((await rpc.status(o.signature, true)).status !== 'pending') continue;
          this.forget(o);
          settled.push({ order: o, outcome: 'expired' });
        }
      }
    } catch {
      /* the RPC does not answer: the orders stay locked and are asked again */
    } finally {
      this.reconciling = false;
    }
    if (settled.length) {
      void this.refreshBalances();
      this.changed();
    }
    return settled;
  }

  private async balances(rpc: SolanaRPC, owner: string, mint: string) {
    const [lamports, tokens] = await Promise.all([rpc.balanceLamports(owner), rpc.tokenBalances(owner)]);
    return { lamports, units: tokens.find((t) => t.mint === mint)?.amount ?? 0n };
  }

  /** Books a confirmed order from what it really did. The quote is used only when nothing could be measured. */
  private book(o: PendingOrder, effect: Effect | undefined): Trade {
    const sc = 10 ** o.tokenDecimals;
    const quoteIn = BigInt(o.inAmount);
    const quoteOut = BigInt(o.outAmount);
    let trade: Trade;
    if (o.side === 'buy') {
      const received = effect && effect.units > 0n ? effect.units : quoteOut;
      const gross = lamportsToSol(quoteIn);
      const spent = effect && effect.lamports < 0n ? lamportsToSol(-effect.lamports) : gross;
      // Everything spent beyond the swap input (network fee, priority fee, token account rent) is booked as fee.
      trade = this.ledger.recordBuy({
        token: o.token, quantity: Number(received) / sc, grossSOL: gross, feeSOL: Math.max(0, spent - gross),
        marketPriceSOL: o.marketPriceSOL, reason: o.reason, signalId: o.signalId, txSignature: o.signature, at: Date.now(),
      });
    } else {
      const pos = o.positionId ? this.ledger.position(o.positionId) : undefined;
      if (!pos) {
        this.forget(o);
        throw new TradingError('positionNotFound', 'Position introuvable.');
      }
      const sold = effect && effect.units < 0n ? -effect.units : quoteIn;
      // Closed only if the chain shows that everything left the wallet.
      const quantity = o.isFullExit && sold * 1000n >= quoteIn * 999n ? pos.quantity : Math.min(pos.quantity, Number(sold) / sc);
      const gross = lamportsToSol(quoteOut);
      const received = effect && effect.lamports > 0n ? lamportsToSol(effect.lamports) : gross;
      trade = this.ledger.recordSell({
        positionId: pos.id, quantity, grossSOL: Math.max(gross, received), feeSOL: Math.max(0, gross - received),
        marketPriceSOL: o.marketPriceSOL, reason: o.reason, txSignature: o.signature, at: Date.now(),
      });
    }
    this.save();
    this.forget(o);
    // The next order must not count SOL already spent: corrected here, then read again.
    this.balanceFrom = this.balanceAsked;
    this.reading = undefined; // started before this order: nobody else may share it
    if (this.solBalance !== undefined) this.solBalance = Math.max(0, this.solBalance + (effect?.lamports ? lamportsToSol(effect.lamports) : o.side === 'buy' ? -trade.netSOL : trade.netSOL));
    if (effect?.units) this.tokenBalances = this.tokenBalances.map((b) => (b.mint === o.token.address ? { ...b, amount: b.amount + effect.units > 0n ? b.amount + effect.units : 0n } : b));
    return trade;
  }
}
