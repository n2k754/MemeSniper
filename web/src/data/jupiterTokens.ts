import type { SecurityFacts } from '../core/types';
import { defaultFetcher, getJSON, type Fetcher } from '../wallet/http';

/** The fields used from Jupiter's Tokens API v2. Every one can be missing. */
export interface JupToken {
  id: string;
  name?: string;
  symbol?: string;
  decimals?: number;
  dev?: string;
  launchpad?: string;
  graduatedAt?: string;
  holderCount?: number;
  mcap?: number;
  liquidity?: number;
  organicScore?: number;
  firstPool?: { id?: string; createdAt?: string };
  audit?: {
    mintAuthorityDisabled?: boolean; freezeAuthorityDisabled?: boolean; topHoldersPercentage?: number;
    devBalancePercentage?: number; devMints?: number; devMigrations?: number;
  };
  stats5m?: { numTraders?: number; numBuys?: number; numSells?: number; buyVolume?: number; sellVolume?: number };
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const flag = (v: unknown) => (typeof v === 'boolean' ? v : undefined);

export const decimalsOf = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 18 ? (v as number) : undefined);

/** Public token data: works from a web page and without a key. */
export class JupiterTokens {
  constructor(public baseURL = 'https://lite-api.jup.ag/tokens/v2', private fetcher: Fetcher = defaultFetcher) {}

  private async list(path: string): Promise<JupToken[]> {
    // No automatic retry: this runs every few seconds anyway, and a retry would use the orders' allowance.
    const r = await getJSON<JupToken[]>(this.fetcher, `${this.baseURL}/${path}`, {}, 12_000, 0);
    return Array.isArray(r) ? r.filter((t) => typeof t?.id === 'string') : [];
  }

  /** The newest tokens of every launch platform Jupiter follows. */
  recent = () => this.list('recent');
  trending = () => this.list('toptrending/5m?limit=50');
  /** Up to 100 addresses at once. */
  lookup = (mints: string[]) => this.list(`search?query=${mints.slice(0, 100).join(',')}`);
}

/** Fields Jupiter did not send stay undefined: the merge keeps what was known, the score counts them as unknown. */
export const factsFromJupiter = (t: JupToken, now: number): SecurityFacts => ({
  checkedAt: now,
  sources: ['jupiter'],
  decimals: decimalsOf(t.decimals),
  // Jupiter leaves the flag out when the authority exists.
  mintAuthorityRevoked: t.audit ? t.audit.mintAuthorityDisabled === true : undefined,
  freezeAuthorityRevoked: t.audit ? t.audit.freezeAuthorityDisabled === true : undefined,
  topHoldersPercent: num(t.audit?.topHoldersPercentage),
  // No balance listed for a known developer: nothing left.
  devPercent: num(t.audit?.devBalancePercentage) ?? (t.dev && t.audit ? 0 : undefined),
  devMints: num(t.audit?.devMints),
  devAddress: t.dev,
  holderCount: num(t.holderCount),
  organicScore: num(t.organicScore),
  traders5m: num(t.stats5m?.numTraders),
  launchpad: t.launchpad,
});

export { flag, num };
