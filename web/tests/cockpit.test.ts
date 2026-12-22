import { describe, expect, it } from 'vitest';
import { PositionLedger } from '../src/core/ledger';
import { defaultExecution, defaultStrategy, defaultVisual, mergeSettings } from '../src/core/settings';
import { tokenRef } from '../src/core/types';
import { heatCells, realizedCurve, stageOf, winStreak } from '../src/ui/cockpit/data';
import { engineLook, paletteOf, palettes } from '../src/ui/cockpit/look';
import { makeSeeds, normalizeSeries, placeShape, shapes } from '../src/ui/cockpit/shapes';
import { NOW, token } from './fixtures';

const N = 3000;

/** Four closed trades: +10 %, −20 %, +5 %, +40 %. */
function history() {
  const l = new PositionLedger('paper');
  [1.1, 0.8, 1.05, 1.4].forEach((m, i) => {
    const t = tokenRef(token(`T${i}`));
    const buy = l.recordBuy({ token: t, quantity: 100, grossSOL: 1, feeSOL: 0, marketPriceSOL: 0.01, reason: 'strategyEntry', at: NOW + i * 1000 });
    l.recordSell({ positionId: buy.positionId, quantity: 100, grossSOL: m, feeSOL: 0, marketPriceSOL: 0.01 * m, reason: 'quickProfit', at: NOW + i * 1000 + 500 });
  });
  return l;
}

describe('particle shapes', () => {
  const seeds = makeSeeds(N);
  it.each(shapes.map((s) => s.id))('%s stays finite, in view and in the palette at any time', (id) => {
    const out = new Float32Array(N * 4);
    const spans = new Set<number>();
    for (const t of [0, 1.5, 60, 7200, 90_000]) {
      placeShape(id, N, seeds, t, [0, 0.4, 1, 0.2], out);
      for (let i = 0; i < N * 4; i += 4) {
        if (!(Math.abs(out[i]) <= 2.2 && Math.abs(out[i + 1]) <= 1.6 && Math.abs(out[i + 2]) <= 2.2 && out[i + 3] >= -0.01 && out[i + 3] <= 1.01))
          throw new Error(`${id} at ${t}: ${out.slice(i, i + 4)}`);
        spans.add(Math.round(out[i] * 10));
      }
    }
    expect(spans.size).toBeGreaterThan(12);
  });

  it('marks only the particles that restart their path', () => {
    const out = new Float32Array(N * 4);
    const jumped = new Uint8Array(N);
    placeShape('strates', N, seeds, 10, [], out);
    placeShape('strates', N, seeds, 10.016, [], out, jumped);
    const count = jumped.reduce((a, b) => a + b, 0);
    expect(count).toBeLessThan(N * 0.01);
  });

  it('normalizes prices', () => {
    expect(normalizeSeries([2, 4, 3])).toEqual([0, 1, 0.5]);
    expect(normalizeSeries([5, 5])).toEqual([0.5, 0.5]);
    const long = normalizeSeries(Array.from({ length: 1000 }, (_, i) => i), 100);
    expect(long.length).toBeLessThanOrEqual(101);
    expect(long[long.length - 1]).toBe(1);
  });
});

describe('dashboard figures come from the ledger', () => {
  it('win streak, heat cells and realized curve, losses included', () => {
    const l = history();
    expect(winStreak(l.closedPositions)).toBe(2);
    const cells = heatCells(l.closedPositions, 96);
    expect(cells.map((c) => c.win)).toEqual([true, false, true, true]);
    expect(cells[3].level).toBe(1);
    expect(heatCells(l.closedPositions, 2).length).toBe(2);
    expect(realizedCurve(l).map((p) => Number(p.v.toFixed(6)))).toEqual([0.1, -0.1, -0.05, 0.35]);
  });

  it('shows how far a trade is from its sale', () => {
    const l = new PositionLedger('paper');
    l.recordBuy({ token: tokenRef(token('AAA')), quantity: 1, grossSOL: 1, feeSOL: 0, marketPriceSOL: 1, reason: 'strategyEntry', at: NOW });
    const at = (price: number) => stageOf(l.openPositions, () => price, defaultStrategy, defaultExecution, true);
    expect(at(0.9)).toMatchObject({ step: 1, progress: 0 });
    expect(at(1.035).progress).toBeGreaterThan(0.4);
    expect(at(1.2).progress).toBe(1);
    l.markGem(l.positions[0].id, 80, 1.1, NOW);
    expect(at(10)).toMatchObject({ step: 2, progress: 0.5 });
    expect(stageOf([], () => 1, defaultStrategy, defaultExecution, false)).toMatchObject({ step: 0, progress: 0 });
  });
});

describe('dashboard look', () => {
  it('ignores damaged settings', () => {
    const look = engineLook({ ...defaultVisual, shape: 'x', point: 'y', tool: 'z', count: 1e9, size: -5, offsetX: 40 });
    expect(look).toMatchObject({ shape: 'tore', point: 'round', tool: 'rotate', count: 60_000, size: 0.5, offsetX: 0.9 });
    expect(paletteOf({ ...defaultVisual, palette: 'nope' })).toBe(palettes[0]);
    expect(paletteOf({ ...defaultVisual, palette: 'perso', colorB: 'red;}' }).accent).toBe(defaultVisual.colorB);
    expect(mergeSettings({ visual: { shape: 'galaxie', count: 'many' } }).visual).toMatchObject({ shape: 'galaxie', count: defaultVisual.count });
  });
});
