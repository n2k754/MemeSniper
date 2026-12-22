import { SeededRandom } from '../../core/rng';

export type ShapeId = 'tore' | 'envol' | 'vague' | 'strates' | 'essaim' | 'galaxie' | 'sphere' | 'helice' | 'marche';

export const shapes: { id: ShapeId; label: string }[] = [
  { id: 'tore', label: 'Tore' },
  { id: 'envol', label: 'Envol' },
  { id: 'vague', label: 'Vague' },
  { id: 'strates', label: 'Strates' },
  { id: 'essaim', label: 'Essaim' },
  { id: 'galaxie', label: 'Galaxie' },
  { id: 'sphere', label: 'Sphère' },
  { id: 'helice', label: 'Hélice' },
  { id: 'marche', label: 'Marché' },
];

export const isShape = (s: string): s is ShapeId => shapes.some((x) => x.id === s);

/** Per-particle constants, drawn once: three uniforms in [0, 1) and two gaussians. */
export interface Seeds {
  a: Float32Array;
  b: Float32Array;
  w: Float32Array;
  g: Float32Array;
  h: Float32Array;
}

export function makeSeeds(n: number, seed = 7): Seeds {
  const r = new SeededRandom(seed);
  const s: Seeds = { a: new Float32Array(n), b: new Float32Array(n), w: new Float32Array(n), g: new Float32Array(n), h: new Float32Array(n) };
  for (let i = 0; i < n; i++) {
    s.a[i] = r.next();
    s.b[i] = r.next();
    s.w[i] = r.next();
    s.g[i] = Math.max(-3, Math.min(3, r.gaussian()));
    s.h[i] = Math.max(-3, Math.min(3, r.gaussian()));
  }
  return s;
}

/** The flat shape faces the viewer: it sways instead of turning. */
export const isFlat = (s: ShapeId) => s === 'marche' || s === 'envol';

/** The angle each shape is best seen from, radians. The user can still turn it any way. */
export const tiltOf = (s: ShapeId) => (s === 'galaxie' ? 0.9 : s === 'vague' ? 0.42 : s === 'strates' ? 0.18 : 0.32);

const TAU = Math.PI * 2;
const HUBS = 4;
const NODES = 220;

/**
 * Writes where each particle belongs at time `t` (seconds) into `out` as x, y, z, tone.
 * Coordinates stay within about ±1.4. Tone (0…1) picks the colour in the palette.
 * `series` is a normalized price history (0…1), used by `marche`.
 * `jumped` marks particles that reached the end of their path and restarted at its beginning.
 */
export function placeShape(shape: ShapeId, n: number, s: Seeds, t: number, series: ArrayLike<number>, out: Float32Array, jumped?: Uint8Array) {
  const { a, b, w, g, h } = s;
  for (let i = 0, o = 0; i < n; i++, o += 4) {
    let x = 0, y = 0, z = 0, c = 0;
    switch (shape) {
      case 'tore': {
        const u = a[i] * TAU;
        const v = b[i] * TAU + t * 0.32;
        const r = 0.5 + g[i] * 0.006;
        const ring = 0.6 + r * Math.cos(v);
        x = ring * Math.cos(u) * 1.12;
        z = ring * Math.sin(u) * 1.12;
        y = r * Math.sin(v) * 1.15;
        c = 0.5 + 0.5 * Math.sin(v);
        break;
      }
      case 'envol': {
        const p = (a[i] + t * 0.035) % 1;
        const spread = 0.012 + p * p * 0.2;
        x = -1.3 + 1.95 * Math.pow(p, 0.62) + g[i] * spread;
        y = -0.72 + 1.6 * Math.pow(p, 3) + h[i] * spread * 0.45;
        z = (b[i] - 0.5) * spread * 4;
        c = Math.min(1, Math.max(0, 0.5 + g[i] * 0.3 * p));
        break;
      }
      case 'vague': {
        x = (a[i] * 2 - 1) * 1.35;
        z = (b[i] * 2 - 1) * 0.95;
        const k = Math.sin(x * 2.6 - t * 1.1 + z * 0.8);
        y = 0.27 * k + 0.12 * Math.sin(z * 4.2 + t * 0.8) + 0.06 * Math.sin(x * 7 + t * 1.7) + g[i] * 0.006;
        x += 0.16 * k; // leaning crests
        c = Math.min(1, Math.max(0, 0.5 + y * 1.15));
        break;
      }
      case 'strates': {
        const k = Math.floor(a[i] * 7);
        x = (((b[i] + t * 0.008 * (k + 2)) % 1) * 2 - 1) * 1.3;
        z = (w[i] * 2 - 1) * 0.65;
        y = -0.57 + k * 0.19 + 0.12 * Math.sin(x * 2.1 + k * 0.7 + t * 0.4) + 0.05 * Math.sin(z * 5 + k) + g[i] * 0.018;
        c = k / 6;
        break;
      }
      case 'essaim': {
        const node = i % NODES;
        const hub = node % HUBS;
        const ha = (hub / HUBS) * TAU + 0.4;
        const hx = Math.cos(ha) * 0.52, hz = Math.sin(ha) * 0.52, hy = 0.18;
        // Nodes spread on a disc by the golden angle, so they never line up.
        const nr = 1.3 * Math.sqrt((node + 0.5) / NODES);
        const na = node * 2.39996;
        const nx = Math.cos(na) * nr, nz = Math.sin(na) * nr;
        const ny = -0.5 + 0.16 * Math.sin(node * 1.7 + t * 0.9);
        const role = w[i];
        if (role < 0.16) {
          // Arches from the top to each hub.
          const p = (b[i] + t * 0.06) % 1;
          x = hx * Math.sin((p * Math.PI) / 2);
          z = hz * Math.sin((p * Math.PI) / 2);
          y = hy + (0.86 - hy) * Math.cos((p * Math.PI) / 2);
          c = 0.55;
        } else if (role < 0.5) {
          const p = (b[i] + t * 0.12) % 1;
          x = hx + (nx - hx) * p;
          z = hz + (nz - hz) * p;
          y = hy + (ny - hy) * p * (0.6 + 0.4 * p);
          c = 0.35 + 0.3 * p;
        } else {
          x = nx + g[i] * 0.016;
          z = nz + h[i] * 0.016;
          y = ny + (a[i] - 0.5) * 0.05;
          c = node % 3 === 0 ? 1 : 0.05;
        }
        break;
      }
      case 'galaxie': {
        const r = 0.05 + 1.3 * Math.pow(a[i], 0.62);
        const arm = Math.floor(b[i] * 4);
        const th = (arm / 4) * TAU + r * 3.4 + t * 0.12 + g[i] * 0.16;
        x = Math.cos(th) * r;
        z = Math.sin(th) * r;
        y = h[i] * 0.075 * Math.max(0.15, 1.15 - r);
        c = Math.min(1, r / 1.25);
        break;
      }
      case 'sphere': {
        const cy = 1 - 2 * ((i + 0.5) / n);
        const cr = Math.sqrt(Math.max(0, 1 - cy * cy));
        const th = i * 2.399963;
        const sx = Math.cos(th) * cr, sz = Math.sin(th) * cr;
        const r = 0.82 + 0.09 * Math.sin(sx * 5 + t * 1.2) * Math.sin(cy * 5 - t * 0.9) + (w[i] < 0.12 ? -0.45 * b[i] : 0);
        x = sx * r;
        y = cy * r;
        z = sz * r;
        c = 0.5 + 0.5 * cy;
        break;
      }
      case 'helice': {
        const p = (a[i] + t * 0.015) % 1;
        const th = p * TAU * 2.6 + t * 0.35;
        x = (p * 2 - 1) * 1.35;
        if (w[i] < 0.72) {
          const side = w[i] < 0.36 ? 0 : Math.PI;
          y = Math.cos(th + side) * 0.48 + g[i] * 0.022;
          z = Math.sin(th + side) * 0.48 + h[i] * 0.022;
          c = side ? 1 : 0;
        } else {
          const step = Math.floor(p * 34) / 34;
          const thr = step * TAU * 2.6 + t * 0.35;
          const k = b[i] * 2 - 1;
          x = (step * 2 - 1) * 1.35;
          y = Math.cos(thr) * 0.46 * k;
          z = Math.sin(thr) * 0.46 * k;
          c = b[i];
        }
        break;
      }
      case 'marche': {
        const m = series.length;
        const p = a[i];
        let v = 0.5;
        if (m > 1) {
          const f = p * (m - 1);
          const k = Math.min(m - 2, Math.floor(f));
          v = series[k] + (series[k + 1] - series[k]) * (f - k);
        }
        const top = -0.62 + 1.25 * v;
        x = -1.3 + 2.6 * p;
        if (w[i] < 0.55) {
          y = top + g[i] * 0.009;
          c = 1;
        } else {
          y = -0.75 + (top + 0.75) * Math.pow(b[i], 0.7); // denser near the line
          c = b[i] * 0.6;
        }
        z = h[i] * 0.05;
        break;
      }
    }
    if (jumped) jumped[i] = Math.abs(x - out[o]) + Math.abs(y - out[o + 1]) + Math.abs(z - out[o + 2]) > 0.4 ? 1 : 0;
    out[o] = x;
    out[o + 1] = y;
    out[o + 2] = z;
    out[o + 3] = c;
  }
}

/** Scales prices to 0…1 on at most `max` points. A flat or missing history gives a flat middle line. */
export function normalizeSeries(prices: number[], max = 160): number[] {
  const step = Math.max(1, Math.ceil(prices.length / max));
  const p = prices.filter((_, i) => i % step === 0 || i === prices.length - 1);
  let lo = Infinity, hi = -Infinity;
  for (const v of p) {
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  return p.map((v) => (hi > lo ? (v - lo) / (hi - lo) : 0.5));
}
