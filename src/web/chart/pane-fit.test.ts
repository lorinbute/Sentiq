// FIX-PANEFIT (1 dec. 2026): a pane's height only from its grab handle; a lower pane always fits its data, its columns
// (Volume) standing on its bottom edge with their base in the scale.
import { describe, expect, it } from 'vitest';
import { gripFactors } from './CandleChart.tsx';
import { IndicatorRenderer } from '../indicators/vendor/render/renderer.ts';

describe('the grab handle (FIX-PANEFIT)', () => {
  it('the separator under the price pane: it grows, the pane under it shrinks; the factors are of the price pane', () => {
    const f = gripFactors([300, 100, 100], 0, 30);
    expect(f[0]).toBe(1);
    expect(f[1]).toBeCloseTo(70 / 330, 9);
    expect(f[2]).toBeCloseTo(100 / 330, 9);
  });

  it('between two lower panes: the price pane keeps its height; neither goes under 40 px', () => {
    expect(gripFactors([300, 100, 100], 1, -20)).toEqual([1, 80 / 300, 120 / 300]);
    const f = gripFactors([300, 100, 100], 1, 500);
    expect(f[2]! * 300).toBeCloseTo(40, 9);
    expect(f[1]! * 300).toBeCloseTo(160, 9);
  });
});

describe('a lower pane’s columns (FIX-PANEFIT)', () => {
  const fake = () => {
    const applied: unknown[] = [];
    const chart = { priceScale: () => ({ options: () => ({ scaleMargins: { top: 0.2, bottom: 0.1 } }), applyOptions: (o: unknown) => applied.push(o) }) };
    // The renderer's helpers, without a real chart (its private methods).
    const r = new IndicatorRenderer(chart as never) as unknown as {
      histScaleOptions: (pane: number, base: number) => { autoscaleInfoProvider?: (o: () => unknown) => unknown };
      anchorBase: (pane: number, data: { value: number | null }[], base: number) => void;
    };
    return { r, applied };
  };

  it('their base (Volume’s 0) is in the autoscale; not in the price pane', () => {
    const { r } = fake();
    const p = r.histScaleOptions(1, 0).autoscaleInfoProvider!;
    expect(p(() => ({ priceRange: { minValue: 1_000_000, maxValue: 9_000_000 } }))).toEqual({ priceRange: { minValue: 0, maxValue: 9_000_000 } });
    expect(p(() => null)).toBeNull();
    // FIX-VOLFLAT: every column at its base (no volume): one unit above it, the base on the bottom edge (not in the middle).
    expect(p(() => ({ priceRange: { minValue: 0, maxValue: 0 } }))).toEqual({ priceRange: { minValue: 0, maxValue: 1 } });
    expect(p(() => ({ priceRange: { minValue: 500, maxValue: 500 } }))).toEqual({ priceRange: { minValue: 0, maxValue: 500 } });
    expect(r.histScaleOptions(0, 0).autoscaleInfoProvider).toBeUndefined();
  });

  it('no value under the base: no margin under it (the bars on the bottom edge); a value under it (MACD) or the price pane: left as it is', () => {
    const a = fake();
    a.r.anchorBase(1, [{ value: 5 }, { value: null }, { value: 0 }], 0);
    expect(a.applied).toEqual([{ scaleMargins: { top: 0.2, bottom: 0 } }]);
    const b = fake();
    b.r.anchorBase(1, [{ value: 5 }, { value: -2 }], 0);
    b.r.anchorBase(0, [{ value: 5 }], 0);
    expect(b.applied).toEqual([]);
    // Anchored, then values under the base: the pane's own margin back.
    const c = fake();
    c.r.anchorBase(1, [{ value: 5 }], 0);
    c.r.anchorBase(1, [{ value: -1 }], 0);
    expect(c.applied).toEqual([{ scaleMargins: { top: 0.2, bottom: 0 } }, { scaleMargins: { top: 0.2, bottom: 0.1 } }]);
  });
});
