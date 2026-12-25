import type { SecurityFacts } from '../core/types';
import { defaultFetcher, getJSON, type Fetcher } from '../wallet/http';
import { decimalsOf, flag, num } from './jupiterTokens';

/** The fields used from RugCheck's public report. */
export interface RugReport {
  mint: string;
  creator?: string | null;
  creatorBalance?: number;
  token?: { mintAuthority?: string | null; freezeAuthority?: string | null; supply?: number; decimals?: number } | null;
  token_extensions?: Record<string, unknown> | null;
  transferFee?: { pct?: number };
  topHolders?: { address: string; owner?: string; pct: number; insider?: boolean }[] | null;
  markets?: { marketType?: string; pubkey?: string; lp?: { lpLockedPct?: number; quoteUSD?: number; baseUSD?: number } }[] | null;
  knownAccounts?: Record<string, { name?: string; type?: string }> | null;
  risks?: { name?: string; level?: string }[] | null;
  rugged?: boolean;
  totalHolders?: number;
  graphInsidersDetected?: number;
  insiderNetworks?: { tokenAmount?: number; size?: number; activeAccounts?: number }[] | null;
}

const NOBODY = '11111111111111111111111111111111';
const set = (v: unknown) => typeof v === 'string' && v !== '' && v !== NOBODY;

export class RugCheck {
  constructor(public baseURL = 'https://api.rugcheck.xyz/v1', private fetcher: Fetcher = defaultFetcher) {}

  report = (mint: string) => getJSON<RugReport>(this.fetcher, `${this.baseURL}/tokens/${mint}/report`, {}, 12_000, 0);
}

function trapsOf(x: Record<string, unknown>): string[] {
  const part = (k: string) => x[k] as Record<string, unknown> | null | undefined;
  const traps: string[] = [];
  if (part('permanentDelegate') && set(part('permanentDelegate')!.delegate)) traps.push('le créateur peut reprendre vos tokens');
  if (part('transferHook') && set(part('transferHook')!.programId)) traps.push('chaque transfert passe par un programme du créateur');
  else if (part('transferHook') && set(part('transferHook')!.authority)) traps.push('le créateur peut bloquer les ventes plus tard');
  if (part('transferFeeConfig') && set(part('transferFeeConfig')!.transferFeeConfigAuthority)) traps.push('le créateur peut changer la taxe à tout moment');
  if (part('pausableConfig') && set(part('pausableConfig')!.authority)) traps.push('le créateur peut bloquer tous les transferts');
  const state = part('defaultAccountState');
  if (state && /frozen|^2$/i.test(String(state.accountState ?? state.state ?? ''))) traps.push('les wallets sont gelés par défaut');
  if (x.nonTransferable === true) traps.push('token impossible à transférer');
  return traps;
}

export function factsFromRugCheck(r: RugReport, now: number): SecurityFacts {
  const f: SecurityFacts = { checkedAt: now, deepAt: now, sources: ['rugcheck'], rugged: flag(r.rugged), holderCount: num(r.totalHolders) };
  if (r.token) {
    f.mintAuthorityRevoked = !set(r.token.mintAuthority);
    f.freezeAuthorityRevoked = !set(r.token.freezeAuthority);
    f.decimals = decimalsOf(r.token.decimals);
  }
  // Classic SPL tokens have no extensions at all: the report then says null.
  if (r.token_extensions !== undefined) f.traps = r.token_extensions ? trapsOf(r.token_extensions) : [];
  f.transferFeePercent = num(r.transferFee?.pct);

  const known = r.knownAccounts ?? {};
  const isPool = (h: { address: string; owner?: string }) =>
    ['AMM', 'LOCKER'].includes(known[h.owner ?? '']?.type ?? '') || ['AMM', 'LOCKER'].includes(known[h.address]?.type ?? '')
    || (r.markets ?? []).some((m) => m.pubkey === h.owner);
  if (r.topHolders) {
    const people = r.topHolders.filter((h) => !isPool(h) && Number.isFinite(h.pct)).sort((a, b) => b.pct - a.pct);
    f.topHolderPercent = people[0]?.pct ?? 0;
    f.topHoldersPercent = people.slice(0, 10).reduce((s, h) => s + h.pct, 0);
    const insiders = people.filter((h) => h.insider);
    if (insiders.length) {
      f.insiderPercent = insiders.reduce((s, h) => s + h.pct, 0);
      f.insiderWallets = insiders.length;
    }
  }
  const supply = num(r.token?.supply);
  const linked = (r.insiderNetworks ?? []).reduce((s, n) => s + (num(n.tokenAmount) ?? 0), 0);
  if (supply && linked > 0) f.insiderPercent = Math.max(f.insiderPercent ?? 0, Math.min(100, (linked / supply) * 100));
  if (num(r.graphInsidersDetected)) f.insiderWallets = Math.max(f.insiderWallets ?? 0, r.graphInsidersDetected!);

  // The pool holding most of the money decides; a tiny side pool must not hide it, nor raise an alarm.
  const value = (m: NonNullable<RugReport['markets']>[number]) => (num(m.lp?.quoteUSD) ?? 0) + (num(m.lp?.baseUSD) ?? 0);
  const main = [...(r.markets ?? [])].filter((m) => num(m.lp?.lpLockedPct) !== undefined).sort((a, b) => value(b) - value(a))[0];
  if (main) f.lpLockedPercent = Math.min(100, Math.max(0, main.lp!.lpLockedPct!));

  if (r.creator) {
    f.devAddress = r.creator;
    const left = num(r.creatorBalance);
    if (left !== undefined && supply) f.devPercent = Math.min(100, (left / supply) * 100);
  }
  if (r.risks) f.devRugged = r.risks.some((x) => /creator history of rugged/i.test(x.name ?? ''));
  return f;
}
