// FD-INDTEMPLATES §3 and §5: an indicator's settings given to a copy, or to every chart of a layout.
import { describe, expect, it } from 'vitest';
import { chartOwnSchema, type ChartOwn } from '../../shared/chart-own.ts';
import type { SavedLayout } from '../../shared/layouts.ts';
import type { Study } from '../../shared/studies.ts';
import { appliedNote, lookOf, onLayout, onOwn, premiumChartOf, premiumChartPrefs, withLook } from './apply-all.ts';

const rsi = (uid: string, length = 14, extra: Partial<Study> = {}): Study => ({ uid, id: 'rsi', inputs: { length }, visible: true, ...extra });
const ema = (uid: string): Study => ({ uid, id: 'ema', inputs: { length: 50 }, visible: true });
const own = (studies: Study[], charts: Record<string, unknown> = {}): ChartOwn => chartOwnSchema.parse({ studies, charts });
const look = { inputs: { length: 21 }, plots: { plot0: { color: '#FF0000' } }, visible: false, height: 0.6 };

describe('an indicator’s settings', () => {
  it('a copy takes the inputs, the style, the eye and the pane height (the user: „2. b”); its uid stays', () => {
    const before = rsi('aaaaaa', 14, { height: 0.4, hlines: { h0: { price: 80 } }, fills: { f0: { visible: false } } });
    expect(withLook(before, look)).toEqual({ uid: 'aaaaaa', id: 'rsi', visible: false, height: 0.6, inputs: { length: 21 }, plots: { plot0: { color: '#FF0000' } } });
    // A template with the default height: the copy's dragged height goes.
    expect(withLook(before, { inputs: {}, visible: true })).toEqual({ uid: 'aaaaaa', id: 'rsi', visible: true, inputs: {} });
    expect(lookOf({ inputs: { length: 3 }, plots: undefined, visible: true })).toEqual({ inputs: { length: 3 }, visible: true });
  });

  it('a chart: every copy of the indicator (the user: „dacă e de 2 ori normal că ambele”), the others untouched', () => {
    const o = own([rsi('aaaaaa'), ema('bbbbbb'), rsi('cccccc', 7)]);
    const r = onOwn(o, { kind: 'study', id: 'rsi', look });
    expect(r?.studies.map((s) => s.inputs.length)).toEqual([21, 50, 21]);
    expect(r?.studies[1]).toBe(o.studies[1]);
    expect(r?.charts).toEqual(o.charts);
    expect(onOwn(own([ema('bbbbbb')]), { kind: 'study', id: 'rsi', look })).toBeNull();
  });

  it('a layout: each chart that has it, the hidden ones too; a chart never given its own gets the common ones', () => {
    const common = own([rsi('common', 10)]);
    const layout: SavedLayout = {
      id: '2-1',
      active: 0,
      cells: [
        { symbol: 'BTC/USDT', tf: '1m', own: own([rsi('aaaaaa'), rsi('dddddd', 7)]) },
        { symbol: 'stock:AAPL', tf: '5m', own: own([ema('bbbbbb'), rsi('eeeeee', 9)]) },
        // Hidden by the 2-chart layout (FIX-LAYOUTKEEP).
        { symbol: 'ETH/USDT', tf: '1h', own: own([rsi('ffffff'), rsi('gggggg', 30)]) },
        { symbol: 'SOL/USDT', tf: '1h', own: own([ema('hhhhhh')]) },
        { symbol: 'XRP/USDT', tf: '1h' },
      ],
    };
    const r = onLayout(layout, common, { kind: 'study', id: 'rsi', look });
    expect(r.count).toBe(4);
    expect(r.layout.cells.map((c) => c.own?.studies.map((s) => s.inputs.length))).toEqual([[21, 21], [50, 21], [21, 21], [50], [21]]);
    expect(r.layout.cells[3]).toBe(layout.cells[3]);
    expect(r.layout.cells[4]?.own?.studies[0]?.uid).toBe('common');
    expect(r.layout.id).toBe('2-1');
    const none = onLayout({ ...layout, cells: [layout.cells[3]!] }, own([]), { kind: 'study', id: 'rsi', look });
    expect(none.count).toBe(0);
    expect(none.layout.cells[0]).toBe(layout.cells[3]);
  });

  it('a premium indicator: its eye and (the LMA) its pane, on the charts it is on', () => {
    expect(premiumChartOf('lma', { lmaHidden: true, lmaPane: 0.3 })).toEqual({ hidden: true, pane: 0.3 });
    expect(premiumChartOf('devwap', { vwapHidden: false, lmaPane: 0.3 })).toEqual({ hidden: false });
    expect(premiumChartPrefs('lma', { hidden: false, pane: 0.4 })).toEqual({ lmaHidden: false, lmaPane: 0.4 });
    expect(premiumChartPrefs('slingshot', { hidden: true, pane: 0.4 })).toEqual({ slingshotHidden: true });
    const layout: SavedLayout = {
      id: '2-1',
      active: 0,
      cells: [
        { symbol: 'BTC/USDT', tf: '1m', own: own([], { showLma: true, lmaHidden: false, lmaPane: 0.25 }) },
        { symbol: 'ETH/USDT', tf: '1m', own: own([], { showLma: false }) },
        { symbol: 'SOL/USDT', tf: '1m' },
      ],
    };
    const r = onLayout(layout, own([], { showLma: true }), { kind: 'premium', key: 'lma', chart: { hidden: true, pane: 0.5 } });
    expect(r.count).toBe(2);
    expect(r.layout.cells.map((c) => c.own && [c.own.charts.showLma, c.own.charts.lmaHidden, c.own.charts.lmaPane])).toEqual([
      [true, true, 0.5],
      [false, false, 0.25],
      [true, true, 0.5],
    ]);
  });

  it('the note after it', () => {
    expect(appliedNote(4)).toBe('Aplicat pe 4 grafice.');
    expect(appliedNote(20)).toBe('Aplicat pe 20 de grafice.');
    expect(appliedNote(1)).toBe('Niciun alt grafic nu are acest indicator; setările au fost salvate pe acesta.');
  });
});
