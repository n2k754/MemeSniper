import { useMemo, useRef, useState, type PointerEvent } from 'react';
import { fmtPrice, fmtSol, fmtTime, fmtDateTime, fmtUsdCompact } from '../../core/format';
import type { EquityPoint, PricePoint } from '../../core/types';

export type ChartRange = '1m' | '5m' | '15m' | '1h' | 'all';
export const chartRanges: { value: ChartRange; label: string; ms: number }[] = [
  { value: '1m', label: '1M', ms: 60_000 },
  { value: '5m', label: '5M', ms: 300_000 },
  { value: '15m', label: '15M', ms: 900_000 },
  { value: '1h', label: '1H', ms: 3_600_000 },
  { value: 'all', label: 'TOUT', ms: Infinity },
];

export interface TradeMarker {
  t: number;
  priceSOL: number;
  side: 'buy' | 'sell';
}

/** Buckets points so a path never has more than `max` vertices. Last price per bucket, summed volume. */
function bucket(points: PricePoint[], max: number): PricePoint[] {
  if (points.length <= max) return points;
  const size = Math.ceil(points.length / max);
  const out: PricePoint[] = [];
  for (let i = 0; i < points.length; i += size) {
    const chunk = points.slice(i, i + size);
    out.push({ t: chunk[chunk.length - 1].t, priceSOL: chunk[chunk.length - 1].priceSOL, volumeUSD: chunk.reduce((s, p) => s + p.volumeUSD, 0) });
  }
  return out;
}

export function PriceChart({ history, range, markers = [], height = 220 }: { history: PricePoint[]; range: ChartRange; markers?: TradeMarker[]; height?: number }) {
  const W = 360;
  const H = height;
  const volH = 36;
  const ref = useRef<SVGSVGElement>(null);
  const [hover, setHover] = useState<number | undefined>();

  const data = useMemo(() => {
    const ms = chartRanges.find((r) => r.value === range)!.ms;
    const end = history.length ? history[history.length - 1].t : 0;
    const pts = bucket(history.filter((p) => p.t >= end - ms), 240);
    if (pts.length < 2) return undefined;
    let lo = Infinity;
    let hi = -Infinity;
    let vmax = 0;
    for (const p of pts) {
      lo = Math.min(lo, p.priceSOL);
      hi = Math.max(hi, p.priceSOL);
      vmax = Math.max(vmax, p.volumeUSD);
    }
    const t0 = pts[0].t;
    const t1 = pts[pts.length - 1].t;
    const visible = markers.filter((m) => m.t >= t0 && m.t <= t1);
    for (const m of visible) {
      lo = Math.min(lo, m.priceSOL);
      hi = Math.max(hi, m.priceSOL);
    }
    const pad = (hi - lo) * 0.08 || hi * 0.02 || 1e-12;
    lo -= pad;
    hi += pad;
    const top = 8;
    const bottom = H - volH - 6;
    const x = (t: number) => ((t - t0) / Math.max(1, t1 - t0)) * W;
    const y = (p: number) => top + (1 - (p - lo) / (hi - lo)) * (bottom - top);
    const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.priceSOL).toFixed(1)}`).join('');
    const area = `${line}L${W},${bottom}L0,${bottom}Z`;
    const up = pts[pts.length - 1].priceSOL >= pts[0].priceSOL;
    const bw = Math.max(1, W / pts.length - 1);
    return { pts, x, y, line, area, up, vmax, bw, bottom, visible, hi, lo };
  }, [history, range, markers, H]);

  if (!data) return <div className="empty" style={{ height: H }}>Pas encore assez de données pour ce graphique.</div>;
  const color = data.up ? 'var(--green)' : 'var(--red)';
  const hp = hover !== undefined ? data.pts[hover] : undefined;

  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const r = ref.current!.getBoundingClientRect();
    const fx = ((e.clientX - r.left) / r.width) * W;
    let best = 0;
    let dist = Infinity;
    data.pts.forEach((p, i) => {
      const d = Math.abs(data.x(p.t) - fx);
      if (d < dist) { dist = d; best = i; }
    });
    setHover(best);
  };

  return (
    <div>
      <div className="chart-tip num">
        {hp ? <>{fmtTime(hp.t)} · <b style={{ color: 'var(--text)' }}>{fmtPrice(hp.priceSOL)} SOL</b> · vol {fmtUsdCompact(hp.volumeUSD)}</>
          : <>max {fmtPrice(data.hi)} · min {fmtPrice(Math.max(0, data.lo))} SOL</>}
      </div>
      <svg ref={ref} className="chart" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ height: H }}
        onPointerMove={onMove} onPointerDown={onMove} onPointerLeave={() => setHover(undefined)} onPointerUp={() => setHover(undefined)}>
        <defs>
          <linearGradient id="pc-fill" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor={data.up ? '#00E599' : '#FF465C'} stopOpacity="0.28" />
            <stop offset="1" stopColor={data.up ? '#00E599' : '#FF465C'} stopOpacity="0" />
          </linearGradient>
        </defs>
        {[0.25, 0.5, 0.75].map((f) => <line key={f} x1="0" x2={W} y1={data.bottom * f} y2={data.bottom * f} stroke="var(--border)" strokeDasharray="2 4" vectorEffect="non-scaling-stroke" />)}
        {data.vmax > 0 && data.pts.map((p, i) => {
          const h = (p.volumeUSD / data.vmax) * (volH - 4);
          const prev = data.pts[i - 1]?.priceSOL ?? p.priceSOL;
          return <rect key={i} x={data.x(p.t) - data.bw / 2} y={H - h} width={data.bw} height={h} fill={p.priceSOL >= prev ? '#00E599' : '#FF465C'} opacity="0.35" />;
        })}
        <path d={data.area} fill="url(#pc-fill)" />
        <path d={data.line} fill="none" stroke={color} strokeWidth="1.8" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
        {data.visible.map((m, i) => {
          const cx = data.x(m.t);
          const cy = data.y(m.priceSOL);
          const c = m.side === 'buy' ? '#00E599' : '#FF465C';
          return (
            <g key={i}>
              <line x1={cx} x2={cx} y1={cy} y2={data.bottom} stroke={c} strokeOpacity="0.5" strokeDasharray="2 3" vectorEffect="non-scaling-stroke" />
              <circle cx={cx} cy={cy} r="5" fill="var(--bg)" stroke={c} strokeWidth="2" vectorEffect="non-scaling-stroke" />
              <text x={cx} y={m.side === 'buy' ? cy + 17 : cy - 9} fill={c} fontSize="10" fontWeight="800" textAnchor="middle">{m.side === 'buy' ? 'B' : 'S'}</text>
            </g>
          );
        })}
        {hp && (
          <g>
            <line x1={data.x(hp.t)} x2={data.x(hp.t)} y1="0" y2={H} stroke="var(--text2)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
            <circle cx={data.x(hp.t)} cy={data.y(hp.priceSOL)} r="4" fill={color} />
          </g>
        )}
      </svg>
    </div>
  );
}

export type EquityRange = '24h' | '7d' | 'all';

export function EquityChart({ points, range, height = 110 }: { points: EquityPoint[]; range: EquityRange; height?: number }) {
  const W = 360;
  const H = height;
  const ref = useRef<SVGSVGElement>(null);
  const [hover, setHover] = useState<number | undefined>();
  const data = useMemo(() => {
    const end = points.length ? points[points.length - 1].t : 0;
    const ms = range === '24h' ? 86_400_000 : range === '7d' ? 7 * 86_400_000 : Infinity;
    let pts = points.filter((p) => p.t >= end - ms);
    // Start the window from the last known value so the line spans the range.
    const before = points.filter((p) => p.t < end - ms).pop();
    if (before && Number.isFinite(ms)) pts = [{ t: end - ms, equitySOL: before.equitySOL }, ...pts];
    if (pts.length > 300) {
      const step = (pts.length - 1) / 299;
      pts = Array.from({ length: 300 }, (_, i) => pts[Math.round(i * step)]);
    }
    if (pts.length < 2) return undefined;
    let lo = Math.min(...pts.map((p) => p.equitySOL));
    let hi = Math.max(...pts.map((p) => p.equitySOL));
    const pad = (hi - lo) * 0.1 || hi * 0.01 || 0.01;
    lo -= pad;
    hi += pad;
    const t0 = pts[0].t;
    const t1 = pts[pts.length - 1].t;
    const x = (t: number) => ((t - t0) / Math.max(1, t1 - t0)) * W;
    const y = (v: number) => 4 + (1 - (v - lo) / (hi - lo)) * (H - 8);
    const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.equitySOL).toFixed(1)}`).join('');
    const up = pts[pts.length - 1].equitySOL >= pts[0].equitySOL;
    return { pts, x, y, line, area: `${line}L${W},${H}L0,${H}Z`, up };
  }, [points, range, H]);
  if (!data) return <div className="empty" style={{ height: H }}>Historique insuffisant.</div>;
  const hp = hover !== undefined ? data.pts[hover] : undefined;
  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const r = ref.current!.getBoundingClientRect();
    const fx = ((e.clientX - r.left) / r.width) * W;
    let best = 0;
    let dist = Infinity;
    data.pts.forEach((p, i) => {
      const d = Math.abs(data.x(p.t) - fx);
      if (d < dist) { dist = d; best = i; }
    });
    setHover(best);
  };
  return (
    <div>
      <svg ref={ref} className="chart" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ height: H }}
        onPointerMove={onMove} onPointerDown={onMove} onPointerLeave={() => setHover(undefined)} onPointerUp={() => setHover(undefined)}>
        <defs>
          <linearGradient id="eq-fill" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor={data.up ? '#00E599' : '#FF465C'} stopOpacity="0.22" />
            <stop offset="1" stopColor={data.up ? '#00E599' : '#FF465C'} stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={data.area} fill="url(#eq-fill)" />
        <path d={data.line} fill="none" stroke={data.up ? 'var(--green)' : 'var(--red)'} strokeWidth="1.8" vectorEffect="non-scaling-stroke" />
        {hp && <line x1={data.x(hp.t)} x2={data.x(hp.t)} y1="0" y2={H} stroke="var(--text2)" vectorEffect="non-scaling-stroke" />}
      </svg>
      <div className="chart-tip num">{hp ? `${fmtDateTime(hp.t)} · ${fmtSol(hp.equitySOL, 3)} SOL` : ' '}</div>
    </div>
  );
}
