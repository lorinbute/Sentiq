import { describe, expect, it } from 'vitest';
import { cellCount, cellRects, chartLayoutsSchema, LAYOUTS, layoutById, resizeCells, salvageChartLayouts } from './layouts.ts';

// FD-TVLAYOUT §2: TradingView's layouts up to 9 charts, as its popover shows them (capture of 3 Dec 2026).
describe('FD-TVLAYOUT: the layouts', () => {
  it('46 in all: 1, 2, 6, 10, 10, 6, 3, 4, 4 for 1–9 charts, ids unique, each with its count of charts', () => {
    expect(LAYOUTS).toHaveLength(46);
    const per = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => LAYOUTS.filter((l) => l.count === n).length);
    expect(per).toEqual([1, 2, 6, 10, 10, 6, 3, 4, 4]);
    expect(new Set(LAYOUTS.map((l) => l.id)).size).toBe(46);
    for (const l of LAYOUTS) expect(cellCount(l.node)).toBe(l.count);
  });

  it('the charts tile the screen: no gap, no overlap, in reading order', () => {
    for (const l of LAYOUTS) {
      const r = cellRects(l.node);
      expect(r).toHaveLength(l.count);
      expect(r.reduce((s, x) => s + x.w * x.h, 0)).toBeCloseTo(1, 9);
      for (const x of r) expect(x.x >= 0 && x.y >= 0 && x.x + x.w <= 1 + 1e-9 && x.y + x.h <= 1 + 1e-9).toBe(true);
    }
    // 3-3: one on the left, two stacked on the right.
    expect(cellRects(layoutById('3-3')!.node)).toEqual([
      { x: 0, y: 0, w: 0.5, h: 1 },
      { x: 0.5, y: 0, w: 0.5, h: 0.5 },
      { x: 0.5, y: 0.5, w: 0.5, h: 0.5 },
    ]);
    // 9-2: five on top, four under.
    const r92 = cellRects(layoutById('9-2')!.node);
    expect(r92.filter((x) => x.y === 0)).toHaveLength(5);
  });

  it('a new layout keeps the charts in order and fills places never used with the active one; fewer places hide the last, kept', () => {
    const a = { symbol: 'BTC/USDT', tf: '1h' as const };
    const b = { symbol: 'stock:AAPL', tf: '5m' as const };
    expect(resizeCells([a, b], 4, 1)).toEqual({ cells: [a, b, b, b], active: 1 });
    // FIX-LAYOUTKEEP: the hidden ones are kept for a larger layout.
    expect(resizeCells([a, b], 1, 1)).toEqual({ cells: [a, b], active: 0 });
    expect(resizeCells([a, b], 2, 0)).toEqual({ cells: [a, b], active: 0 });
    expect(resizeCells([], 3, 0)).toEqual({ cells: [], active: 0 });
  });

  it('saved: a phone layout of more than 4 charts, an unknown id or a bad chart is refused; stored, each part falls back alone', () => {
    expect(chartLayoutsSchema.parse({})).toEqual({
      wide: { id: '1-1', cells: [], active: 0 },
      phone: { id: '1-1', cells: [], active: 0 },
      sync: { symbol: false, interval: false, crosshair: false, time: false },
    });
    expect(chartLayoutsSchema.safeParse({ phone: { id: '5-1', cells: [], active: 0 } }).success).toBe(false);
    expect(chartLayoutsSchema.safeParse({ wide: { id: '10-1', cells: [], active: 0 } }).success).toBe(false);
    expect(chartLayoutsSchema.safeParse({ wide: { id: '2-1', cells: [{ symbol: 'nope', tf: '1h' }], active: 0 } }).success).toBe(false);
    expect(chartLayoutsSchema.safeParse({ wide: { id: '9-1', cells: [{ symbol: 'index:SPX', tf: '1d' }], active: 8 } }).success).toBe(true);
    // FIX-LAYOUTKEEP: a layout of 1 with 4 charts kept (3 hidden); never more than the mode's 9 (phone 4).
    const cell = { symbol: 'BTC/USDT', tf: '1h' };
    expect(chartLayoutsSchema.safeParse({ phone: { id: '1-1', cells: [cell, cell, cell, cell], active: 0 } }).success).toBe(true);
    expect(chartLayoutsSchema.safeParse({ phone: { id: '1-1', cells: [cell, cell, cell, cell, cell], active: 0 } }).success).toBe(false);
    expect(chartLayoutsSchema.safeParse({ wide: { id: '2-1', cells: Array(10).fill(cell), active: 0 } }).success).toBe(false);
    const s = salvageChartLayouts({ wide: { id: 'x' }, phone: { id: '2-2', cells: [{ symbol: 'ETH/USDT', tf: '15m' }], active: 0 }, sync: { symbol: true } });
    expect(s.wide).toEqual({ id: '1-1', cells: [], active: 0 });
    expect(s.phone.id).toBe('2-2');
    expect(s.sync).toEqual({ symbol: true, interval: false, crosshair: false, time: false });
    expect(salvageChartLayouts('junk').wide.id).toBe('1-1');
  });
});
