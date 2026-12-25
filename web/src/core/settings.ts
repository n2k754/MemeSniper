import type { DataSource, Token } from './types';
import { tokenAge } from './types';

export interface StrategyConfig {
  isEnabled: boolean;
  buyAmountSOL: number;
  maxPositionSizeSOL: number;
  maxOpenPositions: number;
  /** Max share of equity in open positions, percent. */
  maxExposurePercent: number;
  takeProfitPercent: number;
  stopLossPercent: number;
  /** Partial sales on the way to the take profit, percent of what was bought. 0 disables a step. */
  tp1Percent: number;
  tp1SellPercent: number;
  tp2Percent: number;
  tp2SellPercent: number;
  /** Sells when the price falls this far below its peak, once trailingStartPercent of profit was reached. 0 disables. */
  trailingStopPercent: number;
  trailingStartPercent: number;
  /** 0 disables the rule. */
  maxHoldMinutes: number;
  /** Bot trades: sell as soon as the profit after all costs reaches quickProfitPercent. */
  quickSell: boolean;
  quickProfitPercent: number;
  quickStopLossPercent: number;
  /** 0 disables the rule. */
  quickMaxHoldMinutes: number;
  /** Exception to the fast sale: a token scoring gemMinScore or more is kept to ride a big run. */
  gemEnabled: boolean;
  gemMinScore: number;
  gemMaxPositions: number;
  /** Sell back the stake at this multiple of the entry price. */
  gemRecoverMultiple: number;
  /** Sell everything at this multiple. */
  gemTargetMultiple: number;
  /** Sell when the price falls this far below its peak, once that level is in profit. */
  gemTrailingPercent: number;
  gemStopLossPercent: number;
  /** Realized loss of the day at which the bot stops opening positions. */
  maxDailyLossSOL: number;
  minLiquidityUSD: number;
  maxTokenAgeMinutes: number;
  /** 0 = from the first second. */
  minTokenAgeMinutes: number;
  minVolumeUSD: number;
  minPriceChange5mPercent: number;
  maxPriceChange5mPercent: number;
  /** 0…1 */
  minBuyRatio: number;
  minTxns5m: number;
}

export const entrySize = (c: StrategyConfig) => Math.min(c.buyAmountSOL, c.maxPositionSizeSOL);

export const defaultStrategy: StrategyConfig = {
  isEnabled: true,
  buyAmountSOL: 0.25,
  maxPositionSizeSOL: 0.5,
  maxOpenPositions: 5,
  maxExposurePercent: 50,
  takeProfitPercent: 60,
  stopLossPercent: 25,
  tp1Percent: 25,
  tp1SellPercent: 40,
  tp2Percent: 40,
  tp2SellPercent: 30,
  trailingStopPercent: 15,
  trailingStartPercent: 20,
  maxHoldMinutes: 0,
  quickSell: true,
  quickProfitPercent: 4,
  quickStopLossPercent: 12,
  quickMaxHoldMinutes: 15,
  gemEnabled: true,
  gemMinScore: 75,
  gemMaxPositions: 2,
  gemRecoverMultiple: 2,
  gemTargetMultiple: 100,
  gemTrailingPercent: 35,
  gemStopLossPercent: 25,
  maxDailyLossSOL: 1,
  minLiquidityUSD: 8_000,
  maxTokenAgeMinutes: 60,
  minTokenAgeMinutes: 0,
  minVolumeUSD: 5_000,
  minPriceChange5mPercent: 8,
  maxPriceChange5mPercent: 250,
  minBuyRatio: 0.55,
  minTxns5m: 15,
};

export const presets: Record<'conservative' | 'default' | 'degen', StrategyConfig> = {
  default: defaultStrategy,
  conservative: {
    ...defaultStrategy,
    buyAmountSOL: 0.1,
    maxPositionSizeSOL: 0.2,
    maxOpenPositions: 3,
    maxExposurePercent: 25,
    takeProfitPercent: 35,
    stopLossPercent: 15,
    tp1Percent: 12,
    tp1SellPercent: 50,
    tp2Percent: 22,
    trailingStopPercent: 10,
    trailingStartPercent: 12,
    quickProfitPercent: 3,
    quickStopLossPercent: 8,
    quickMaxHoldMinutes: 10,
    gemMinScore: 85,
    gemMaxPositions: 1,
    gemTrailingPercent: 30,
    gemStopLossPercent: 15,
    maxDailyLossSOL: 0.5,
    minLiquidityUSD: 20_000,
    minVolumeUSD: 15_000,
    minPriceChange5mPercent: 10,
    maxPriceChange5mPercent: 120,
    minBuyRatio: 0.6,
    minTxns5m: 25,
  },
  degen: {
    ...defaultStrategy,
    buyAmountSOL: 0.5,
    maxPositionSizeSOL: 1,
    maxOpenPositions: 8,
    maxExposurePercent: 80,
    takeProfitPercent: 120,
    stopLossPercent: 35,
    tp1Percent: 40,
    tp1SellPercent: 30,
    tp2Percent: 80,
    trailingStopPercent: 25,
    trailingStartPercent: 40,
    quickProfitPercent: 6,
    quickStopLossPercent: 18,
    quickMaxHoldMinutes: 20,
    gemMinScore: 65,
    gemMaxPositions: 4,
    gemTrailingPercent: 45,
    gemStopLossPercent: 35,
    maxDailyLossSOL: 3,
    minLiquidityUSD: 4_000,
    maxTokenAgeMinutes: 30,
    minVolumeUSD: 2_000,
    minPriceChange5mPercent: 5,
    maxPriceChange5mPercent: 500,
    minBuyRatio: 0.5,
    minTxns5m: 8,
  },
};

/** What a token must pass before the bot may buy it. */
export interface SecuritySettings {
  enabled: boolean;
  /** 0…100, see core/security.ts. Critical findings always reject. */
  maxRiskScore: number;
  /** 0…100, see core/opportunity.ts. */
  minOpportunityScore: number;
  /** Mandatory limits, percent of the supply. 0 = no limit. */
  maxTopHoldersPercent: number;
  maxHolderPercent: number;
  maxDevPercent: number;
  /** Tokens already created by the developer. 0 = no limit. */
  maxDevTokens: number;
  /** The RugCheck report is mandatory even when the chain itself was read. */
  requireReport: boolean;
  /** Refuse a token while one of the essential checks is still unknown. */
  requireFullCheck: boolean;
  /** Real money: a purchase whose immediate resale would lose more than this is refused. */
  maxRoundTripLossPercent: number;
}

export const defaultSecurity: SecuritySettings = {
  enabled: true, maxRiskScore: 40, minOpportunityScore: 45, requireFullCheck: true, maxRoundTripLossPercent: 12,
  maxTopHoldersPercent: 50, maxHolderPercent: 15, maxDevPercent: 10, maxDevTokens: 0, requireReport: true,
};

/** Emergency exits and automatic pauses. A threshold of 0 disables its rule. */
export interface GuardSettings {
  emergencyExit: boolean;
  /** Liquidity taken out of the pool, price effect removed. */
  liquidityDropPercent: number;
  /** Share of sales among the transactions of the last 5 minutes. */
  sellPressurePercent: number;
  /** Fall of the 5-minute volume from its peak. */
  volumeDropPercent: number;
  /** Share of its own tokens the developer has sold. */
  devSellPercent: number;
  /** One sale worth this share of the pool. */
  largeSellPercent: number;
  /** Stop buying when this share of the active tokens is collapsing. */
  marketCrashPercent: number;
  /** Stop buying after this many losing trades in a row, for pauseMinutes. */
  maxLosingStreak: number;
  pauseMinutes: number;
}

export const defaultGuard: GuardSettings = {
  emergencyExit: true, liquidityDropPercent: 25, sellPressurePercent: 80, volumeDropPercent: 95, devSellPercent: 50, largeSellPercent: 15,
  marketCrashPercent: 35, maxLosingStreak: 4, pauseMinutes: 15,
};

export interface ExecutionSettings {
  /** Adverse move applied to every simulated fill, percent. */
  slippagePercent: number;
  /** Fixed fee per simulated transaction, SOL. */
  feeSOL: number;
}

export const defaultExecution: ExecutionSettings = { slippagePercent: 1, feeSOL: 0.0015 };

/** How much the bot does at the same time. */
export interface EngineSettings {
  /** Tokens analysed side by side. */
  workers: number;
  /** Tokens waiting at most; the least promising of the others are set aside until there is room. */
  queueLimit: number;
  timeoutSeconds: number;
  retries: number;
  /** Requests per second the analysis may send to the private RPC. Free plans allow about ten. */
  rpcPerSecond: number;
  /** Real orders in progress at once, on different tokens. */
  parallelOrders: number;
}

export const defaultEngine: EngineSettings = { workers: 12, queueLimit: 500, timeoutSeconds: 8, retries: 3, rpcPerSecond: 8, parallelOrders: 3 };

export type TokenSort = 'newest' | 'volume' | 'liquidity' | 'movers' | 'detected' | 'score';

export interface ScannerSettings {
  minLiquidityUSD: number;
  /** 0 = no limit */
  maxTokenAgeMinutes: number;
  minVolumeUSD: number;
  defaultSort: TokenSort;
}

export const scannerPasses = (s: ScannerSettings, t: Token, now: number) =>
  t.liquidityUSD >= s.minLiquidityUSD &&
  t.volume24hUSD >= s.minVolumeUSD &&
  !(s.maxTokenAgeMinutes > 0 && tokenAge(t, now) > s.maxTokenAgeMinutes * 60_000);

/** Real-money trading. Everything is off or capped by default. */
export interface LiveSettings {
  isEnabled: boolean;
  riskAcknowledged: boolean;
  allowBot: boolean;
  maxTradeSOL: number;
  maxDailySpendSOL: number;
  maxPriceImpactPercent: number;
  slippageBps: number;
  maxPriorityFeeLamports: number;
  /** The wallet stays unlocked this long after the password, then locks itself. */
  sessionMinutes: number;
  rpcURL: string;
  /** Used when the first RPC fails. Empty = none. */
  rpcBackupURL: string;
  jupiterBaseURL: string;
  jupiterApiKey: string;
}

/** Look of the particle dashboard. Unknown names fall back to the defaults when used. */
export interface VisualSettings {
  home: string;
  shape: string;
  point: string;
  palette: string;
  /** Used by the 'perso' palette, #rrggbb. */
  colorA: string;
  colorB: string;
  colorC: string;
  count: number;
  size: number;
  speed: number;
  turbulence: number;
  force: number;
  glow: boolean;
  zoom: number;
  offsetX: number;
  offsetY: number;
  tool: string;
  /** Changes shape and palette after each sale, or every autoSeconds. */
  auto: boolean;
  autoSeconds: number;
  showGains: boolean;
  showLabels: boolean;
  sound: boolean;
  currency: string;
}

export const defaultVisual: VisualSettings = {
  home: 'cockpit', shape: 'tore', point: 'round', palette: 'ultraviolet', colorA: '#3a1cff', colorB: '#ff2fb3', colorC: '#ffffff',
  count: 22_000, size: 2.2, speed: 1, turbulence: 0.15, force: 1, glow: true, zoom: 1, offsetX: 0, offsetY: 0, tool: 'rotate',
  auto: false, autoSeconds: 40, showGains: true, showLabels: true, sound: false, currency: 'usd',
};

export interface AppSettings {
  visual: VisualSettings;
  strategy: StrategyConfig;
  security: SecuritySettings;
  guard: GuardSettings;
  engine: EngineSettings;
  execution: ExecutionSettings;
  scanner: ScannerSettings;
  appearance: { theme: 'terminal' | 'oled'; compact: boolean };
  simulation: { startingBalanceSOL: number };
  live: LiveSettings;
  dataSource: DataSource;
}

/** Solana's public RPC. It answers scripts but refuses web pages and apps (HTTP 403), so real trading needs a private one. */
export const PUBLIC_RPC = 'https://api.mainnet-beta.solana.com';

export const defaultSettings: AppSettings = {
  visual: defaultVisual,
  strategy: defaultStrategy,
  security: defaultSecurity,
  guard: defaultGuard,
  engine: defaultEngine,
  execution: defaultExecution,
  scanner: { minLiquidityUSD: 0, maxTokenAgeMinutes: 0, minVolumeUSD: 0, defaultSort: 'newest' },
  appearance: { theme: 'terminal', compact: false },
  simulation: { startingBalanceSOL: 10 },
  live: {
    isEnabled: false,
    riskAcknowledged: false,
    allowBot: false,
    maxTradeSOL: 0.1,
    maxDailySpendSOL: 0.5,
    maxPriceImpactPercent: 5,
    slippageBps: 300,
    maxPriorityFeeLamports: 1_000_000,
    sessionMinutes: 30,
    rpcURL: PUBLIC_RPC,
    rpcBackupURL: '',
    jupiterBaseURL: 'https://lite-api.jup.ag/swap/v1',
    jupiterApiKey: '',
  },
  dataSource: 'simulated',
};

/** Merges saved settings over the defaults so new fields never wipe saved ones and bad values are dropped. */
export function mergeSettings(saved: unknown): AppSettings {
  const out = structuredClone(defaultSettings) as unknown as Record<string, Record<string, unknown>>;
  if (!saved || typeof saved !== 'object') return out as unknown as AppSettings;
  const s = saved as Record<string, unknown>;
  for (const section of Object.keys(out)) {
    const def = out[section];
    const val = s[section];
    if (typeof def === 'object' && def !== null) {
      if (val && typeof val === 'object') {
        for (const key of Object.keys(def)) {
          const v = (val as Record<string, unknown>)[key];
          if (v !== undefined && typeof v === typeof def[key] && !(typeof v === 'number' && !Number.isFinite(v))) def[key] = v;
        }
      }
    } else if (typeof val === typeof def) {
      (out as Record<string, unknown>)[section] = val;
    }
  }
  const r = out as unknown as AppSettings;
  // A zero here would stop the analysis or flood the services.
  const within = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(v)));
  r.engine = {
    workers: within(r.engine.workers, 1, 50), queueLimit: within(r.engine.queueLimit, 10, 5_000), timeoutSeconds: within(r.engine.timeoutSeconds, 2, 60),
    retries: within(r.engine.retries, 0, 10), rpcPerSecond: within(r.engine.rpcPerSecond, 1, 200), parallelOrders: within(r.engine.parallelOrders, 1, 10),
  };
  if (r.dataSource !== 'simulated' && r.dataSource !== 'dexscreener') r.dataSource = 'simulated';
  return r;
}
