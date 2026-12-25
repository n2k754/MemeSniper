import { useSyncExternalStore } from 'react';
import { fmtDuration, fmtPrice, fmtSignedSol, fmtSol, fmtUsdCompact, shortAddress } from '../core/format';
import { judge, marketAlarm, positionAlarm, type Verdict } from '../core/guardian';
import { PositionLedger, type LedgerData } from '../core/ledger';
import { Perf } from '../core/perf';
import { priorityOf } from '../core/queue';
import { computeMetrics, lastPrice } from '../core/metrics';
import { PaperTradingEngine, newPortfolio, portfolioFromJSON, portfolioToJSON, withoutDemo, type PortfolioData } from '../core/paper';
import { assessOpportunity } from '../core/opportunity';
import { assessRisk, factsOf } from '../core/security';
import { entrySize, mergeSettings, PUBLIC_RPC, scannerPasses, type AppSettings } from '../core/settings';
import type { MarketEvent } from '../core/simulator';
import { evaluateStrategy, entries, entryRejection, exits, gemKeeps, type StrategyEvaluation, type StrategyGate } from '../core/strategy';
import { collapsingShare, TrendTracker } from '../core/trend';
import type { Position, Token, Trade, TradeReason, TradingMode } from '../core/types';
import { entryPrice, marketValue, reasonTitle, sourceBadge, startOfDay, tokenRef, uuid } from '../core/types';
import { PUMP_MIGRATION_AUTHORITY, PUMP_MINT_AUTHORITY, type ChainEvent } from '../data/chainEvents';
import { ChainChecks } from '../data/chainChecks';
import { WSOL_MINT } from '../data/dexscreener';
import { DetectionStore, type Via } from '../data/detections';
import { AnalysisEngine, NotListedError } from '../data/engine';
import { FreshPools } from '../data/freshPools';
import { MarketService } from '../data/market';
import { PriceCheck } from '../data/priceCheck';
import { recover } from '../data/recovery';
import { SecurityService } from '../data/security';
import { SolanaStream, wsFromRpc, type Gap } from '../data/stream';
import type { JupToken } from '../data/jupiterTokens';
import { FEE_RESERVE_SOL } from '../wallet/guard';
import { jupiterGate } from '../wallet/jupiter';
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
  /** Errors: where it happened, for the exported history. */
  code?: string;
}

const KEYS = { settings: 'ms.settings', paper: 'ms.paper', live: 'ms.live', vault: 'ms.vault', notices: 'ms.notices',
  orders: 'ms.orders', tokens: 'ms.tokens', log: 'ms.log', queue: 'ms.queue' };

const MAX_LOG = 500;
/** Pump.fun tokens all have one billion units, six decimals. */
const PUMP_SUPPLY = 1e15;
const PUMP_DECIMALS = 6;
/** Several results can arrive within milliseconds: they are decided on together. */
const DECIDE_GAP_MS = 50;
/** Background results refresh the screen at most this often. */
const PAINT_MS = 100;
/** Transactions read again after a cut, per address. */
const RECOVER_MAX = { launches: 100, pool: 30 };
const RECOVER_TRIES = 3;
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
  /** Real orders in progress from quote to confirmation, by token: sales side by side, purchases one after the other. */
  private liveOrders = new Map<string, 'buy' | 'sell'>();
  private lastBalanceTry = 0;
  /** Failed or not-yet-profitable real sales wait until this time. */
  private lastTick = 0;
  private liveRetryAt = new Map<string, number>();

  // Security layer
  security = new SecurityService();
  trends = new TrendTracker();
  detections: DetectionStore;
  stream = new SolanaStream((events) => this.onChain(events), () => this.streamChanged());
  /** Measured in this session, never estimated. */
  perf = new Perf();
  engine: AnalysisEngine;
  /** First final answer given to each token of this session. */
  private decided = new Map<string, 'approved' | 'rejected'>();
  private detectedAt = new Map<string, number>();
  /** Tokens whose first final answer is still to come: its delay is measured. */
  private awaiting = new Set<string>();
  private decideTimer?: ReturnType<typeof setTimeout>;
  private lastDecide = 0;
  private watchTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private paintTimer?: ReturnType<typeof setTimeout>;
  verdicts = new Map<string, Verdict>();
  /** Why no position is being opened right now, if so. */
  pause?: string;
  errorCount = 0;
  private lastPauseLogged?: string;
  /** Pools listened to → their token: open positions, the token on screen, pools that just opened. */
  private poolOf = new Map<string, string>();
  private fresh = new FreshPools();
  private priceCheck = new PriceCheck(
    (a, now) => this.market.isReal(a, now),
    (a) => this.stream.state === 'live' && this.market.token(a)?.dexId === 'pumpswap',
    () => { try { return this.live.jupiter().isFree; } catch { return false; } }, // the address of the service is a setting
    (a) => this.quotePrice(a),
  );
  private lastSave = { tokens: 0, log: 0, queue: 0 };
  private queueSaved = '';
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
    this.security.onChange = () => this.paint();
    this.security.onLooked = (list) => {
      for (const t of list) {
        const d = this.detections.get(t.id);
        if (d?.symbol === '…' && t.symbol) Object.assign(d, { symbol: t.symbol.slice(0, 20), name: (t.name ?? '').slice(0, 60) });
      }
    };
    this.engine = new AnalysisEngine(() => this.settings.engine, this.market, this.security, this.perf, {
      scored: (a) => this.scored(a),
      promising: (a) => this.promising(a),
      priority: (a) => this.priorityOf(a),
      failed: (a, step, e, timedOut) => this.analysisFailed(a, step, e, timedOut),
      lost: (a) => {
        const d = this.detections.get(a);
        this.log('error', `Analyse abandonnée, file saturée : ${d?.symbol ?? shortAddress(a)}`, 'queue.lost');
      },
    }, () => this.settings.security.requireReport);
    this.live.onRequest = () => this.engine.chain?.giveWay();
    this.live.onOrder = (step, ms) => {
      if (step === 'sent') this.perf.count('orders');
      if (step === 'sent') this.perf.time('send', ms);
      if (step === 'confirmed') this.perf.time('confirm', ms);
      if (step === 'failed') this.perf.count('orderFailures');
    };
    this.live.announced = (sig) => this.stream.confirmation(sig);
    this.stream.onGap = (address, gap) => void this.recoverGap(address, gap);
    this.syncChain();
    this.market.pinned = () =>
      new Set([...this.paper.state.ledger.openPositions, ...this.live.ledger.openPositions].map((p) => p.token.address));
    // Only PumpSwap trades are read: silence means nothing in the other kinds of pool.
    this.market.hearingSince = (a) => { const t = this.market.token(a); return t?.dexId === 'pumpswap' ? this.stream.hearingSince(t.pairAddress) : undefined; };
    this.market.freshPool = (a) => this.fresh.poolOf(a);
    this.market.onListed = (a, t) => {
      const d = this.detections.get(a);
      if (d && t.symbol) Object.assign(d, { symbol: t.symbol.slice(0, 20), name: t.name.slice(0, 60) });
      if (t.pairAddress) this.fresh.close(t.pairAddress);
    };
    this.market.decorate = (t) => this.attachFacts(t);
    this.market.onEvents = (e) => this.handleEvents(e);
    this.market.onChange = () => this.paint();
    if (this.settings.dataSource === 'dexscreener') {
      const n = this.engine.restore(load(KEYS.queue));
      if (n) this.log('info', `${n} token${n > 1 ? 's' : ''} repris de la file d’attente précédente`);
    }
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

  /** For what happens in the background: many results in a row redraw the screen once. */
  private paint() {
    this.paintTimer ??= setTimeout(() => {
      this.paintTimer = undefined;
      this.emit();
    }, PAINT_MS);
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
    // Each part on its own: a fault in one never stops the surveillance of the positions.
    this.shareJupiter();
    this.guarded('marché', () => this.market.tick(now));
    this.paper.execution = this.settings.execution;
    if (this.live.checkSession() && this.bot.running && this.bot.mode === 'live')
      this.stopBot('Bot live arrêté : la session du wallet a expiré.');
    if (this.paper.state.ledger.trackPeaks(this.prices)) this.dirtyPaper = true;
    this.live.trackPeaks(this.prices, now);
    this.guarded('analyse', () => this.analyse(now));
    void this.settleOrders(now);
    if (this.bot.running) this.guarded('décision', () => this.runBotCycle(now));
    const before = this.paper.state.equityHistory.length;
    this.guarded('total', () => this.paper.recordEquity(this.prices, now));
    if (this.paper.state.equityHistory.length !== before) this.dirtyPaper = true;
    if (this.dirtyPaper && now - this.lastPaperSave > 3000) this.savePaper();
    this.saveHistory(now);
    this.emit();
  }

  private lastFault?: string;
  /** While real orders may leave, they keep most of the Jupiter allowance; otherwise the analysis uses it. */
  private shareJupiter() {
    jupiterGate.background = this.bot.running && this.bot.mode === 'live' && !this.settings.live.jupiterApiKey ? 2 : 4;
  }

  private guarded(step: string, run: () => void) {
    try {
      run();
    } catch (e) {
      const text = `Erreur interne (${step}) : ${(e as Error).message}`;
      // The same fault comes back every second: said once.
      if (text !== this.lastFault) this.log('error', text, `loop.${step}`);
      this.lastFault = text;
    }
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
    this.engine.chain = on ? (this.engine.chain ?? new ChainChecks(() => this.live.rpc(), () => this.settings.engine.rpcPerSecond, (ms) => this.perf.time('rpc', ms))) : undefined;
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
      this.security.tick(now, [...new Set([...first, ...this.fresh.entries(now).map(([, mint]) => mint), ...worth, ...tokens.map((t) => t.address)])]);
      for (const t of tokens) this.submit(t.address, t.pairAddress);
      this.engine.refresh([...new Set([...first, ...worth])], now);
      this.listen(now);
      this.stream.check(now);
    }
    this.trends.observe(tokens, (a) => this.market.token(a)?.security, now);
    const kept = new Set(tokens.map((t) => t.address));
    for (const a of this.verdicts.keys()) if (!kept.has(a)) this.verdicts.delete(a);
    for (const t of tokens) {
      const started = performance.now();
      this.detect({ address: t.address, symbol: t.symbol, name: t.name, via: real ? 'dexscreener' : 'simulator', createdAt: t.createdAt }, now);
      const first = !real && !this.decided.has(t.address);
      this.score(t, now);
      if (first) {
        this.perf.count('analysed');
        this.perf.time('analysis', performance.now() - started);
      }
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
      const known = (a: string) => keep.has(a) || !!this.detections.get(a);
      for (const m of [this.decided, this.detectedAt, this.awaiting]) for (const a of m.keys()) if (!known(a)) m.delete(a);
    }
  }

  // Analysis of new tokens: started by each event, not by the clock

  /** Registers a token at once, whatever is known about it. Returns true the first time. */
  private detect(d: Parameters<DetectionStore['add']>[0], now: number) {
    const isNew = this.detections.add(d, now);
    if (isNew) {
      this.perf.count('detected');
      this.detectedAt.set(d.address, now);
      this.awaiting.add(d.address);
    }
    return isNew;
  }

  private submitted = new Set<string>();
  /** Puts a token in line once per session; the regular refresh keeps it up to date afterwards. */
  private submit(address: string, pool?: string) {
    if (this.submitted.has(address)) return;
    this.submitted.add(address);
    if (this.submitted.size > 20_000) this.submitted = new Set([...this.submitted].slice(10_000));
    this.engine.submit(address, this.detectedAt.get(address) ?? Date.now(), pool);
  }

  private priorityOf(address: string) {
    const t = this.market.token(address);
    const d = this.detections.get(address);
    const v = this.verdicts.get(address);
    return priorityOf({
      now: Date.now(), createdAt: t?.createdAt ?? d?.createdAt, liquidityUSD: t?.liquidityUSD ?? d?.initialLiquidityUSD, minLiquidityUSD: this.settings.strategy.minLiquidityUSD,
      txns5m: t && t.txns5m.buys + t.txns5m.sells, risk: v?.risk.score, critical: !!v?.risk.critical.length, topHoldersPercent: t?.topHoldersPercent,
      opportunity: v?.opportunity.score, held: this.market.pinned().has(address),
    });
  }

  private promising(address: string) {
    const t = this.market.token(address);
    return !!t && !entryRejection(this.settings.strategy, t, NOTHING_HELD, EMPTY_LEDGER, Date.now()) && !this.verdicts.get(address)?.risk.critical.length;
  }

  /** Verdict of one token from everything known right now. Returns true when it is final. */
  private score(t: Token, now: number): boolean {
    const v = this.judgeToken(t, now);
    this.verdicts.set(t.address, v);
    const basic = entryRejection(this.settings.strategy, t, NOTHING_HELD, EMPTY_LEDGER, now);
    const reason = (v.risk.critical.length ? v.reject : undefined) ?? basic ?? v.reject;
    // Checks still running, or a pool open for a few seconds: not an answer yet.
    const provisional = !v.risk.critical.length && (basic ? this.fresh.isYoung(t.address, now) : !!v.waiting);
    this.detections.update(t, { risk: v.risk.score, opportunity: v.opportunity.score, reason, status: !reason ? 'candidate' : provisional ? 'watching' : 'rejected' }, now);
    if (provisional) return false;
    const answer = reason ? 'rejected' : 'approved';
    const before = this.decided.get(t.address);
    if (this.awaiting.delete(t.address)) this.perf.time('decision', now - (this.detectedAt.get(t.address) ?? now));
    // Counted once per token, and once more if it becomes a candidate later.
    if (!before || (before === 'rejected' && answer === 'approved')) {
      this.decided.set(t.address, answer);
      this.perf.count(answer);
    }
    return true;
  }

  /** A check answered: scored at once, and acted on without waiting for the next second. */
  private scored(address: string): boolean {
    const t = this.market.token(address);
    if (!t) return !!this.riskOfFacts(address);
    this.attachFacts(t);
    const now = Date.now();
    this.trends.observe([t], () => t.security, now);
    const final = this.score(t, now);
    if (final && !this.verdicts.get(address)?.reject) this.decideSoon();
    this.paint();
    // Only a disqualifying sign is worth stopping the other checks for.
    return !!this.verdicts.get(address)?.risk.critical.length;
  }

  /** Not on any market yet, but its rules alone already disqualify it. */
  private riskOfFacts(address: string) {
    const f = this.security.get(address);
    const d = this.detections.get(address);
    if (!f || !d) return undefined;
    const why = f.mintAuthorityRevoked === false ? 'mint authority active' : f.freezeAuthorityRevoked === false ? 'freeze authority active' : f.traps?.[0];
    if (why && this.awaiting.delete(address)) {
      if (!this.decided.has(address)) this.perf.count('rejected');
      this.decided.set(address, 'rejected');
      this.perf.time('decision', Date.now() - (this.detectedAt.get(address) ?? d.detectedAt));
      Object.assign(d, { status: 'rejected', reason: why, updatedAt: Date.now() });
      this.detections.dirty = true;
    }
    return why;
  }

  private decideSoon() {
    if (!this.bot.running || this.decideTimer) return;
    this.decideTimer = setTimeout(() => {
      this.decideTimer = undefined;
      this.lastDecide = Date.now();
      if (this.bot.running) this.guarded('décision', () => this.runBotCycle(Date.now()));
      this.paint();
    }, Math.max(0, this.lastDecide + DECIDE_GAP_MS - Date.now()));
  }

  private analysisFailed(address: string, step: 'analyse' | 'rapport', e: Error, timedOut: boolean) {
    const d = this.detections.get(address);
    if (e instanceof NotListedError) {
      // Followed by the regular refresh, which submits it again as soon as a market lists it.
      this.submitted.delete(address);
      if (d && d.status === 'watching') d.reason = e.message;
      return;
    }
    if (step === 'analyse') setTimeout(() => this.submitted.delete(address), 30_000); // tried again later: never dropped
    this.log('error', `${step === 'rapport' ? 'Rapport de sécurité' : 'Analyse'} ${d?.symbol ?? shortAddress(address)} : ${e.message}`, `${step}.${timedOut ? 'timeout' : 'failed'}`);
  }

  private streamState = '';
  private streamChanged() {
    const { state, lastError } = this.stream;
    if (state === 'retrying' && this.streamState === 'live') this.log('error', `Connexion en direct perdue (${lastError}), reconnexion en cours`, 'stream.lost');
    this.streamState = state;
    this.paint();
  }

  /** The live connection is back: what happened meanwhile is read again. */
  private async recoverGap(address: string, gap: Gap, attempt = 1): Promise<void> {
    const chain = this.engine.chain;
    if (!chain) return;
    const launches = address === PUMP_MINT_AUTHORITY || address === PUMP_MIGRATION_AUTHORITY;
    const what = address === PUMP_MINT_AUTHORITY ? 'créations' : address === PUMP_MIGRATION_AUTHORITY ? 'nouveaux pools' : 'transactions d’une position';
    try {
      const r = await recover(this.live.rpc(), this.stream, address, gap, launches ? RECOVER_MAX.launches : RECOVER_MAX.pool, chain.slot);
      if (r.recovered) this.perf.count('recovered', r.recovered);
      if (r.missed) this.perf.count('lost', r.missed);
      if (r.recovered || r.missed)
        this.log(r.missed ? 'error' : 'info', `Après la coupure : ${r.recovered} ${what} récupérées${r.missed ? `, ${r.missed} non relues` : ''}`, 'stream.recovered');
    } catch (e) {
      if (attempt < RECOVER_TRIES) {
        await new Promise((r) => setTimeout(r, 2_000 * attempt));
        return this.recoverGap(address, gap, attempt + 1);
      }
      this.log('error', `Impossible de relire les ${what} manquées pendant la coupure : ${(e as Error).message}`, 'stream.recovery_failed');
    }
  }

  /** What the real market pays right now for the amount at stake. Asks for a price only: nothing is signed or sent. */
  private async quotePrice(address: string) {
    const decimals = this.security.get(address)?.decimals ?? (address.endsWith('pump') ? PUMP_DECIMALS : undefined);
    if (decimals === undefined) return;
    const p = this.paper.state.ledger.openPosition(address);
    const units = 10 ** decimals;
    const q = p
      ? await this.live.jupiter().quote(address, WSOL_MINT, BigInt(Math.floor(p.quantity * units)), this.settings.live.slippageBps)
      : await this.live.jupiter().quote(WSOL_MINT, address, BigInt(Math.round(entrySize(this.settings.strategy) * 1e9)), this.settings.live.slippageBps);
    const price = p ? Number(q.outAmount) / 1e9 / (Number(q.inAmount) / units) : Number(q.inAmount) / 1e9 / (Number(q.outAmount) / units);
    const now = Date.now();
    if (this.market.livePrice(address, price, now, 'quote')) this.watchSoon(address, now);
  }

  private listen(now: number) {
    this.poolOf.clear();
    for (const [pool, mint] of this.fresh.entries(now)) this.poolOf.set(pool, mint);
    for (const a of [...this.market.pinned(), ...(this.bot.running ? this.priceCheck.wanted(now) : []), ...(this.tokenSheet ? [this.tokenSheet] : [])]) {
      const pool = this.market.token(a)?.pairAddress;
      if (pool) this.poolOf.set(pool, a);
    }
    this.stream.watch([PUMP_MINT_AUTHORITY, PUMP_MIGRATION_AUTHORITY, ...this.poolOf.keys()]);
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
    const v = judge(this.settings.security, risk, assessOpportunity(t, risk, trend), factsOf(t));
    if (!v.reject && this.settings.security.enabled && this.settings.security.requireFullCheck && t.source === 'dexscreener' && !this.security.isFresh(t.address, now, this.settings.security.requireReport))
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
      // Real orders get their own quote before leaving, and a real sale must not wait.
      priceReady: (a, why) => (this.bot.mode === 'live' && why !== 'entry') || this.priceCheck.ready(a, now, why === 'loss'),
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
      this.detect({
        address: t.id, symbol: (t.symbol ?? '???').slice(0, 20), name: (t.name ?? '').slice(0, 60), via: source, createdAt, launchpad: t.launchpad, dev: t.dev,
        initialLiquidityUSD: t.liquidity, liquidityUSD: t.liquidity, marketCapUSD: t.mcap, reason: 'liquidité trop faible',
      }, now);
      if ((t.liquidity ?? 0) >= c.minLiquidityUSD * 0.5) {
        this.market.suggest([t.id], now);
        this.submit(t.id, t.firstPool?.id);
      }
    }
  }

  /** Events read directly on the chain, usually within a second. */
  private onChain(events: ChainEvent[]) {
    const now = Date.now();
    const created = events.find((e) => e.kind === 'create');
    if (created?.kind === 'create') {
      const buyers = new Set(events.flatMap((e) => (e.kind === 'trade' && e.side === 'buy' && e.mint === created.mint ? [e.wallet] : [])));
      if (this.detect({ address: created.mint, symbol: created.symbol || '???', name: created.name, via: 'websocket', createdAt: created.at, launchpad: 'pump.fun', dev: created.creator, reason: 'liquidité trop faible' }, now)) {
        // Still on the launch curve, no pool to trade in: refused on the spot, analysed when its pool opens.
        this.perf.count('rejected');
        this.decided.set(created.mint, 'rejected');
        this.awaiting.delete(created.mint);
      }
      this.security.put(created.mint, { checkedAt: now, sources: [], devAddress: created.creator, bundledWallets: buyers.size, launchpad: 'pump.fun' });
    }
    for (const e of events) {
      if (e.kind === 'pool') {
        const known = this.detections.get(e.mint);
        this.detect({
          address: e.mint, symbol: '…', name: '', via: 'websocket', createdAt: e.at, launchpad: 'pump.fun', initialLiquidityUSD: e.solLiquidity * 2 * this.market.solPriceUSD,
        }, now);
        if (known) known.initialLiquidityUSD = e.solLiquidity * 2 * this.market.solPriceUSD;
        // Its opening is what matters: the delay to the decision counts from here, not from its creation.
        this.detectedAt.set(e.mint, now);
        this.awaiting.add(e.mint);
        this.market.suggest([e.mint], now);
        this.security.hurry();
        this.fresh.open(e.pool, e.mint, e.solLiquidity, e.at, now);
        this.listen(now);
        this.submit(e.mint, e.pool);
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
      if (e.kind === 'trade' && e.pool && this.poolOf.get(e.pool) === token) {
        const decimals = this.security.get(token)?.decimals ?? (token.endsWith('pump') || this.fresh.mintOf(e.pool) ? PUMP_DECIMALS : undefined);
        if (decimals !== undefined) {
          const scale = 10 ** decimals / 1e9;
          this.fresh.trade(e, scale);
          if (e.priceAfter) this.market.livePrice(token, e.priceAfter * scale, now);
        }
      }
      this.watchSoon(token, now);
    }
  }

  /** Something happened in the pool of an open position: that position is checked now, alone. */
  private watchSoon(address: string, since: number) {
    if (this.watchTimers.has(address)) return;
    this.watchTimers.set(address, setTimeout(() => {
      this.watchTimers.delete(address);
      const held = this.market.pinned().has(address);
      this.guarded('surveillance', () => this.checkPosition(address, Date.now()));
      if (held) this.perf.time('watch', Date.now() - since);
      this.paint();
    }, DECIDE_GAP_MS));
  }

  private checkPosition(address: string, now: number) {
    this.observeFresh(address, now);
    const t = this.market.token(address);
    if (!t) return;
    this.attachFacts(t);
    this.trends.observe([t], () => t.security, now);
    this.score(t, now);
    if (!this.market.pinned().has(address)) {
      this.engine.askReport(address);
      if (!this.verdicts.get(address)?.reject) this.decideSoon();
    } else if (this.bot.running) this.runBotCycle(now, t);
  }

  /** A pool too recent for the market sites: its own trades make its market data. */
  private observeFresh(address: string, now: number) {
    const pool = this.fresh.poolOf(address);
    if (!pool) return;
    const d = this.detections.get(address);
    const t = this.fresh.token(pool, this.market.solPriceUSD, this.security.get(address)?.supply ?? PUMP_SUPPLY / 10 ** PUMP_DECIMALS, {
      symbol: d?.symbol && d.symbol !== '…' ? d.symbol : address.slice(0, 4), name: d?.name ?? '', detectedAt: this.detectedAt.get(address) ?? now,
    });
    if (t) this.market.observe(t, now);
  }

  /** Orders whose answer was still missing: the chain has the last word. */
  private async settleOrders(now: number) {
    for (const { order, outcome, trade } of await this.live.reconcile(now)) {
      const what = `${order.side === 'buy' ? 'Achat' : 'Vente'} ${order.token.symbol}`;
      const text = outcome === 'confirmed' ? 'Confirmé par la blockchain' : outcome === 'failed' ? 'Échoué sur la blockchain, rien n’a changé' : 'Jamais arrivé sur la blockchain, rien n’a changé';
      this.log(outcome === 'confirmed' ? (order.side === 'buy' ? 'entry' : 'exit') : 'error', `LIVE ${what} : ${text.toLowerCase()}`);
      this.notify('live', `LIVE ${what}`, `${text}${trade?.realizedPNLSOL !== undefined ? ` · PNL ${fmtSignedSol(trade.realizedPNLSOL, 4)} SOL` : ''}`, order.token.address);
      if (outcome === 'confirmed' && order.side === 'buy') this.countBuy(order.token.address);
      if (outcome === 'confirmed' && order.decidedAt) this.perf.time('confirm', Date.now() - order.decidedAt);
      if (outcome !== 'confirmed') this.perf.count('orderFailures');
    }
  }

  private countBuy(address: string) {
    this.detections.bought(address);
    this.perf.count('buys');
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

  /** Virtual positions at once; real ones side by side, each confirmed on chain, with up to 3 tries. */
  async sellEverything() {
    if (this.sellingAll) return;
    this.sellingAll = true;
    this.emit();
    try {
      for (const p of this.paper.state.ledger.openPositions) this.paper.sellFraction(p.id, 1, this.priceOf(p), 'emergency', Date.now());
      this.afterPaperTrade();
      const failed: string[] = [];
      const left = [...this.live.ledger.openPositions];
      const sell = async (p: Position) => {
        let error = 'wallet verrouillé';
        for (let i = 0; i < 3 && p.status === 'open' && this.live.isUnlocked && !this.live.pendingFor(p.token.address); i++) {
          try {
            while (this.live.isBusyWith(p.token.address)) await new Promise((r) => setTimeout(r, 300));
            if (p.status !== 'open') break;
            await this.liveExecute(await this.live.prepareSell(p, 1, this.priceOf(p), false, 'emergency'), 'emergency');
          } catch (e) {
            error = (e as Error).message;
            this.log('error', `LIVE vente d’urgence ${p.token.symbol} échouée : ${error}`, 'order.emergency');
          }
        }
        if (p.status === 'open') failed.push(`${p.token.symbol} (${error})`);
      };
      const worker = async () => { for (let p = left.shift(); p; p = left.shift()) await sell(p); };
      await Promise.all(Array.from({ length: Math.min(left.length, this.settings.engine.parallelOrders) }, worker));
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
    // What is still waiting survives a closed window.
    if (this.market.source === 'dexscreener' && (force || now - this.lastSave.queue > 5_000)) {
      this.lastSave.queue = now;
      const waiting = this.engine.toJSON();
      const who = waiting.map((j) => j.address).join();
      if (who !== this.queueSaved) {
        this.queueSaved = who;
        this.write(KEYS.queue, waiting);
      }
    }
  }

  /** Trades, decisions and detected tokens, for the user's own records. Contains no key and no address of a service. */
  exportHistory() {
    return JSON.stringify({
      exportedAt: new Date().toISOString(), paper: this.paper.state.ledger.toJSON(), live: this.live.ledger.toJSON(), performance: this.perf.toJSON(), log: this.bot.log, tokens: this.detections.toJSON(),
    }, null, 2);
  }

  flush() {
    this.saveHistory(Date.now(), true);
    if (this.dirtyPaper) this.savePaper();
    this.live.savePeaks();
  }

  /** Clean shutdown: nothing new starts, everything known is written. Orders already sent stay on record and are checked at the next start. */
  shutdown() {
    this.bot.running = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.flush();
    this.engine.stop();
    this.stream.stop();
    for (const t of [this.decideTimer, this.paintTimer, ...this.watchTimers.values()]) if (t) clearTimeout(t);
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
      this.engine.clear();
      this.fresh.clear();
      for (const m of [this.decided, this.detectedAt, this.awaiting, this.submitted]) m.clear();
      this.perf.reset();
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
    this.guarded('total', () => this.paper.recordEquity(this.prices, Date.now(), true));
    this.savePaper();
    this.listen(Date.now());
    this.emit();
  }

  // Live trading (manual orders confirmed in the UI)

  async liveExecute(preview: Parameters<LiveService['execute']>[0], reason: TradeReason = 'manual') {
    const trade = await this.live.execute(preview, reason);
    this.listen(Date.now());
    const verb = preview.side === 'buy' ? 'ACHAT' : 'VENTE';
    this.notify('live', `LIVE ${verb} ${preview.token.symbol}`,
      preview.side === 'buy'
        ? `Dépensé ${fmtSol(trade.netSOL, 4)} SOL · tx ${shortAddress(trade.txSignature ?? '')}`
        : `Reçu ${fmtSol(trade.netSOL, 4)} SOL · PNL ${fmtSignedSol(trade.realizedPNLSOL ?? 0, 4)} SOL`,
      preview.token.address);
    return trade;
  }

  // Bot

  log(kind: LogKind, text: string, code?: string) {
    if (kind === 'error') this.errorCount++;
    this.bot.log = [{ id: uuid(), at: Date.now(), kind, text: this.redact(text), code }, ...this.bot.log].slice(0, MAX_LOG);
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

  /** `only`: just the position on this token, right after something happened in its pool. */
  private runBotCycle(now: number, only?: Token) {
    if (this.bot.mode === 'live') return this.runLiveCycle(now, only);
    const s = this.paper.state;
    // Only purchases need the total. If it cannot be computed, nothing is bought and the sales go on.
    let equitySOL = 0;
    if (!only) this.guarded('total', () => { equitySOL = this.metrics(now).totalValueSOL; });
    const evaluation = evaluateStrategy({
      config: this.settings.strategy, execution: this.settings.execution, tokens: only ? [only] : this.market.tokens, ledger: s.ledger,
      availableSOL: s.cashSOL, equitySOL, allowEntries: !only, now,
      gate: this.gate(now),
    });
    this.cycleDone(evaluation, now, only);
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
        this.log('error', `Sortie ${p.token.symbol} échouée : ${(e as Error).message}`, 'paper.exit');
      }
    }
    this.notifyDailyLimit(evaluation, now);
    for (const a of entries(evaluation)) {
      this.perf.count('attempts');
      try {
        const t = this.paper.buy(a.token, a.amountSOL, a.priceSOL, 'strategyEntry', a.signalId, now);
        traded = true;
        this.bot.entries++;
        this.countBuy(a.token.address);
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
      this.guarded('total', () => this.paper.recordEquity(this.prices, now, true));
      this.savePaper();
      this.listen(now); // a new position is followed at once, not at the next second
    }
  }

  private cycleDone(e: StrategyEvaluation, now: number, only?: Token) {
    if (!only) {
      this.bot.lastEval = e;
      this.bot.lastCycle = now;
    }
    if (e.unconfirmed.length) {
      if (e.unconfirmed.some((a) => { const pool = this.market.token(a)?.pairAddress; return pool && !this.poolOf.has(pool); })) this.listen(now);
      void this.priceCheck.step(now);
    }
    for (const x of e.errors) {
      if (now < (this.errorSaid.get(x.positionId) ?? 0)) continue;
      this.errorSaid.set(x.positionId, now + 60_000);
      this.log('error', `Position non vérifiée : ${x.message}`, 'position.check');
    }
  }
  private errorSaid = new Map<string, number>();

  /**
   * Live cycle, on live data only. Sales of different tokens run side by side and always come before purchases;
   * purchases go one after the other, so two can never spend the same SOL.
   */
  private runLiveCycle(now: number, only?: Token) {
    if (this.market.source !== 'dexscreener') return this.stopBot('Bot live arrêté : la source de données n’est plus live.');
    if (!this.live.isUnlocked) return this.stopBot('Bot live arrêté : wallet verrouillé.');
    if (this.live.solBalance === undefined && now - this.lastBalanceTry > 5_000) {
      this.lastBalanceTry = now;
      void this.live.refreshBalances(); // without a balance the bot cannot size anything
    }
    const slots = this.settings.engine.parallelOrders - this.liveOrders.size;
    if (slots <= 0) return;
    const buying = this.live.isBuying || [...this.liveOrders.values()].includes('buy');
    // Purchases the chain has not answered yet count as open and as spent.
    const unanswered = this.live.pending.filter((o) => o.side === 'buy');
    const config = { ...this.settings.strategy, buyAmountSOL: Math.min(this.settings.strategy.buyAmountSOL, this.settings.live.maxTradeSOL),
      maxOpenPositions: this.settings.strategy.maxOpenPositions - unanswered.length };
    const ledger = this.live.ledger;
    const walletSOL = Math.max(0, (this.live.solBalance ?? 0) - unanswered.reduce((x, o) => x + Number(o.inAmount) / 1e9, 0));
    const positionsValue = ledger.openPositions.reduce((s, p) => s + marketValue(p, this.prices[p.token.address] ?? entryPrice(p)), 0);
    const spendCapReached = this.live.remainingToday(now) + 1e-12 < entrySize(config);
    const evaluation = evaluateStrategy({
      config,
      // The fast sale must cover the real network fee, not the simulated one.
      execution: { slippagePercent: this.settings.execution.slippagePercent, feeSOL: this.live.maxNetworkFeeSOL },
      tokens: (only ? [only] : this.market.tokens).filter((t) => t.source === 'dexscreener'), ledger,
      availableSOL: Math.max(0, walletSOL - FEE_RESERVE_SOL), equitySOL: walletSOL + positionsValue, allowEntries: !only && !buying && !spendCapReached, now,
      gate: this.gate(now),
    });
    this.cycleDone(evaluation, now, only);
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

    const due = exits(evaluation).flatMap((x) => {
      const p = ledger.position(x.positionId);
      if (!p || now < (this.liveRetryAt.get(p.id) ?? 0) || this.live.pendingFor(p.token.address) || this.live.isBusyWith(p.token.address) || this.liveOrders.has(p.token.address)) return [];
      return [{ x, p }];
    });
    // Emergencies first, then losses.
    const urgency = (r: TradeReason) => (r === 'emergency' ? 0 : r === 'stopLoss' ? 1 : 2);
    due.sort((a, b) => urgency(a.x.reason) - urgency(b.x.reason));
    for (const { x, p } of due.slice(0, slots)) void this.runLiveOrder(p.token.address, 'sell', () => this.liveExit(p, x));
    if (due.length >= slots) return;

    const entry = entries(evaluation).find((e) => !this.liveOrders.has(e.token.address));
    const token = entry && this.market.token(entry.token.address);
    if (entry && token) {
      this.live.markProcessed(entry.signalId); // never retried, even if it fails
      void this.runLiveOrder(token.address, 'buy', () => this.liveEntry(token, entry.amountSOL));
    }
  }

  private async liveExit(p: Position, exit: ReturnType<typeof exits>[number]) {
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
      this.log('error', `LIVE sortie ${p.token.symbol} échouée : ${(e as Error).message}`, 'order.sell');
    }
  }

  private async liveEntry(token: Token, amountSOL: number) {
    this.perf.count('attempts');
    try {
      const preview = await this.live.prepareBuy(token, amountSOL, true, this.settings.security.maxRoundTripLossPercent);
      if (!this.bot.running) return;
      await this.liveExecute(preview, 'strategyEntry');
      this.bot.entries++;
      this.countBuy(token.address);
      this.log('entry', `LIVE achat ${token.symbol} pour ${fmtSol(amountSOL, 4)} SOL`);
    } catch (e) {
      this.log('error', `LIVE entrée ${token.symbol} échouée : ${(e as Error).message}`, 'order.buy');
    }
  }

  private async runLiveOrder(address: string, side: 'buy' | 'sell', order: () => Promise<void>) {
    this.liveOrders.set(address, side);
    try {
      await order();
    } finally {
      this.liveOrders.delete(address);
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
