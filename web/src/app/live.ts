import { PositionLedger, TradingError, type LedgerData } from '../core/ledger';
import { defaultSettings, type LiveSettings } from '../core/settings';
import type { Position, Token, TokenRef, Trade, TradeReason } from '../core/types';
import { startOfDay, tokenRef } from '../core/types';
import { WSOL_MINT } from '../data/dexscreener';
import { checkLiveBuy, checkLiveSell, checkQuote } from '../wallet/guard';
import { JupiterClient, type JupiterQuote } from '../wallet/jupiter';
import { importKeypair, type SolanaKeypair } from '../wallet/keypair';
import { SolanaRPC, type TokenBalance } from '../wallet/rpc';
import { WireTransaction, lamportsToSol, solToLamports } from '../wallet/tx';
import { openVault, sealKeypair, type VaultBlob } from '../wallet/vault';

/** A quoted real-money order waiting for confirmation. */
export interface LiveOrderPreview {
  side: 'buy' | 'sell';
  token: TokenRef;
  marketPriceSOL: number;
  quote: JupiterQuote;
  tokenDecimals: number;
  positionId?: string;
  byBot: boolean;
  quotedAt: number;
  /** Sells: whether the whole position is sold. */
  isFullExit: boolean;
}

const scale = (o: LiveOrderPreview) => 10 ** o.tokenDecimals;
/** SOL in for buys, tokens in for sells. */
export const previewInput = (o: LiveOrderPreview) => (o.side === 'buy' ? lamportsToSol(o.quote.inAmount) : Number(o.quote.inAmount) / scale(o));
/** Tokens out for buys, SOL out for sells. */
export const previewOutput = (o: LiveOrderPreview) => (o.side === 'buy' ? Number(o.quote.outAmount) / scale(o) : lamportsToSol(o.quote.outAmount));
export const previewMinimum = (o: LiveOrderPreview) =>
  o.side === 'buy' ? Number(o.quote.otherAmountThreshold) / scale(o) : lamportsToSol(o.quote.otherAmountThreshold);

export class LiveError extends Error {}

const QUOTE_MAX_AGE_MS = 20_000;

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
  isBusy = false;
  status?: string;
  private peaksDirty = false;
  private lastPeakSave = 0;

  constructor(
    private settings: () => LiveSettings,
    private persist: (ledger: LedgerData, vault: VaultBlob | undefined) => void,
    private changed: () => void,
    saved?: { ledger?: LedgerData; vault?: VaultBlob },
  ) {
    this.ledger = saved?.ledger ? PositionLedger.fromJSON(saved.ledger) : new PositionLedger('live');
    this.vault = saved?.vault;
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

  private set(status?: string) {
    this.status = status;
    this.changed();
  }

  rpc() {
    const url = this.settings().rpcURL;
    if (!/^https:\/\//.test(url)) throw new LiveError(`URL RPC invalide (https requis) : ${url}`);
    return new SolanaRPC(url);
  }

  jupiter() {
    const s = this.settings();
    if (!/^https:\/\//.test(s.jupiterBaseURL)) throw new LiveError(`URL Jupiter invalide (https requis) : ${s.jupiterBaseURL}`);
    // The keyless host has no use for a key: with one, use the main API and its own rate limit.
    const base = s.jupiterApiKey && s.jupiterBaseURL === defaultSettings.live.jupiterBaseURL ? 'https://api.jup.ag/swap/v1' : s.jupiterBaseURL;
    return new JupiterClient(base, s.jupiterApiKey);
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

  async refreshBalances() {
    if (!this.vault) return;
    try {
      const rpc = this.rpc();
      const [lamports, tokens] = await Promise.all([rpc.balanceLamports(this.vault.address), rpc.tokenBalances(this.vault.address)]);
      this.solBalance = lamportsToSol(lamports);
      this.tokenBalances = tokens;
      this.balanceError = undefined;
    } catch (e) {
      this.balanceError = (e as Error).message;
    }
    this.changed();
  }

  spentToday(now = Date.now()) {
    return this.ledger.buySpendSince(startOfDay(now));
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

  async prepareBuy(token: Token, amountSOL: number, byBot: boolean): Promise<LiveOrderPreview> {
    if (this.solBalance === undefined) await this.refreshBalances();
    const why = checkLiveBuy({
      token, amountSOL, settings: this.settings(), hasWallet: this.hasWallet, walletSOL: this.solBalance ?? 0, spentTodaySOL: this.spentToday(), byBot,
    });
    if (why) throw new LiveError(why);
    const [decimals, quote] = await Promise.all([
      this.rpc().tokenDecimals(token.address),
      this.jupiter().quote(WSOL_MINT, token.address, solToLamports(amountSOL), this.settings().slippageBps),
    ]);
    const bad = checkQuote(quote, this.settings());
    if (bad) throw new LiveError(bad);
    return {
      side: 'buy', token: tokenRef(token), marketPriceSOL: token.priceSOL, quote, tokenDecimals: decimals,
      positionId: this.ledger.openPosition(token.address)?.id, byBot, quotedAt: Date.now(), isFullExit: false,
    };
  }

  async prepareSell(position: Position, fraction: number, marketPriceSOL: number, byBot: boolean): Promise<LiveOrderPreview> {
    if (!(fraction > 0 && fraction <= 1)) throw new TradingError('invalidQuantity', 'Quantité invalide.');
    await this.refreshBalances();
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
    const quote = await this.jupiter().quote(position.token.address, WSOL_MINT, amount, this.settings().slippageBps);
    const bad = checkQuote(quote, this.settings());
    if (bad) throw new LiveError(bad);
    return {
      side: 'sell', token: position.token, marketPriceSOL, quote, tokenDecimals: bal.decimals,
      positionId: position.id, byBot, quotedAt: Date.now(), isFullExit: fraction >= 1,
    };
  }

  // Execute

  async execute(preview: LiveOrderPreview, reason: TradeReason, signalId?: string): Promise<Trade> {
    if (this.isBusy) throw new LiveError('Un autre ordre réel est en cours.');
    const session = this.session;
    if (!session || session.expiresAt <= Date.now()) throw new LiveError('Wallet verrouillé : entrez votre mot de passe.');
    const owner = this.vault?.address;
    if (!owner) throw new LiveError("Importez d'abord un wallet.");
    this.isBusy = true;
    try {
      const rpc = this.rpc();
      const jup = this.jupiter();
      const order = { ...preview };
      if (Date.now() - order.quotedAt > QUOTE_MAX_AGE_MS) {
        this.set('Actualisation de la quote…');
        order.quote = await jup.quote(order.quote.inputMint, order.quote.outputMint, order.quote.inAmount, this.settings().slippageBps);
        order.quotedAt = Date.now();
        const bad = checkQuote(order.quote, this.settings());
        if (bad) throw new LiveError(bad);
      }
      this.set('Construction du swap…');
      const [before, unsigned] = await Promise.all([
        this.balances(rpc, owner, order.token.address),
        jup.swapTransaction(order.quote, owner, this.settings().maxPriorityFeeLamports),
      ]);
      const tx = WireTransaction.fromBase64(unsigned);
      if (!tx.feePayer.every((b, i) => b === session.keypair.publicKey[i]))
        throw new LiveError("La transaction n'est pas payée par votre wallet : signature refusée.");
      tx.sign(session.keypair);
      this.set('Envoi…');
      const signature = await rpc.sendTransaction(tx.toBase64());
      this.set('Confirmation…');
      const c = await rpc.waitForConfirmation(signature);
      if (c.status === 'pending') throw new LiveError(`Envoyée mais non confirmée en 60 s. Vérifiez sur un explorateur : ${signature}`);
      if (c.status === 'failed') throw new LiveError(`Transaction échouée on-chain (${c.reason}). Signature : ${signature}`);
      let after = before;
      try {
        after = await this.balances(rpc, owner, order.token.address);
      } catch {
        /* RPC lag: fall back to the quote below */
      }
      const trade = this.record(order, before, after, signature, reason, signalId);
      this.save();
      void this.refreshBalances();
      return trade;
    } finally {
      this.isBusy = false;
      this.set(undefined);
    }
  }

  private async balances(rpc: SolanaRPC, owner: string, mint: string) {
    const [lamports, tokens] = await Promise.all([rpc.balanceLamports(owner), rpc.tokenBalances(owner)]);
    return { lamports, units: tokens.find((t) => t.mint === mint)?.amount ?? 0n };
  }

  /** Books the fill from measured balance changes, falling back to the quote when the RPC lags. */
  private record(o: LiveOrderPreview, before: { lamports: bigint; units: bigint }, after: { lamports: bigint; units: bigint }, signature: string, reason: TradeReason, signalId?: string) {
    const sc = scale(o);
    if (o.side === 'buy') {
      const received = after.units > before.units ? after.units - before.units : o.quote.outAmount;
      const gross = lamportsToSol(o.quote.inAmount);
      const spent = before.lamports > after.lamports ? lamportsToSol(before.lamports - after.lamports) : gross;
      // Everything spent beyond the swap input (network fee, priority fee, token account rent) is booked as fee.
      return this.ledger.recordBuy({
        token: o.token, quantity: Number(received) / sc, grossSOL: gross, feeSOL: Math.max(0, spent - gross),
        marketPriceSOL: o.marketPriceSOL, reason, signalId, txSignature: signature, at: Date.now(),
      });
    }
    const pos = o.positionId ? this.ledger.position(o.positionId) : undefined;
    if (!pos) throw new TradingError('positionNotFound', 'Position introuvable.');
    const soldUnits = before.units > after.units ? before.units - after.units : o.quote.inAmount;
    const quantity = o.isFullExit ? pos.quantity : Math.min(pos.quantity, Number(soldUnits) / sc);
    const gross = lamportsToSol(o.quote.outAmount);
    const received = after.lamports > before.lamports ? lamportsToSol(after.lamports - before.lamports) : gross;
    return this.ledger.recordSell({
      positionId: pos.id, quantity, grossSOL: gross, feeSOL: Math.max(0, gross - received),
      marketPriceSOL: o.marketPriceSOL, reason, txSignature: signature, at: Date.now(),
    });
  }
}
