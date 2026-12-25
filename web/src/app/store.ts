import { useSyncExternalStore } from 'react';
import { fmtDuration, fmtPrice, fmtSignedSol, fmtSol, fmtUsdCompact, shortAddress } from '../core/format';
import { judge, marketAlarm, positionAlarm, type Verdict } from '../core/guardian';
import { PositionLedger, type LedgerData } from '../core/ledger';
import { computeMetrics, lastPrice } from '../core/metrics';
import { PaperTradingEngine, newPortfolio, portfolioFromJSON, portfolioToJSON, withoutDemo, type PortfolioData } from '../core/paper';
import { assessOpportunity } from '../core/opportunity';
import { assessRisk } from '../core/security';
import { entrySize, mergeSettings, PUBLIC_RPC, scannerPasses, type AppSettings } from '../core/settings';
import type { MarketEvent } from '../core/simulator';
import { evaluateStrategy, entries, entryRejection, exits, gemKeeps, type StrategyEvaluation, type StrategyGate } from '../core/strategy';
import { collapsingShare, TrendTracker } from '../core/trend';
import type { Position, Token, Trade, TradeReason, TradingMode } from '../core/types';
import { entryPrice, marketValue, reasonTitle, sourceBadge, startOfDay, tokenRef, uuid } from '../core/types';
import { PUMP_MIGRATION_AUTHORITY, PUMP_MINT_AUTHORITY, type ChainEvent } from '../data/chainEvents';
import { DetectionStore, type Via } from '../data/detections';
import { MarketService } from '../data/market';
import { SecurityService } from '../data/security';
import { SolanaStream, wsFromRpc } from '../data/stream';
import type { JupToken } from '../data/jupiterTokens';
import { FEE_RESERVE_SOL } from '../wallet/guard';
import type { VaultBlob } from '../wallet/vault';
import { screenAwake } from './awake';
import { desktop } from './desktop';
import { LiveService, type Halt, type PendingOrder } from './live';

export type Tab = 'home' | 'scanner' | 'sniper' | 'positions' | 'settings';

export type NoticeKind =
  | 'newToken' | 'opened' | 'closed' | 'takeProfit' | 'stopLoss' | 'botStarted' | 'botStopped' | 'dailyLimit' | 'error' | 'live' | 'gem' | 'emergency';

export interface Notice {
  id: string;
  kind: NoticeKind;
  title: string;
  message: string;
  at: number;
  tokenAddress?: string;
  read: boolean;
}

export type LogKind = 'emergency' | 'info' | 'gem' | 'entry' | 'exit' | 'blocked' | 'error';
export interface LogEntry {
  id: string;
  at: number;
  kind: LogKind;
  text: string;
}

const KEYS = { settings: 'ms.settings', paper: 'ms.paper', live: 'ms.live', vault: 'ms.vault', notices: 'ms.notices',
  orders: 'ms.orders', tokens: 'ms.tokens', log: 'ms.log' };

const MAX_LOG = 500;
/** Pump.fun tokens all have one billion units, six decimals. */
const PUMP_SUPPLY = 1e15;
const NOTHING_HELD = new Set<string>();
const EMPTY_LEDGER = new PositionLedger('paper');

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

  // Security layer
  security = new SecurityService();
  trends = new TrendTracker();
  detections: DetectionStore;
  stream = new SolanaStream((events) => this.onChain(events), () => this.emit());
  verdicts = new Map<string, Verdict>();
  /** Why no position is being opened right now, if so. */
  pause?: string;
  errorCount = 0;
  private lastPauseLogged?: string;
  private poolOf = new Map<string, string>();
  private lastSave = { tokens: 0, log: 0 };
  private logDirty = false;
  private lastPrune = 0;
  /** Emergency sale of everything in progress. */
  sellingAll = false;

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
      state = saved ? withoutDemo(portfolioFromJSON(saved)) : undefined;
    } catch {
      state = undefined;
    }
    if (!state) {
      state = newPortfolio(this.settings.simulation.startingBalanceSOL, now);
      this.dirtyPaper = true;
    }
    this.paper = new PaperTradingEngine(state, this.settings.execution);
    this.closeOrphans(now);
    this.live = new LiveService(
      () => this.settings.live,
      (ledger, vault) => this.persistLive(ledger, vault),
      () => this.emit(),
      { ledger: load<LedgerData>(KEYS.live), vault: load<VaultBlob>(KEYS.vault), ...load<{ pending?: PendingOrder[]; halt?: Halt }>(KEYS.orders) },
      (pending, halt) => this.write(KEYS.orders, { pending, halt }),
    );
    this.detections = new DetectionStore(load(KEYS.tokens));
    this.bot.log = (load<LogEntry[]>(KEYS.log) ?? []).filter((l) => l && typeof l.text === 'string').slice(0, MAX_LOG);
    this.security.onDiscovered = (list, via) => this.onDiscovered(list, via);
    this.security.onChange = () => this.emit();
    this.syncChain();
    this.market.pinned = () =>
      new Set([...this.paper.state.ledger.openPositions, ...this.live.ledger.openPositions].map((p) => p.token.address));
    this.market.decorate = (t) => this.attachFacts(t);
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
    this.analyse(now);
    void this.settleOrders(now);
    if (this.bot.running) this.runBotCycle(now);
    const before = this.paper.state.equityHistory.length;
    this.paper.recordEquity(this.prices, now);
    if (this.paper.state.equityHistory.length !== before) this.dirtyPaper = true;
    if (this.dirtyPaper && now - this.lastPaperSave > 3000) this.savePaper();
    this.saveHistory(now);
    this.emit();
  }

  // Security layer

  /** A Solana RPC of the user's own: the public one refuses apps. */
  get hasPrivateRpc() {
    const u = this.settings.live.rpcURL;
    return u.startsWith('https://') && !u.startsWith(PUBLIC_RPC);
  }

  /** Opens or closes the live connection to the chain after a change of settings or source. */
  private syncChain() {
    const on = this.settings.dataSource === 'dexscreener' && this.hasPrivateRpc;
    this.security.mintInfo = on ? (mint) => this.live.rpc().mintInfo(mint) : undefined;
    this.stream.connect(on ? wsFromRpc(this.settings.live.rpcURL) : undefined);
  }

  /** Every second: collects the facts, scores every token, decides who is a candidate and whether buying is wise. */
  private analyse(now: number) {
    const tokens = this.market.tokens;
    const real = this.market.source === 'dexscreener';
    const held = [...this.market.pinned()];
    if (real) {
      for (const t of tokens) this.attachFacts(t); // checks finished since the last price update
      const first = [...held, ...(this.tokenSheet ? [this.tokenSheet] : [])];
      const passing = tokens.filter((t) => !entryRejection(this.settings.strategy, t, NOTHING_HELD, EMPTY_LEDGER, now))
        .sort((a, b) => (this.verdicts.get(b.address)?.opportunity.score ?? 0) - (this.verdicts.get(a.address)?.opportunity.score ?? 0));
      const worth = passing.filter((t) => !this.verdicts.get(t.address)?.risk.critical.length).map((t) => t.address);
      this.security.tick(now, [...new Set([...first, ...worth, ...tokens.map((t) => t.address)])], [...new Set([...first, ...worth])]);
      this.poolOf.clear();
      for (const a of first) {
        const pool = this.market.token(a)?.pairAddress;
        if (pool) this.poolOf.set(pool, a);
      }
      this.stream.watch([PUMP_MINT_AUTHORITY, PUMP_MIGRATION_AUTHORITY, ...this.poolOf.keys()]);
      this.stream.check(now);
    }
    this.trends.observe(tokens, (a) => this.market.token(a)?.security, now);
    this.verdicts = new Map(tokens.map((t) => [t.address, this.judgeToken(t, now)]));
    for (const t of tokens) {
      this.detections.add({ address: t.address, symbol: t.symbol, name: t.name, via: real ? 'dexscreener' : 'simulator', createdAt: t.createdAt }, now);
      const v = this.verdicts.get(t.address)!;
      const basic = entryRejection(this.settings.strategy, t, NOTHING_HELD, EMPTY_LEDGER, now);
      const reason = basic ?? v.reject;
      this.detections.update(t, { risk: v.risk.score, opportunity: v.opportunity.score, reason, status: !reason ? 'candidate' : !basic && v.waiting ? 'watching' : 'rejected' }, now);
    }
    const mode = this.bot.mode;
    const ledger = mode === 'live' ? this.live.ledger : this.paper.state.ledger;
    this.pause = this.live.halt
      ? 'arrêt d’urgence actif'
      : marketAlarm(this.settings.guard, {
          collapsing: collapsingShare(tokens, (a) => this.trends.get(a, now)), ledger, feedAgeMs: real ? this.market.feedAge(now) : 0,
          since: this.bot.running ? this.bot.startedAt : now, now,
        }) ?? (this.bot.running && mode === 'live' ? this.liveTrouble() : undefined);
    if (this.bot.running && (this.pause?.replace(/\d+/g, '#') !== this.lastPauseLogged?.replace(/\d+/g, '#'))) {
      this.log(this.pause ? 'blocked' : 'info', this.pause ? `Achats en pause : ${this.pause}. Les ventes continuent.` : 'Achats de nouveau autorisés');
    }
    this.lastPauseLogged = this.pause;
    if (now - this.lastPrune > 60_000) {
      this.lastPrune = now;
      const keep = new Set([...tokens.map((t) => t.address), ...held]);
      this.trends.keepOnly(keep);
      this.security.keepOnly(keep);
    }
  }

  private liveTrouble() {
    if (this.live.rpcState.ok === false) return 'le RPC Solana ne répond pas';
    if (this.live.failures >= 3) return `${this.live.failures} ordres réels échoués de suite, vérifiez puis relancez le bot`;
    return undefined;
  }

  private attachFacts(t: Token) {
    const f = this.security.get(t.address);
    if (!f) return;
    t.security = f;
    t.mintAuthorityRevoked = f.mintAuthorityRevoked;
    t.freezeAuthorityRevoked = f.freezeAuthorityRevoked;
    t.topHoldersPercent = f.topHoldersPercent;
    t.lpBurned = f.lpLockedPercent === undefined ? undefined : f.lpLockedPercent >= 90;
  }

  private judgeToken(t: Token, now: number): Verdict {
    const trend = this.trends.get(t.address, now);
    const risk = assessRisk(t, now, trend);
    const v = judge(this.settings.security, risk, assessOpportunity(t, risk, trend));
    if (!v.reject && this.settings.security.enabled && this.settings.security.requireFullCheck && t.source === 'dexscreener' && !this.security.isFresh(t.address, now))
      return { ...v, reject: 'rapport de sécurité en cours', waiting: true };
    return v;
  }

  verdict(t: Token): Verdict {
    return this.verdicts.get(t.address) ?? this.judgeToken(t, Date.now());
  }

  private gate(now: number): StrategyGate {
    return {
      verdict: (t) => this.verdict(t),
      alarm: (p, t) => positionAlarm(this.settings.guard, p, t, this.verdict(t).risk, this.trends.get(t.address, now), now),
      pause: this.pause,
    };
  }

  private onDiscovered(list: JupToken[], via: 'recent' | 'trending') {
    if (this.market.source !== 'dexscreener') return;
    const now = Date.now();
    const c = this.settings.strategy;
    const maxAge = c.maxTokenAgeMinutes > 0 ? c.maxTokenAgeMinutes * 60_000 : 24 * 3_600_000;
    for (const t of list) {
      const createdAt = Date.parse(t.firstPool?.createdAt ?? '') || now;
      if (via === 'trending' && now - createdAt > maxAge) continue;
      const source: Via = via === 'recent' ? 'jupiter' : 'trending';
      this.detections.add({
        address: t.id, symbol: (t.symbol ?? '???').slice(0, 20), name: (t.name ?? '').slice(0, 60), via: source, createdAt, launchpad: t.launchpad, dev: t.dev,
        initialLiquidityUSD: t.liquidity, liquidityUSD: t.liquidity, marketCapUSD: t.mcap, reason: 'liquidité trop faible',
      }, now);
      if ((t.liquidity ?? 0) >= c.minLiquidityUSD * 0.5) this.market.suggest([t.id], now);
    }
  }

  /** Events read directly on the chain, usually within a second. */
  private onChain(events: ChainEvent[]) {
    const now = Date.now();
    const created = events.find((e) => e.kind === 'create');
    if (created?.kind === 'create') {
      const buyers = new Set(events.flatMap((e) => (e.kind === 'trade' && e.side === 'buy' && e.mint === created.mint ? [e.wallet] : [])));
      this.detections.add({ address: created.mint, symbol: created.symbol || '???', name: created.name, via: 'websocket', createdAt: created.at, launchpad: 'pump.fun', dev: created.creator, reason: 'liquidité trop faible' }, now);
      this.security.put(created.mint, { checkedAt: now, sources: [], devAddress: created.creator, bundledWallets: buyers.size, launchpad: 'pump.fun' });
    }
    for (const e of events) {
      if (e.kind === 'pool') {
        this.detections.add({
          address: e.mint, symbol: '…', name: '', via: 'websocket', createdAt: e.at, launchpad: 'pump.fun', initialLiquidityUSD: e.solLiquidity * 2 * this.market.solPriceUSD,
        }, now);
        this.market.suggest([e.mint], now);
        continue;
      }
      // One transaction can go through several pools: the event says which one it is about.
      const token = e.kind === 'withdraw' ? this.poolOf.get(e.pool) : e.kind === 'trade' ? this.poolOf.get(e.pool ?? '') ?? [...this.poolOf.values()].find((a) => a === e.mint) : undefined;
      if (!token) continue;
      if (e.kind === 'withdraw') {
        this.trends.addEvent(token, { kind: 'withdraw', at: now, wallet: e.wallet, poolPercent: e.poolPercent });
      } else if (e.kind === 'trade' && e.side === 'sell' && e.reserveSOL > 0) {
        this.trends.addEvent(token, { kind: 'sell', at: now, wallet: e.wallet, sol: e.sol, poolPercent: Math.min(100, (e.sol / e.reserveSOL) * 100) });
        if (e.wallet === e.creator || e.wallet === this.security.get(token)?.devAddress)
          this.trends.addEvent(token, { kind: 'devSell', at: now, supplyPercent: (Number(e.tokens) / PUMP_SUPPLY) * 100 });
      }
    }
  }

  /** Orders whose answer was still missing: the chain has the last word. */
  private async settleOrders(now: number) {
    for (const { order, outcome, trade } of await this.live.reconcile(now)) {
      const what = `${order.side === 'buy' ? 'Achat' : 'Vente'} ${order.token.symbol}`;
      const text = outcome === 'confirmed' ? 'Confirmé par la blockchain' : outcome === 'failed' ? 'Échoué sur la blockchain, rien n’a changé' : 'Jamais arrivé sur la blockchain, rien n’a changé';
      this.log(outcome === 'confirmed' ? (order.side === 'buy' ? 'entry' : 'exit') : 'error', `LIVE ${what} : ${text.toLowerCase()}`);
      this.notify('live', `LIVE ${what}`, `${text}${trade?.realizedPNLSOL !== undefined ? ` · PNL ${fmtSignedSol(trade.realizedPNLSOL, 4)} SOL` : ''}`, order.token.address);
      if (outcome === 'confirmed' && order.side === 'buy') this.detections.bought(order.token.address);
    }
  }

  // Emergency stop

  get halt() {
    return this.live.halt;
  }

  /** Stops everything at once. Nothing is bought again until resume(), even after a restart. */
  emergencyStop(sellAll: boolean) {
    this.live.setHalt({ at: Date.now(), reason: 'Déclenché par vous' });
    this.stopBot('Arrêt d’urgence');
    this.log('emergency', `ARRÊT D’URGENCE : plus aucun achat${sellAll ? ', vente de toutes les positions' : ''}`);
    this.notify('emergency', 'Arrêt d’urgence', sellAll ? 'Bot arrêté, vente de toutes les positions en cours.' : 'Bot arrêté, plus aucun achat possible.');
    if (sellAll) void this.sellEverything();
  }

  resume() {
    this.live.setHalt(undefined);
    this.live.failures = 0;
    this.log('info', 'Arrêt d’urgence levé');
    this.emit();
  }

  /** Virtual positions at once; real ones one by one, each confirmed on chain, with up to 3 tries. */
  async sellEverything() {
    if (this.sellingAll) return;
    this.sellingAll = true;
    this.emit();
    try {
      for (const p of this.paper.state.ledger.openPositions) this.paper.sellFraction(p.id, 1, this.priceOf(p), 'emergency', Date.now());
      this.afterPaperTrade();
      const failed: string[] = [];
      for (const p of this.live.ledger.openPositions) {
        let error = 'wallet verrouillé';
        for (let i = 0; i < 3 && p.status === 'open' && this.live.isUnlocked && !this.live.pendingFor(p.token.address); i++) {
          try {
            while (this.live.isBusy) await new Promise((r) => setTimeout(r, 300));
            await this.liveExecute(await this.live.prepareSell(p, 1, this.priceOf(p), false, 'emergency'), 'emergency');
          } catch (e) {
            error = (e as Error).message;
            this.log('error', `LIVE vente d’urgence ${p.token.symbol} échouée : ${error}`);
          }
        }
        if (p.status === 'open') failed.push(`${p.token.symbol} (${error})`);
      }
      if (failed.length) this.notify('error', 'Positions réelles encore ouvertes', failed.join(' · '));
    } finally {
      this.sellingAll = false;
      this.emit();
    }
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

  private saveHistory(now: number, force = false) {
    if (this.detections.dirty && (force || now - this.lastSave.tokens > 10_000)) {
      this.lastSave.tokens = now;
      this.detections.dirty = false;
      this.write(KEYS.tokens, this.detections.toJSON());
    }
    if (this.logDirty && (force || now - this.lastSave.log > 5_000)) {
      this.lastSave.log = now;
      this.logDirty = false;
      this.write(KEYS.log, this.bot.log);
    }
  }

  /** Trades, decisions and detected tokens, for the user's own records. Contains no key and no address of a service. */
  exportHistory() {
    return JSON.stringify({
      exportedAt: new Date().toISOString(), paper: this.paper.state.ledger.toJSON(), live: this.live.ledger.toJSON(), log: this.bot.log, tokens: this.detections.toJSON(),
    }, null, 2);
  }

  flush() {
    this.saveHistory(Date.now(), true);
    if (this.dirtyPaper) this.savePaper();
    this.live.savePeaks();
  }

  updateSettings(fn: (s: AppSettings) => void) {
    const next = structuredClone(this.settings);
    fn(next);
    const sourceChanged = next.dataSource !== this.settings.dataSource;
    const { rpcURL, rpcBackupURL } = this.settings.live;
    this.settings = mergeSettings(next);
    this.write(KEYS.settings, this.settings);
    this.syncChain();
    if (rpcURL !== this.settings.live.rpcURL || rpcBackupURL !== this.settings.live.rpcBackupURL) void this.live.rpcChanged();
    if (sourceChanged) {
      this.detections.dropSimulated();
      this.verdicts.clear();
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
      else this.market.suggest([address]);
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
    if (kind === 'error') this.errorCount++;
    this.bot.log = [{ id: uuid(), at: Date.now(), kind, text: this.redact(text) }, ...this.bot.log].slice(0, MAX_LOG);
    this.logDirty = true;
  }

  clearLog() {
    this.bot.log = [];
    this.errorCount = 0;
    this.logDirty = true;
    this.emit();
  }

  /** Service keys never reach the log, whatever an error message contains. */
  private redact(text: string) {
    const { rpcURL, rpcBackupURL, jupiterApiKey } = this.settings.live;
    let out = text;
    for (const secret of [rpcURL, rpcBackupURL, jupiterApiKey]) if (secret && secret !== PUBLIC_RPC) out = out.split(secret).join('[masqué]');
    return out.replace(/(https?|wss?):\/\/[^\s?]+\?\S+/g, '[adresse masquée]');
  }

  botStartBlocker(mode: TradingMode): string | undefined {
    if (this.halt) return 'Arrêt d’urgence actif. Levez-le pour relancer le bot.';
    if (!this.settings.strategy.isEnabled) return "Activez d'abord la stratégie.";
    if (mode === 'paper') return undefined;
    const l = this.settings.live;
    if (!l.isEnabled || !l.riskAcknowledged) return "Activez d'abord le trading réel dans Réglages › Wallet.";
    if (!l.allowBot) return "Autorisez d'abord le bot à trader en réel dans Réglages › Wallet.";
    if (!this.live.hasWallet) return "Importez d'abord un wallet.";
    if (this.market.source !== 'dexscreener') return 'Le bot réel a besoin de la source de données live DexScreener.';
    if (this.live.rpcState.ok === false) return this.live.rpcState.error ?? 'Le RPC Solana ne répond pas.';
    if (!this.settings.security.enabled) return 'Réactivez l’analyse de sécurité : le bot réel ne trade pas sans elle.';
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
    this.live.failures = 0;
    this.lastPauseLogged = undefined;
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
      gate: this.gate(now),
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
        this.log(a.note ? 'emergency' : 'exit', `${reasonTitle[a.reason]} ${p.token.symbol} : ${fmtSignedSol(pnl)} SOL${a.note ? ` (${a.note})` : ''}`);
        this.notify(a.note ? 'emergency' : a.reason === 'stopLoss' ? 'stopLoss' : pnl > 0 ? 'takeProfit' : 'closed',
          `${reasonTitle[a.reason]} · ${p.token.symbol}`, `${a.fraction < 1 ? `${Math.round(a.fraction * 100)} % vendus` : 'Fermée'} à ${fmtPrice(t.fillPriceSOL)} · PNL ${fmtSignedSol(pnl)} SOL · PAPER${a.note ? ` · ${a.note}` : ''}`, p.token.address);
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
        this.detections.bought(a.token.address);
        const v = this.verdicts.get(a.token.address);
        this.log('entry', `Achat ${a.token.symbol} : ${fmtSol(a.amountSOL)} SOL @ ${fmtPrice(t.fillPriceSOL)}${v ? ` · risque ${v.risk.score}, opportunité ${v.opportunity.score}` : ''}`);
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
      gate: this.gate(now),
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

    const exit = exits(evaluation).find((x) => now >= (this.liveRetryAt.get(x.positionId) ?? 0) && !this.live.pendingFor(ledger.position(x.positionId)?.token.address ?? ''));
    const p = exit && ledger.position(exit.positionId);
    if (exit && p) {
      void this.runLiveOrder(async () => {
        try {
          const preview = await this.live.prepareSell(p, exit.fraction, exit.priceSOL, true, exit.reason === 'emergency' ? 'emergency' : exit.reason === 'stopLoss' ? 'loss' : 'normal');
          if (!this.bot.running) return;
          // The feed can lag behind the pool: only a quote that really pays counts as a profit.
          if (exit.reason === 'quickProfit' && this.live.quotedProfitSOL(p, preview) <= 0) {
            this.liveRetryAt.set(p.id, Date.now() + 2_000);
            return;
          }
          const t = await this.liveExecute(preview, exit.reason);
          this.bot.exits++;
          this.log('exit', `LIVE ${reasonTitle[exit.reason]} ${p.token.symbol} : ${fmtSignedSol(t.realizedPNLSOL ?? 0, 4)} SOL${exit.note ? ` (${exit.note})` : ''}`);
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
          const preview = await this.live.prepareBuy(token, entry.amountSOL, true, this.settings.security.maxRoundTripLossPercent);
          if (!this.bot.running) return;
          await this.liveExecute(preview, 'strategyEntry');
          this.bot.entries++;
          this.detections.bought(token.address);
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
