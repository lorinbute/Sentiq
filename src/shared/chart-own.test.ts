// FD-CHARTOWN, TD-CHARTOWN §1: a chart's own indicators and „Pozițiile mele”, and the common ones.
import { describe, expect, it } from 'vitest';
import { CHART_OWN_KEYS, chartOwnSchema, commonPatch, mergeOwn, ownOf, sameJson, sameOwn, splitOwn, withOwn } from './chart-own.ts';
import { chartLayoutsSchema, salvageChartLayouts } from './layouts.ts';
import { settingsSchema } from './settings.ts';

const rsi = { uid: 'rsi000001', id: 'rsi' as const, inputs: {}, visible: true };
const macd = { uid: 'macd00001', id: 'macd' as const, inputs: {}, visible: false };

describe('ownOf / withOwn', () => {
  it('the common ones: the charts keys that are a chart’s (defaults filled in) and the list', () => {
    const o = ownOf({ charts: { symbol: 'BTC/USDT', logScale: true, showLma: false, paneOrder: ['lma'] }, studies: [rsi] });
    expect(Object.keys(o.charts).sort()).toEqual([...CHART_OWN_KEYS].sort());
    expect(o.charts.showLma).toBe(false);
    expect(o.charts.showPositions).toBe(true);
    expect(o.charts.paneOrder).toEqual(['lma']);
    expect(o.studies).toEqual([rsi]);
    expect('symbol' in o.charts || 'logScale' in o.charts).toBe(false);
  });
  it('an older server’s or a broken part falls back alone; nothing at all: the defaults', () => {
    expect(ownOf({ charts: { lmaPane: 9 }, studies: [rsi] }).studies).toEqual([rsi]);
    expect(ownOf({ charts: { lmaPane: 9 }, studies: [rsi] }).charts.lmaPane).toBe(0.25);
    expect(ownOf({ charts: { showVwap: true }, studies: [{ uid: 'x' }] as never }).charts.showVwap).toBe(true);
    expect(ownOf({ charts: { showVwap: true }, studies: [{ uid: 'x' }] as never }).studies).toEqual([]);
    expect(ownOf(undefined)).toEqual(chartOwnSchema.parse({}));
  });
  it('a chart sees its keys over the common ones; the common keys (symbol, logScale) stay', () => {
    const s = { charts: { symbol: 'BTC/USDT', logScale: true, showLma: true }, studies: [rsi], other: 1 };
    const own = ownOf({ charts: { showLma: false }, studies: [macd] });
    const v = withOwn(s, own);
    expect(v.charts).toMatchObject({ symbol: 'BTC/USDT', logScale: true, showLma: false });
    expect(v.studies).toEqual([macd]);
    expect(v.other).toBe(1);
    expect(withOwn(s, undefined)).toBe(s);
  });
});

describe('splitOwn / mergeOwn / commonPatch', () => {
  it('a change split: the chart’s keys and list, the rest (common charts keys too)', () => {
    expect(splitOwn({ charts: { showPositions: false, logScale: true }, studies: [rsi], market: { defaultTf: '5m' } })).toEqual({
      own: { charts: { showPositions: false }, studies: [rsi] },
      rest: { charts: { logScale: true }, market: { defaultTf: '5m' } },
    });
    expect(splitOwn({ charts: { symbol: 'ETH/USDT' } })).toEqual({ own: null, rest: { charts: { symbol: 'ETH/USDT' } } });
    expect(splitOwn({ studies: [] })).toEqual({ own: { studies: [] }, rest: null });
    expect(splitOwn({ studyMemory: [] })).toEqual({ own: null, rest: { studyMemory: [] } });
  });
  it('merged: the charts keys over the old ones, the list replaced; the mirror is the whole part', () => {
    const own = ownOf({ studies: [rsi] });
    const next = mergeOwn(own, { charts: { showSlingshot: false } });
    expect(next.charts).toEqual({ ...own.charts, showSlingshot: false });
    expect(next.studies).toBe(own.studies);
    expect(mergeOwn(own, { studies: [macd] }).studies).toEqual([macd]);
    expect(commonPatch(next)).toEqual({ charts: next.charts, studies: [rsi] });
  });
  it('equal whatever the keys’ order; absent equals absent only', () => {
    expect(sameJson({ a: 1, b: [1, { c: 2, d: 3 }] }, { b: [1, { d: 3, c: 2 }], a: 1 })).toBe(true);
    expect(sameJson({ a: 1 }, { a: 1, b: undefined })).toBe(true);
    expect(sameJson([1, 2], [2, 1])).toBe(false);
    expect(sameJson({ a: 1 }, { a: '1' })).toBe(false);
    const o = ownOf({});
    expect(sameOwn(o, ownOf({}))).toBe(true);
    expect(sameOwn(undefined, undefined)).toBe(true);
    expect(sameOwn(o, undefined)).toBe(false);
  });
});

describe('the layouts with each chart’s own part', () => {
  const own = { charts: { showPositions: false }, studies: [rsi] };
  it('saved with a chart’s own part (defaults filled in); a bad one is refused when saved', () => {
    const r = chartLayoutsSchema.parse({
      wide: {
        id: '2-1',
        cells: [
          { symbol: 'stock:ANT', tf: '1m', own },
          { symbol: 'stock:ANT', tf: '5m' },
        ],
        active: 0,
      },
    });
    expect(r.wide.cells[0]!.own!.charts.showPositions).toBe(false);
    expect(r.wide.cells[0]!.own!.charts.showLma).toBe(true);
    expect(r.wide.cells[1]!.own).toBeUndefined();
    const bad = { wide: { id: '2-1', cells: [{ symbol: 'stock:ANT', tf: '1m', own: { charts: {}, studies: [{ uid: 'x' }] } }], active: 0 } };
    expect(chartLayoutsSchema.safeParse(bad).success).toBe(false);
    expect(settingsSchema.safeParse({ chartLayouts: bad }).success).toBe(false);
  });
  it('stored: a chart’s part that no longer parses is dropped alone, the layout and the others stay', () => {
    const stored = {
      wide: {
        id: '2-1',
        cells: [
          { symbol: 'stock:ANT', tf: '1m', own: { charts: { lmaPane: 99 }, studies: [] } },
          { symbol: 'stock:ANT', tf: '5m', own },
        ],
        active: 1,
      },
      sync: { interval: true },
    };
    const s = salvageChartLayouts(stored);
    expect(s.wide.id).toBe('2-1');
    expect(s.wide.cells[0]!.own).toBeUndefined();
    expect(s.wide.cells[0]!.tf).toBe('1m');
    expect(s.wide.cells[1]!.own!.studies).toEqual([rsi]);
    expect(s.sync.interval).toBe(true);
  });
  it('FD-CHARTOWN §3: the interval not synced unless switched on', () => {
    expect(chartLayoutsSchema.parse({}).sync.interval).toBe(false);
    expect(chartLayoutsSchema.parse({ sync: { interval: true } }).sync.interval).toBe(true);
  });
});
