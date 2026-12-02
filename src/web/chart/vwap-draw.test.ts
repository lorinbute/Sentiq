// FD-VWAPIND: what [DE] VWAP draws: its labels, its levels, its table.
import { describe, expect, it } from 'vitest';
import type { Candle } from '../../shared/indicator/slingshot.ts';
import { DEFAULT_VWAP_IND_PARAMS, type VwapIndParams } from '../../shared/indicator/vwap-params.ts';
import type { VwapIndMarker, VwapIndSignal } from '../../shared/indicator/vwap-indicator.ts';
import { vwapSegments, vwapShapes, vwapTable } from './vwap-draw.ts';

const c = (i: number): Candle => ({ t: i * 60_000, o: 100, h: 101 + i, l: 99 - i, c: 100, v: 1 });
const candles = [c(0), c(1), c(2), c(3)];
const P = (p: Partial<VwapIndParams> = {}): VwapIndParams => ({ ...DEFAULT_VWAP_IND_PARAMS, ...p });
const sig = (s: Partial<VwapIndSignal>): VwapIndSignal => ({ side: 'long', bar: 1, time: 60_000, entry: 100, sl: 98, tp: 102, outcome: 'active', provisional: false, ...s });

describe('[DE] VWAP on the chart', () => {
  it('a LONG under its candle, its TAKE PROFIT above, its STOP LOSS and EXIT under; a SHORT the other way; stacked on one side', () => {
    const m: VwapIndMarker[] = [
      { bar: 1, side: 'long', kind: 'signal', state: '' },
      { bar: 2, side: 'long', kind: 'exit', state: 'Exit' },
      { bar: 2, side: 'short', kind: 'signal', state: 'Forming' },
      { bar: 3, side: 'short', kind: 'tp', state: 'Tp' },
      { bar: 3, side: 'long', kind: 'signal', state: '' },
    ];
    const s = vwapShapes(m, candles, P({ longExitColor: '#123456', shortFormingSize: 'Large' }));
    expect(s.map((x) => [x.bar, x.text, x.position, x.price, x.stack ?? 0])).toEqual([
      [1, 'LONG', 'below', 98, 0],
      [2, 'EXIT', 'below', 97, 0],
      [2, 'SHORT', 'above', 103, 0],
      [3, 'TAKE PROFIT', 'below', 96, 0],
      [3, 'LONG', 'below', 96, 1],
    ]);
    expect(s[1]?.color).toBe('#123456');
    expect(s[2]?.size.w).toBe(44);
  });

  it('„Show TP / SL / Exit Labels” off: only the LONG / SHORT labels', () => {
    const m: VwapIndMarker[] = [
      { bar: 1, side: 'long', kind: 'signal', state: 'Failed' },
      { bar: 2, side: 'long', kind: 'sl', state: 'Sl' },
      { bar: 2, side: 'short', kind: 'signal', state: '' },
      { bar: 3, side: 'short', kind: 'tp', state: 'Tp' },
      { bar: 3, side: 'long', kind: 'exit', state: 'Exit' },
    ];
    expect(vwapShapes(m, candles, P({ showLabels: false })).map((x) => x.text)).toEqual(['LONG', 'SHORT']);
    expect(vwapShapes(m, candles, P()).map((x) => x.text)).toEqual(['LONG', 'STOP LOSS', 'SHORT', 'TAKE PROFIT', 'EXIT']);
  });

  it('the levels of each side\'s latest signal, to its end or past the last candle; hidden after the exit unless asked', () => {
    const active = vwapSegments({ signals: [sig({})], forming: null }, P({ levelExtend: 5 }), 4, 2);
    expect(active.filter((x) => x.width > 0).map((x) => [x.fromBar, x.toBar, x.price])).toEqual([
      [1, 8, 102],
      [1, 8, 98],
    ]);
    expect(active.filter((x) => x.label).map((x) => x.label?.text)).toEqual([
      ['TAKE PROFIT', '102.00'],
      ['STOP LOSS', '98.00'],
    ]);
    const ended = { signals: [sig({ outcome: 'tp', closedBar: 2 })], forming: null };
    expect(vwapSegments(ended, P(), 4, 2)).toEqual([]);
    expect(vwapSegments(ended, P({ hideOnExit: false }), 4, 2).filter((x) => x.width > 0).map((x) => x.toBar)).toEqual([2, 2]);
    // After the band: no take profit line.
    expect(vwapSegments({ signals: [sig({ tp: null })], forming: null }, P({ afterBand: true }), 4, 2).filter((x) => x.width > 0).map((x) => x.price)).toEqual([98]);
    expect(vwapSegments({ signals: [sig({})], forming: null }, P({ showLines: false, showLabels: false }), 4, 2)).toEqual([]);
  });

  it('the table: each shown signal\'s levels (none with the table off)', () => {
    const r = { signals: [sig({}), sig({ side: 'short', bar: 2, sl: 103, tp: null })], forming: null };
    expect(vwapTable(r, P()).map((x) => [x.side, x.tp, x.sl])).toEqual([
      ['long', 102, 98],
      ['short', null, 103],
    ]);
    expect(vwapTable(r, P({ showTable: false }))).toEqual([]);
  });
});
