// FD-VWAPIND: what [DE] VWAP draws: its labels, its levels. FD-VWAPEMA: the risk / reward zones, the measured move.
// FD-VWAPCARD: no TP/SL table.
import { describe, expect, it } from 'vitest';
import type { Candle } from '../../shared/indicator/slingshot.ts';
import { DEFAULT_VWAP_IND_PARAMS, vwapIndParamsSchema, type VwapIndParams } from '../../shared/indicator/vwap-params.ts';
import type { VwapIndMarker, VwapIndSignal } from '../../shared/indicator/vwap-indicator.ts';
import * as draw from './vwap-draw.ts';
import { rrRatio, vwapSegments, vwapShapes, vwapZones } from './vwap-draw.ts';

const c = (i: number): Candle => ({ t: i * 60_000, o: 100, h: 101 + i, l: 99 - i, c: 100, v: 1 });
const candles = [c(0), c(1), c(2), c(3)];
const P = (p: Partial<VwapIndParams> = {}): VwapIndParams => ({ ...DEFAULT_VWAP_IND_PARAMS, ...p });
const sig = (s: Partial<VwapIndSignal>): VwapIndSignal => ({ side: 'long', bar: 1, time: 60_000, entry: 100, sl: 98, tp: 106, extreme: 94, extremeBar: 0, outcome: 'active', provisional: false, ...s });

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
    const active = vwapSegments({ signals: [sig({})], forming: null }, P({ levelExtend: 5, showMove: false }), 4, 2);
    expect(active.filter((x) => x.width > 0).map((x) => [x.fromBar, x.toBar, x.price])).toEqual([
      [1, 8, 106],
      [1, 8, 98],
    ]);
    expect(active.filter((x) => x.label).map((x) => x.label?.text)).toEqual([
      ['TAKE PROFIT', '106.00'],
      ['STOP LOSS', '98.00'],
    ]);
    const ended = { signals: [sig({ outcome: 'tp', closedBar: 2 })], forming: null };
    expect(vwapSegments(ended, P(), 4, 2)).toEqual([]);
    expect(vwapSegments(ended, P({ hideOnExit: false, showMove: false }), 4, 2).filter((x) => x.width > 0).map((x) => x.toBar)).toEqual([2, 2]);
    expect(vwapSegments({ signals: [sig({})], forming: null }, P({ showLines: false, showLabels: false, showMove: false }), 4, 2)).toEqual([]);
  });

  it('FD-VWAPEMA: the measured move, from the day’s low’s candle to the entry (a SHORT’s high, its label above); FD-VWAP235: off by default', () => {
    const only = { showLines: false, showLabels: false, showMove: true };
    const long = vwapSegments({ signals: [sig({})], forming: null }, P({ ...only, moveColor: '#ABCDEF' }), 4, 2);
    expect(long).toEqual([{ fromBar: 0, toBar: 1, price: 94, color: '#ABCDEF', width: 1, style: 'dotted', label: { text: ['LOW OF DAY'], bar: 0, placement: 'below', size: expect.any(Number) } }]);
    const short = vwapSegments({ signals: [sig({ side: 'short', entry: 100, sl: 102, tp: 94, extreme: 106 })], forming: null }, P(only), 4, 2);
    expect(short.map((x) => [x.price, x.label?.text[0], x.label?.placement])).toEqual([[106, 'HIGH OF DAY', 'above']]);
    // Its low on the entry's candle (nothing between): no line.
    expect(vwapSegments({ signals: [sig({ extremeBar: 1 })], forming: null }, P(only), 4, 2)).toEqual([]);
    expect(vwapSegments({ signals: [sig({})], forming: null }, P({ showLines: false, showLabels: false }), 4, 2)).toEqual([]);
  });

  it('FD-VWAPCARD: no TP/SL table; a setting saved with one is read without it', () => {
    expect('vwapTable' in draw).toBe(false);
    expect('showTable' in DEFAULT_VWAP_IND_PARAMS).toBe(false);
    expect('showTable' in vwapIndParamsSchema.parse({ showTable: true })).toBe(false);
  });

  it('FD-VWAPEMA: each signal’s reward and risk zones, to its end or (FIX-VWAPZONE) to the last candle, with their texts (FD-VWAP235: off by default)', () => {
    const r = { signals: [sig({ outcome: 'tp', closedBar: 2 }), sig({ side: 'short', bar: 3, entry: 100, sl: 102, tp: 94, extreme: 106 })], forming: null };
    const z = vwapZones(r, P({ levelExtend: 5, showZoneText: true }), 6, 2);
    expect(z.map((x) => [x.fromBar, x.toBar, x.top, x.bottom, x.fill])).toEqual([
      [1, 2, 106, 100, '#08998133'],
      [1, 2, 100, 98, '#F2364533'],
      [3, 5, 100, 94, '#08998133'],
      [3, 5, 102, 100, '#F2364533'],
    ]);
    // FIX-VWAPZONE: a candle more, the open signal's zones one longer; the ended one's stay; the TP / SL lines keep „Levels Right Extension”.
    expect(vwapZones(r, P({ levelExtend: 5 }), 7, 2).map((x) => x.toBar)).toEqual([2, 2, 6, 6]);
    expect(vwapZones(r, P({ levelExtend: 0 }), 7, 2).map((x) => x.toBar)).toEqual([2, 2, 6, 6]);
    expect(vwapSegments(r, P({ levelExtend: 5, showLabels: false, showMove: false }), 7, 2).map((x) => x.toBar)).toEqual([11, 11]);
    // A signal forming on the last candle: its zones on that candle.
    const f = { signals: [], forming: sig({ bar: 6, provisional: true }) };
    expect(vwapZones(f, P({ levelExtend: 5 }), 7, 2).map((x) => [x.fromBar, x.toBar])).toEqual([[6, 6], [6, 6]]);
    expect(z.map((x) => x.texts.map((t) => [t.text, t.edge, t.color]))).toEqual([
      [
        ['Target 106.00 (6.00%)', 'top', '#089981'],
        ['R:R 1:3', 'bottom', '#089981'],
      ],
      [['Stop 98.00 (2.00%)', 'bottom', '#F23645']],
      [
        ['Target 94.00 (6.00%)', 'bottom', '#089981'],
        ['R:R 1:3', 'top', '#089981'],
      ],
      [['Stop 102.00 (2.00%)', 'top', '#F23645']],
    ]);
    // The video's zones (the user's screenshot): no text, by default.
    expect(vwapZones(r, P(), 4, 2).every((x) => x.texts.length === 0)).toBe(true);
    expect(vwapZones(r, P({ showZones: false }), 4, 2)).toEqual([]);
    // A signal forming has its zones too.
    expect(vwapZones({ signals: [], forming: sig({ provisional: true }) }, P(), 4, 2)).toHaveLength(2);
    expect(rrRatio(100, 98, 106)).toBe('1:3');
    expect(rrRatio(100, 97, 104)).toBe('1:1.33');
  });
});
