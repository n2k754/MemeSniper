/** Compact number formatting for a dense trading UI. */
const fixed = (v: number, d: number) => (v === 0 ? 0 : v).toFixed(d);

export const fmtSol = (v: number, d = 3) => (Number.isFinite(v) ? fixed(v, d) : '—');

export function fmtSignedSol(v: number, d = 3) {
  if (!Number.isFinite(v)) return '—';
  const r = Math.abs(v) < 0.5 * 10 ** -d ? 0 : v;
  return (r > 0 ? '+' : r < 0 ? '-' : '') + Math.abs(r).toFixed(d);
}

export function fmtPercent(v: number, d = 1, signed = true) {
  if (!Number.isFinite(v)) return '—';
  const r = Math.abs(v) < 0.5 * 10 ** -d ? 0 : v;
  const sign = signed ? (r > 0 ? '+' : r < 0 ? '-' : '') : r < 0 ? '-' : '';
  return `${sign}${Math.abs(r).toFixed(d)}%`;
}

export function fmtUsdCompact(v: number) {
  if (!Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  const s = v < 0 ? '-' : '';
  if (a >= 1e9) return `${s}$${(a / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${s}$${(a / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `${s}$${(a / 1e3).toFixed(1)}K`;
  return `${s}$${a.toFixed(0)}`;
}

export const fmtUsd = (v: number) => (Number.isFinite(v) ? `${v < 0 ? '-' : ''}$${Math.abs(v).toFixed(2)}` : '—');

const SUB = '₀₁₂₃₄₅₆₇₈₉';
export const subscriptDigits = (n: number) => String(n).replace(/\d/g, (d) => SUB[Number(d)]);

/** Tiny prices with a subscript zero count, as on trading terminals: 0.0000001234 → "0.0₆1234". */
export function fmtPrice(v: number, significant = 4) {
  if (!Number.isFinite(v) || v < 0) return '—';
  if (v === 0) return '0';
  if (v >= 1) return v.toFixed(v >= 1000 ? 0 : 2);
  const exponent = Math.floor(Math.log10(v));
  const zeros = -exponent - 1;
  if (zeros < 4) return v.toFixed(zeros + significant);
  const digits = Math.min(Math.round(v * 10 ** (-exponent + significant - 1)), 10 ** significant - 1);
  return `0.0${subscriptDigits(zeros)}${digits}`;
}

export function fmtCompact(v: number) {
  if (!Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  if (a >= 1e12) return `${(v / 1e12).toFixed(2)}T`;
  if (a >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  if (a >= 1) return v.toFixed(0);
  return v.toFixed(4);
}

/** "42s", "17m", "5h", "3j" from milliseconds. */
export function fmtAge(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3_600) return `${Math.floor(s / 60)}m`;
  if (s < 86_400) return `${Math.floor(s / 3_600)}h`;
  return `${Math.floor(s / 86_400)}j`;
}

/** "4m 12s", "2h 05m" from milliseconds. */
export function fmtDuration(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const p = (n: number) => String(n).padStart(2, '0');
  if (s < 60) return `${s}s`;
  if (s < 3_600) return `${Math.floor(s / 60)}m ${p(s % 60)}s`;
  if (s < 86_400) return `${Math.floor(s / 3_600)}h ${p(Math.floor((s % 3_600) / 60))}m`;
  return `${Math.floor(s / 86_400)}j ${p(Math.floor((s % 86_400) / 3_600))}h`;
}

export const shortAddress = (a: string) => (a.length > 10 ? `${a.slice(0, 4)}…${a.slice(-4)}` : a);

export const fmtTime = (t: number) => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
export const fmtDateTime = (t: number) =>
  new Date(t).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
