import { defaultVisual, type VisualSettings } from '../../core/settings';
import type { EngineLook, PointStyle, RGB, Tool } from './engine';
import { isShape } from './shapes';

export interface Palette {
  id: string;
  label: string;
  /** From the back of the shape to its brightest parts. */
  colors: [string, string, string];
  /** Buttons and highlights. */
  accent: string;
}

export const palettes: Palette[] = [
  { id: 'ultraviolet', label: 'Ultraviolet', colors: ['#3d22d6', '#c531d9', '#ff86c8'], accent: '#ff3fae' },
  { id: 'braise', label: 'Braise', colors: ['#ff2a1f', '#ffb02e', '#48f03c'], accent: '#4dff3a' },
  { id: 'craie', label: 'Craie', colors: ['#6f7480', '#c9ccd4', '#ffffff'], accent: '#f3f3f6' },
  { id: 'cuivre', label: 'Cuivre', colors: ['#a3121c', '#ff7a2b', '#ffe27a'], accent: '#ffa436' },
  { id: 'lagon', label: 'Lagon', colors: ['#0b3fd1', '#12c7e6', '#d2fff4'], accent: '#2fe3ee' },
  { id: 'sniper', label: 'Sniper', colors: ['#044d3a', '#00e599', '#d8ffe9'], accent: '#00e599' },
];

export const points: { id: PointStyle; label: string }[] = [
  { id: 'round', label: 'Ronds' },
  { id: 'square', label: 'Pixels' },
  { id: 'ring', label: 'Anneaux' },
  { id: 'spark', label: 'Éclats' },
];

export const tools: { id: Tool; label: string; hint: string }[] = [
  { id: 'rotate', label: 'Tourner', hint: 'Glissez pour faire tourner la forme' },
  { id: 'grab', label: 'Attraper', hint: 'Attrapez des particules et lancez-les' },
  { id: 'push', label: 'Repousser', hint: 'Appuyez pour écarter les particules' },
  { id: 'pull', label: 'Attirer', hint: 'Appuyez pour les attirer vers vous' },
  { id: 'swirl', label: 'Tourbillon', hint: 'Appuyez pour créer un vortex' },
  { id: 'move', label: 'Déplacer', hint: 'Glissez pour déplacer toute la forme' },
];

const HEX = /^#[0-9a-f]{6}$/i;
const hex = (v: string, fallback: string) => (HEX.test(v) ? v : fallback);

export function toRGB(h: string): RGB {
  const n = parseInt(h.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function paletteOf(v: VisualSettings): Palette {
  if (v.palette === 'perso') {
    const b = hex(v.colorB, defaultVisual.colorB);
    return { id: 'perso', label: 'Perso', colors: [hex(v.colorA, defaultVisual.colorA), b, hex(v.colorC, defaultVisual.colorC)], accent: b };
  }
  return palettes.find((p) => p.id === v.palette) ?? palettes[0];
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Saved settings → engine input, with anything out of range brought back. */
export function engineLook(v: VisualSettings): EngineLook {
  const p = paletteOf(v);
  return {
    shape: isShape(v.shape) ? v.shape : 'tore',
    colors: [toRGB(p.colors[0]), toRGB(p.colors[1]), toRGB(p.colors[2])],
    point: points.find((x) => x.id === v.point)?.id ?? 'round',
    tool: tools.find((x) => x.id === v.tool)?.id ?? 'rotate',
    count: Math.round(clamp(v.count, 2_000, 60_000)),
    size: clamp(v.size, 0.5, 8),
    speed: clamp(v.speed, 0, 4),
    turbulence: clamp(v.turbulence, 0, 2),
    force: clamp(v.force, 0, 3),
    glow: v.glow,
    zoom: clamp(v.zoom, 0.4, 2.5),
    offsetX: clamp(v.offsetX, -0.9, 0.9),
    offsetY: clamp(v.offsetY, -0.9, 0.9),
  };
}
