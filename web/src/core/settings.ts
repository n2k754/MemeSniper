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

export interface ExecutionSettings {
  /** Adverse move applied to every simulated fill, percent. */
  slippagePercent: number;
  /** Fixed fee per simulated transaction, SOL. */
  feeSOL: number;
}

export const defaultExecution: ExecutionSettings = { slippagePercent: 1, feeSOL: 0.0015 };

export type TokenSort = 'newest' | 'volume' | 'liquidity' | 'movers' | 'detected';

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
  execution: ExecutionSettings;
  scanner: ScannerSettings;
  appearance: { theme: 'terminal' | 'oled'; compact: boolean };
  simulation: { startingBalanceSOL: number };
  live: LiveSettings;
  dataSource: DataSource;
}

export const defaultSettings: AppSettings = {
  visual: defaultVisual,
  strategy: defaultStrategy,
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
    rpcURL: 'https://api.mainnet-beta.solana.com',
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
  if (r.dataSource !== 'simulated' && r.dataSource !== 'dexscreener') r.dataSource = 'simulated';
  return r;
}
