import { useSyncExternalStore } from 'react';
import { makeDemoState } from '../core/demo';
import { fmtDuration, fmtPrice, fmtSignedSol, fmtSol, fmtUsdCompact, shortAddress } from '../core/format';
import type { LedgerData } from '../core/ledger';
import { computeMetrics, lastPrice } from '../core/metrics';
import { PaperTradingEngine, newPortfolio, portfolioFromJSON, portfolioToJSON, type PortfolioData } from '../core/paper';
import { entrySize, mergeSettings, scannerPasses, type AppSettings } from '../core/settings';
import type { MarketEvent } from '../core/simulator';
import { evaluateStrategy, entries, exits, gemKeeps, type StrategyEvaluation } from '../core/strategy';
import type { Position, Token, Trade, TradeReason, TradingMode } from '../core/types';
import { entryPrice, marketValue, reasonTitle, sourceBadge, startOfDay, tokenRef, uuid } from '../core/types';
import { MarketService } from '../data/market';
import { FEE_RESERVE_SOL } from '../wallet/guard';
import type { VaultBlob } from '../wallet/vault';
import { screenAwake } from './awake';
import { desktop } from './desktop';
import { LiveService } from './live';

export type Tab = 'home' | 'scanner' | 'sniper' | 'positions' | 'settings';

export type NoticeKind =
  | 'newToken' | 'opened' | 'closed' | 'takeProfit' | 'stopLoss' | 'botStarted' | 'botStopped' | 'dailyLimit' | 'error' | 'live' | 'gem';

export interface Notice {
  id: string;
  kind: NoticeKind;
  title: string;
  message: string;
  at: number;
  tokenAddress?: string;
  read: boolean;
}

export type LogKind = 'info' | 'gem' | 'entry' | 'exit' | 'blocked' | 'error';
export interface LogEntry {
  id: string;
  at: number;
  kind: LogKind;
  text: string;
}

const KEYS = { settings: 'ms.settings', paper: 'ms.paper', live: 'ms.live', vault: 'ms.vault', notices: 'ms.notices' };

function load<T>(key: string): T | undefined {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : undefined;
  } catch {
    return undefined;
  }
}

/** Root state: services, one-second loop, sniper cycle, persistence. React re-renders on `version`. */
export class AppStore {
  version = 0;
  settings: AppSettings;
  market: MarketService;
  paper: PaperTradingEngine;
  live: LiveService;

  tab: Tab = 'home';
  tokenSheet?: string;
  notificationsOpen = false;
  notices: Notice[] = [];
  toasts: Notice[] = [];
  storageWarning?: string;

  bot = {
    running: false,
    mode: 'paper' as TradingMode,
    startedAt: 0,
    entries: 0,
    exits: 0,
    log: [] as LogEntry[],
    lastEval: undefined as StrategyEvaluation | undefined,
    lastCycle: 0,
    dailyLimitDay: 0,
    spendCapDay: 0,
  };
  /** One real order at a time, from quote to confirmation. */
  private liveInFlight = false;
  private lastBalanceTry = 0;
  /** Failed or not-yet-profitable real sales wait until this time. */
  private lastTick = 0;
  private liveRetryAt = new Map<string, number>();

  private listeners = new Set<() => void>();
  private timer?: ReturnType<typeof setInterval>;
  private lastNewTokenNotice = 0;
  private dirtyPaper = false;
  private lastPaperSave = 0;

  constructor() {
    this.settings = mergeSettings(load(KEYS.settings));
    const now = Date.now();
    this.market = new MarketService(this.settings.dataSource, now);
    this.notices = (load<Notice[]>(KEYS.notices) ?? []).filter((n) => n && typeof n.title === 'string').slice(0, 100);
    const saved = load<PortfolioData>(KEYS.paper);
    let state;
    try {
      state = saved ? portfolioFromJSON(saved) : undefined;
    } catch {
      state = undefined;
    }
    if (!state) {
      // First launch: a demo history built from simulated tokens only, clearly in paper mode.
      const demoSource = this.market.source === 'simulated' ? this.market.tokens : [];
      state = makeDemoState(this.settings.simulation.startingBalanceSOL, demoSource, this.settings.execution, now);
      this.dirtyPaper = true;
    }
    this.paper = new PaperTradingEngine(state, this.settings.execution);
    this.closeOrphans(now);
    this.live = new LiveService(
      () => this.settings.live,
      (ledger, vault) => this.persistLive(ledger, vault),
      () => this.emit(),
      { ledger: load<LedgerData>(KEYS.live), vault: load<VaultBlob>(KEYS.vault) },
    );
    this.market.pinned = () =>
      new Set([...this.paper.state.ledger.openPositions, ...this.live.ledger.openPositions].map((p) => p.token.address));
    this.market.onEvents = (e) => this.handleEvents(e);
    this.market.onChange = () => this.emit();
  }

  private closeOrphans(now: number) {
    const simulated = this.market.source === 'simulated';
    if (this.paper.closeOrphans((a) => simulated && !!this.market.token(a), now)) this.dirtyPaper = true;
  }

  // React binding

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };

  getVersion = () => this.version;

  emit() {
    this.version++;
    for (const l of this.listeners) l();
  }

  // Loop

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), 1000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') this.flush();
      else this.tick();
    });
    window.addEventListener('pagehide', () => this.flush());
    if (this.live.hasWallet && this.settings.live.isEnabled) void this.live.refreshBalances();
  }

  tick(now = Date.now()) {
    const away = this.lastTick ? now - this.lastTick : 0;
    this.lastTick = now;
    if (this.bot.running && away > 20_000) this.reportPause(away);
    this.market.tick(now);
    this.paper.execution = this.settings.execution;
    if (this.live.checkSession() && this.bot.running && this.bot.mode === 'live')
      this.stopBot('Bot live arrêté : la session du wallet a expiré.');
    if (this.paper.state.ledger.trackPeaks(this.prices)) this.dirtyPaper = true;
    this.live.trackPeaks(this.prices, now);
    if (this.bot.running) this.runBotCycle(now);
    const before = this.paper.state.equityHistory.length;
    this.paper.recordEquity(this.prices, now);
    if (this.paper.state.equityHistory.length !== before) this.dirtyPaper = true;
    if (this.dirtyPaper && now - this.lastPaperSave > 3000) this.savePaper();
    this.emit();
  }

  /** The system froze the app (iPhone locked, PC asleep): nothing was watched meanwhile, so say it. */
  private reportPause(ms: number) {
    const n = (this.bot.mode === 'live' ? this.live.ledger : this.paper.state.ledger).openPositions.length;
    const text = `Le bot était en pause pendant ${fmtDuration(ms)} : ${n ? `${n} position${n > 1 ? 's' : ''} sans surveillance` : 'aucune position ouverte'}.`;
    this.log('blocked', text);
    this.notify('error', 'Bot en pause pendant votre absence', text);
  }

  get prices() {
    return this.market.prices;
  }

  metrics(now = Date.now()) {
    return computeMetrics(this.paper.state, this.prices, now);
  }

  priceOf(p: Position) {
    return this.prices[p.token.address] ?? (p.mode === 'paper' ? lastPrice(p, this.paper.state) : this.lastLivePrice(p));
  }

  private lastLivePrice(p: Position) {
    const t = [...this.live.ledger.trades].reverse().find((x) => x.positionId === p.id);
    return t?.fillPriceSOL ?? entryPrice(p);
  }

  // Persistence

  private write(key: string, value: unknown) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      this.storageWarning = undefined;
    } catch (e) {
      this.storageWarning = `Sauvegarde impossible sur cet appareil : ${(e as Error).message}`;
    }
  }

  savePaper() {
    this.write(KEYS.paper, portfolioToJSON(this.paper.state));
    this.dirtyPaper = false;
    this.lastPaperSave = Date.now();
  }

  private persistLive(ledger: LedgerData, vault: VaultBlob | undefined) {
    this.write(KEYS.live, ledger);
    if (vault) this.write(KEYS.vault, vault);
    else localStorage.removeItem(KEYS.vault);
  }

  flush() {
    if (this.dirtyPaper) this.savePaper();
    this.live.savePeaks();
  }

  updateSettings(fn: (s: AppSettings) => void) {
    const next = structuredClone(this.settings);
    fn(next);
    const sourceChanged = next.dataSource !== this.settings.dataSource;
    this.settings = mergeSettings(next);
    this.write(KEYS.settings, this.settings);
    if (sourceChanged) {
      if (this.bot.running && this.bot.mode === 'live' && this.settings.dataSource !== 'dexscreener')
        this.stopBot('Bot live arrêté : la source de données n’est plus live.');
      this.market.setSource(this.settings.dataSource);
      this.closeOrphans(Date.now());
      if (this.settings.dataSource === 'dexscreener') void this.market.refreshLive();
    }
    this.emit();
  }

  resetPaper() {
    if (this.bot.running && this.bot.mode === 'paper') this.stopBot('Compte paper réinitialisé.');
    this.paper.state = newPortfolio(this.settings.simulation.startingBalanceSOL, Date.now());
    this.savePaper();
    this.notify('closed', 'Compte paper réinitialisé', `Solde virtuel : ${fmtSol(this.settings.simulation.startingBalanceSOL, 2)} SOL`);
    this.emit();
  }

  // Notifications

  notify(kind: NoticeKind, title: string, message: string, tokenAddress?: string, toast = true) {
    const n: Notice = { id: uuid(), kind, title, message, at: Date.now(), tokenAddress, read: false };
    this.notices = [n, ...this.notices].slice(0, 100);
    this.write(KEYS.notices, this.notices);
    if (toast) {
      this.toasts = [...this.toasts, n].slice(-2);
      setTimeout(() => this.dismissToast(n.id), 3000);
    }
    this.emit();
  }

  dismissToast(id: string) {
    this.toasts = this.toasts.filter((t) => t.id !== id);
    this.emit();
  }

  get unreadCount() {
    return this.notices.filter((n) => !n.read).length;
  }

  markAllRead() {
    this.notices = this.notices.map((n) => ({ ...n, read: true }));
    this.write(KEYS.notices, this.notices);
    this.emit();
  }

  clearNotices() {
    this.notices = [];
    this.write(KEYS.notices, this.notices);
    this.emit();
  }

  // Navigation

  setTab(t: Tab) {
    this.tab = t;
    this.emit();
  }

  openToken(address?: string) {
    this.tokenSheet = address;
    if (address) {
      const t = this.market.token(address);
      if (t) this.market.track(t);
    }
    this.emit();
  }

  openSearchResult(t: Token) {
    this.market.track(t);
    this.openToken(t.address);
  }

  setNotificationsOpen(open: boolean) {
    this.notificationsOpen = open;
    if (open) this.markAllRead();
    this.emit();
  }

  // Market events

  private handleEvents(events: MarketEvent[]) {
    const now = Date.now();
    for (const e of events) {
      if (e.kind === 'newToken') {
        if (!scannerPasses(this.settings.scanner, e.token, now) || now - this.lastNewTokenNotice < 15_000) continue;
        this.lastNewTokenNotice = now;
        this.notify('newToken', `Nouveau token · ${e.token.symbol}`,
          `${e.token.name} · mcap ${fmtUsdCompact(e.token.marketCapUSD)} · ${sourceBadge[e.token.source]}`, e.token.address, this.bot.running);
      } else if (this.paper.state.ledger.openPosition(e.token.address)) {
        this.notify('stopLoss', `Liquidité retirée · ${e.token.symbol}`, 'Rug pull simulé sur un token que vous détenez.', e.token.address);
      }
    }
  }

  // Manual paper trading

  paperBuy(t: Token, amountSOL: number): Trade {
    const trade = this.paper.buy(tokenRef(t), amountSOL, t.priceSOL, 'manual', undefined, Date.now());
    this.afterPaperTrade();
    this.notify('opened', `Achat ${t.symbol}`, `${fmtSol(trade.grossSOL)} SOL @ ${fmtPrice(trade.fillPriceSOL)} · PAPER`, t.address);
    return trade;
  }

  paperSell(p: Position, fraction: number): Trade {
    const price = this.priceOf(p);
    const trade = this.paper.sellFraction(p.id, fraction, price, 'manual', Date.now());
    this.afterPaperTrade();
    const closed = this.paper.state.ledger.position(p.id)?.status === 'closed';
    this.notify('closed', closed ? `Position fermée · ${p.token.symbol}` : `Vente ${Math.round(fraction * 100)} % · ${p.token.symbol}`,
      `PNL ${fmtSignedSol(trade.realizedPNLSOL ?? 0)} SOL · PAPER`, p.token.address);
    return trade;
  }

  private afterPaperTrade() {
    this.paper.recordEquity(this.prices, Date.now(), true);
    this.savePaper();
    this.emit();
  }

  // Live trading (manual orders confirmed in the UI)

  async liveExecute(preview: Parameters<LiveService['execute']>[0], reason: TradeReason = 'manual') {
    const trade = await this.live.execute(preview, reason);
    const verb = preview.side === 'buy' ? 'ACHAT' : 'VENTE';
    this.notify('live', `LIVE ${verb} ${preview.token.symbol}`,
      preview.side === 'buy'
        ? `Dépensé ${fmtSol(trade.netSOL, 4)} SOL · tx ${shortAddress(trade.txSignature ?? '')}`
        : `Reçu ${fmtSol(trade.netSOL, 4)} SOL · PNL ${fmtSignedSol(trade.realizedPNLSOL ?? 0, 4)} SOL`,
      preview.token.address);
    return trade;
  }

  // Bot

  log(kind: LogKind, text: string) {
    this.bot.log = [{ id: uuid(), at: Date.now(), kind, text }, ...this.bot.log].slice(0, 200);
  }

  botStartBlocker(mode: TradingMode): string | undefined {
    if (!this.settings.strategy.isEnabled) return "Activez d'abord la stratégie.";
    if (mode === 'paper') return undefined;
    const l = this.settings.live;
    if (!l.isEnabled || !l.riskAcknowledged) return "Activez d'abord le trading réel dans Réglages › Wallet.";
    if (!l.allowBot) return "Autorisez d'abord le bot à trader en réel dans Réglages › Wallet.";
    if (!this.live.hasWallet) return "Importez d'abord un wallet.";
    if (this.market.source !== 'dexscreener') return 'Le bot réel a besoin de la source de données live DexScreener.';
    if (!this.live.isUnlocked) return 'Déverrouillez le wallet avec votre mot de passe.';
    return undefined;
  }

  startBot(mode: TradingMode) {
    const blocker = this.botStartBlocker(mode);
    if (blocker) {
      this.notify('error', 'Bot non démarré', blocker);
      return;
    }
    Object.assign(this.bot, { running: true, mode, startedAt: Date.now(), entries: 0, exits: 0, lastEval: undefined });
    this.liveRetryAt.clear();
    desktop?.setBotRunning(true);
    if (!desktop) screenAwake.set(true);
    this.log('info', mode === 'live' ? 'Bot démarré en LIVE (SOL réels)' : 'Bot démarré en mode paper');
    this.notify('botStarted', 'Bot sniper démarré', mode === 'live' ? `LIVE · SOL réels · wallet déverrouillé ${this.settings.live.sessionMinutes} min` : 'Mode paper · SOL virtuels');
  }

  stopBot(reason = "Arrêté par l'utilisateur") {
    if (!this.bot.running) return;
    this.bot.running = false;
    desktop?.setBotRunning(false);
    screenAwake.set(false);
    this.log('info', reason);
    this.notify('botStopped', 'Bot sniper arrêté', reason);
  }

  private notifyDailyLimit(e: StrategyEvaluation, now: number) {
    if (!e.dailyLossLimitReached || this.bot.dailyLimitDay === startOfDay(now)) return;
    this.bot.dailyLimitDay = startOfDay(now);
    this.log('blocked', 'Perte journalière max atteinte : plus de nouvelles entrées aujourd’hui');
    this.notify('dailyLimit', 'Perte journalière max atteinte', "Plus de nouvelles entrées jusqu'à demain. Les sorties continuent.");
  }

  private notifyGem(symbol: string, score: number, reasons: string[], address: string, mode: TradingMode) {
    const c = this.settings.strategy;
    this.log('gem', `${mode === 'live' ? 'LIVE ' : ''}GEM ${symbol} gardé (score ${score}/100) : ${reasons.slice(0, 3).join(', ')}`);
    this.notify('gem', `Gem potentiel · ${symbol}`,
      `Score ${score}/100. Position gardée : mise récupérée à ×${c.gemRecoverMultiple}, objectif ×${c.gemTargetMultiple}.`, address);
  }

  private runBotCycle(now: number) {
    if (this.bot.mode === 'live') return this.runLiveCycle(now);
    const s = this.paper.state;
    const evaluation = evaluateStrategy({
      config: this.settings.strategy, execution: this.settings.execution, tokens: this.market.tokens, ledger: s.ledger,
      availableSOL: s.cashSOL, equitySOL: this.metrics(now).totalValueSOL, allowEntries: true, now,
    });
    this.bot.lastEval = evaluation;
    this.bot.lastCycle = now;
    let traded = false;

    for (const a of gemKeeps(evaluation)) {
      const p = s.ledger.position(a.positionId);
      if (!p) continue;
      s.ledger.markGem(p.id, a.score, a.priceSOL, now);
      this.dirtyPaper = true;
      this.notifyGem(p.token.symbol, a.score, a.reasons, p.token.address, 'paper');
    }
    for (const a of exits(evaluation)) {
      const p = s.ledger.position(a.positionId);
      if (!p) continue;
      try {
        const t = this.paper.sellFraction(a.positionId, a.fraction, a.priceSOL, a.reason, now);
        traded = true;
        this.bot.exits++;
        const pnl = t.realizedPNLSOL ?? 0;
        this.log('exit', `${reasonTitle[a.reason]} ${p.token.symbol} : ${fmtSignedSol(pnl)} SOL`);
        this.notify(a.reason === 'stopLoss' ? 'stopLoss' : pnl > 0 ? 'takeProfit' : 'closed',
          `${reasonTitle[a.reason]} · ${p.token.symbol}`, `${a.fraction < 1 ? `${Math.round(a.fraction * 100)} % vendus` : 'Fermée'} à ${fmtPrice(t.fillPriceSOL)} · PNL ${fmtSignedSol(pnl)} SOL · PAPER`, p.token.address);
      } catch (e) {
        this.log('error', `Sortie ${p.token.symbol} échouée : ${(e as Error).message}`);
      }
    }
    this.notifyDailyLimit(evaluation, now);
    for (const a of entries(evaluation)) {
      try {
        const t = this.paper.buy(a.token, a.amountSOL, a.priceSOL, 'strategyEntry', a.signalId, now);
        traded = true;
        this.bot.entries++;
        this.log('entry', `Achat ${a.token.symbol} : ${fmtSol(a.amountSOL)} SOL @ ${fmtPrice(t.fillPriceSOL)}`);
        this.notify('opened', `Snipé ${a.token.symbol}`, `${fmtSol(a.amountSOL)} SOL @ ${fmtPrice(t.fillPriceSOL)} · PAPER`, a.token.address);
      } catch (e) {
        if ((e as { code?: string }).code === 'duplicateSignal') continue;
        this.paper.consume(a.signalId);
        this.log('error', `Entrée ${a.token.symbol} refusée : ${(e as Error).message}`);
      }
    }
    if (traded) {
      this.paper.recordEquity(this.prices, now, true);
      this.savePaper();
    }
  }

  /** Live cycle: one order at a time, on live data only. Sales always come before purchases. */
  private runLiveCycle(now: number) {
    if (this.live.isBusy || this.liveInFlight) return;
    if (this.market.source !== 'dexscreener') return this.stopBot('Bot live arrêté : la source de données n’est plus live.');
    if (!this.live.isUnlocked) return this.stopBot('Bot live arrêté : wallet verrouillé.');
    if (this.live.solBalance === undefined && now - this.lastBalanceTry > 5_000) {
      this.lastBalanceTry = now;
      void this.live.refreshBalances(); // without a balance the bot cannot size anything
    }
    const config = { ...this.settings.strategy, buyAmountSOL: Math.min(this.settings.strategy.buyAmountSOL, this.settings.live.maxTradeSOL) };
    const ledger = this.live.ledger;
    const walletSOL = this.live.solBalance ?? 0;
    const positionsValue = ledger.openPositions.reduce((s, p) => s + marketValue(p, this.prices[p.token.address] ?? entryPrice(p)), 0);
    const spendCapReached = this.live.remainingToday(now) + 1e-12 < entrySize(config);
    const evaluation = evaluateStrategy({
      config,
      // The fast sale must cover the real network fee, not the simulated one.
      execution: { slippagePercent: this.settings.execution.slippagePercent, feeSOL: this.live.maxNetworkFeeSOL },
      tokens: this.market.tokens.filter((t) => t.source === 'dexscreener'), ledger,
      availableSOL: Math.max(0, walletSOL - FEE_RESERVE_SOL), equitySOL: walletSOL + positionsValue, allowEntries: !spendCapReached, now,
    });
    this.bot.lastEval = evaluation;
    this.bot.lastCycle = now;
    this.notifyDailyLimit(evaluation, now);
    if (spendCapReached && this.bot.spendCapDay !== startOfDay(now)) {
      this.bot.spendCapDay = startOfDay(now);
      const cap = fmtSol(this.settings.live.maxDailySpendSOL, 2);
      this.log('blocked', `Plafond de dépense du jour atteint (${cap} SOL) : plus d'achats aujourd'hui, les ventes continuent`);
      this.notify('dailyLimit', 'Plafond de dépense du jour atteint', `Le bot n'achète plus au-delà de ${cap} SOL par jour. Modifiable dans Réglages › Wallet.`);
    }

    for (const g of gemKeeps(evaluation)) {
      const p = ledger.position(g.positionId);
      if (!p) continue;
      this.live.markGem(p.id, g.score, g.priceSOL, now);
      this.notifyGem(p.token.symbol, g.score, g.reasons, p.token.address, 'live');
    }

    const exit = exits(evaluation).find((x) => now >= (this.liveRetryAt.get(x.positionId) ?? 0));
    const p = exit && ledger.position(exit.positionId);
    if (exit && p) {
      void this.runLiveOrder(async () => {
        try {
          const preview = await this.live.prepareSell(p, exit.fraction, exit.priceSOL, true);
          if (!this.bot.running) return;
          // The feed can lag behind the pool: only a quote that really pays counts as a profit.
          if (exit.reason === 'quickProfit' && this.live.quotedProfitSOL(p, preview) <= 0) {
            this.liveRetryAt.set(p.id, Date.now() + 2_000);
            return;
          }
          const t = await this.liveExecute(preview, exit.reason);
          this.bot.exits++;
          this.log('exit', `LIVE ${reasonTitle[exit.reason]} ${p.token.symbol} : ${fmtSignedSol(t.realizedPNLSOL ?? 0, 4)} SOL`);
        } catch (e) {
          this.liveRetryAt.set(p.id, Date.now() + 5_000);
          this.log('error', `LIVE sortie ${p.token.symbol} échouée : ${(e as Error).message}`);
        }
      });
      return;
    }
    const entry = entries(evaluation)[0];
    const token = entry && this.market.token(entry.token.address);
    if (entry && token) {
      this.live.markProcessed(entry.signalId); // never retried, even if it fails
      void this.runLiveOrder(async () => {
        try {
          const preview = await this.live.prepareBuy(token, entry.amountSOL, true);
          if (!this.bot.running) return;
          await this.liveExecute(preview, 'strategyEntry');
          this.bot.entries++;
          this.log('entry', `LIVE achat ${token.symbol} pour ${fmtSol(entry.amountSOL, 4)} SOL`);
        } catch (e) {
          this.log('error', `LIVE entrée ${token.symbol} échouée : ${(e as Error).message}`);
        }
      });
    }
  }

  private async runLiveOrder(order: () => Promise<void>) {
    this.liveInFlight = true;
    try {
      await order();
    } finally {
      this.liveInFlight = false;
      this.emit();
    }
  }
}

export const store = new AppStore();

/** Re-renders the component whenever the store changes. */
export function useStore() {
  useSyncExternalStore(store.subscribe, store.getVersion);
  return store;
}
