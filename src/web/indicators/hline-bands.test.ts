// FIX-HLINEFULL (25 nov. 2026, the user: the bands' background „trebuie până la capăt în dreapta”, Stoch RSI): the fill
// between two hlines across the whole pane, edge to edge, and every hline in the pane's autoscale.
import { describe, expect, it } from 'vitest';
import { HBandsPrimitive } from './vendor/render/primitives.ts';

describe('the fills between hlines (FIX-HLINEFULL)', () => {
  const band = (prices: number[], bands: Array<{ p1: number; p2: number; color: string }>) => {
    const p = new HBandsPrimitive();
    // A price scale of 0…100 over 200 px: y = 200 − 2 × price.
    const series = { priceToCoordinate: (v: number) => 200 - 2 * v };
    p.attached({ chart: {} as never, series: series as never, requestUpdate: () => {} } as never);
    p.setData(bands, prices);
    return p;
  };

  it('draws each band from the pane’s left edge to its right edge, between its two prices', () => {
    const rects: number[][] = [];
    const ctx = { fillStyle: '', fillRect: (x: number, y: number, w: number, h: number) => rects.push([x, y, w, h]) };
    const p = band([80, 20], [{ p1: 80, p2: 20, color: 'rgba(33,150,243,0.1)' }]);
    const target = { useMediaCoordinateSpace: (f: (s: { context: typeof ctx; mediaSize: { width: number; height: number } }) => void) => f({ context: ctx, mediaSize: { width: 640, height: 200 } }) };
    p.paneViews()[0]!.renderer()!.draw(target as never);
    expect(rects).toEqual([[0, 40, 640, 120]]);
    expect(p.paneViews()[0]!.zOrder?.()).toBe('bottom');
  });

  it('keeps every hline in the autoscale (they always fit, as hline() in TradingView); none without prices', () => {
    expect(band([80, 50, 20], []).autoscaleInfo()).toEqual({ priceRange: { minValue: 20, maxValue: 80 } });
    expect(band([], []).autoscaleInfo()).toBeNull();
    expect(band([Number.NaN, 70], []).autoscaleInfo()).toEqual({ priceRange: { minValue: 70, maxValue: 70 } });
  });
});
