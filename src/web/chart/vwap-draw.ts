// FD-VWAPIND: what "[DE] VWAP" draws over the candles, as Slingshot's (slingshot-draw.ts): the LONG / SHORT triangles and
// their TAKE PROFIT / STOP LOSS / EXIT labels, the levels of each side's latest signal with their labels, the TP/SL table.
// Pure, shared by the chart page and the iOS app's chart engine.
import type { Candle } from '../../shared/indicator/slingshot.ts';
import type { SignalSizeName } from '../../shared/indicator/params.ts';
import type { VwapIndParams } from '../../shared/indicator/vwap-params.ts';
import { latestBySide, type VwapIndMarker, type VwapIndResult, type VwapIndSignal } from '../../shared/indicator/vwap-indicator.ts';
import type { Segment, ShapeLabel } from './primitives.ts';
import { SIGNAL_SIZES, styleOf, textPx } from './slingshot-draw.ts';

const TEXT: Record<VwapIndMarker['kind'], string> = { signal: '', tp: 'TAKE PROFIT', sl: 'STOP LOSS', exit: 'EXIT' };

/** A marker's colour and size: its side's, for its state. */
export function vwapMarkerLook(m: Pick<VwapIndMarker, 'side' | 'state'>, p: VwapIndParams): { color: string; size: SignalSizeName } {
  const params = p as unknown as Record<string, string>;
  return { color: params[`${m.side}${m.state}Color`] as string, size: params[`${m.side}${m.state}Size`] as SignalSizeName };
}

/**
 * Where a label sits: a LONG under its candle, its TAKE PROFIT above, its STOP LOSS and EXIT under it (the side it left
 * by); a SHORT the other way round. Labels on the same side of one candle stack outwards, in order. „Show TP / SL / Exit
 * Labels” off: only the LONG / SHORT labels (the user, 2 Dec 2026: „Am lăsat doar semnalele de long și short și nu
 * dispar”).
 */
export function vwapShapes(markers: readonly VwapIndMarker[], candles: readonly Candle[], p: VwapIndParams): ShapeLabel[] {
  const taken = new Map<string, number>();
  const out: ShapeLabel[] = [];
  for (const m of markers) {
    const c = candles[m.bar];
    if (!c || (m.kind !== 'signal' && !p.showLabels)) continue;
    const long = m.side === 'long';
    const above = m.kind === 'tp' ? long : !long;
    const key = `${m.bar}|${above ? 'a' : 'b'}`;
    const stack = taken.get(key) ?? 0;
    taken.set(key, stack + 1);
    const look = vwapMarkerLook(m, p);
    out.push({
      bar: m.bar,
      price: above ? c.h : c.l,
      position: above ? 'above' : 'below',
      color: look.color,
      text: m.kind === 'signal' ? (long ? 'LONG' : 'SHORT') : TEXT[m.kind],
      shape: 'triangle',
      size: SIGNAL_SIZES[look.size] ?? SIGNAL_SIZES.Small,
      ...(stack > 0 ? { stack } : {}),
    });
  }
  return out;
}

/** The signals whose levels are shown: each side's latest, unless it ended and „Hide Levels After Exit” is on. */
export function shownLevels(r: Pick<VwapIndResult, 'signals' | 'forming'>, p: Pick<VwapIndParams, 'hideOnExit'>): VwapIndSignal[] {
  return latestBySide(r).filter((s) => s.outcome === 'active' || !p.hideOnExit);
}

/** Each shown signal's stop loss and take profit: from its candle to its end, or past the last candle while active. */
export function vwapSegments(r: Pick<VwapIndResult, 'signals' | 'forming'>, p: VwapIndParams, candleCount: number, precision: number): Segment[] {
  const out: Segment[] = [];
  const fmt = (v: number) => v.toFixed(precision);
  for (const s of shownLevels(r, p)) {
    const short = s.side === 'short';
    const toBar = s.closedBar ?? candleCount - 1 + p.levelExtend;
    const labelBar = toBar;
    const look = (level: 'Tp' | 'Sl') => {
      const k = `${s.side}${level}`;
      const q = p as unknown as Record<string, string | number>;
      return { color: q[`${k}LineColor`] as string, width: q[`${k}LineWidth`] as number, style: styleOf(q[`${k}LineStyle`] as 'Solid'), size: textPx(q[`${k}LabelSize`] as SignalSizeName) };
    };
    const levels: Array<{ level: 'Tp' | 'Sl'; price: number | null; text: string; placement: 'above' | 'below' }> = [
      { level: 'Tp', price: s.tp, text: 'TAKE PROFIT', placement: short ? 'below' : 'above' },
      { level: 'Sl', price: s.sl, text: 'STOP LOSS', placement: short ? 'above' : 'below' },
    ];
    for (const l of levels) {
      if (l.price === null || !Number.isFinite(l.price)) continue;
      const lk = look(l.level);
      if (p.showLines) out.push({ fromBar: s.bar, toBar, price: l.price, color: lk.color, width: lk.width, style: lk.style });
      if (p.showLabels) out.push({ fromBar: labelBar, toBar: labelBar, price: l.price, color: lk.color, width: 0, style: 'solid', label: { text: [l.text, fmt(l.price)], bar: labelBar, placement: l.placement, size: lk.size } });
    }
  }
  return out;
}

/** The TP/SL table's rows: each shown signal's levels (a take profit after the band: none, said in words). */
export interface VwapTableRow {
  side: 'long' | 'short';
  tp: number | null;
  sl: number;
  tpColor: string;
  slColor: string;
  /** The signal is still forming (its candle not closed). */
  forming: boolean;
}

export function vwapTable(r: Pick<VwapIndResult, 'signals' | 'forming'>, p: VwapIndParams): VwapTableRow[] {
  if (!p.showTable) return [];
  return shownLevels(r, p).map((s) => ({ side: s.side, tp: s.tp, sl: s.sl, tpColor: s.side === 'short' ? p.shortTpLineColor : p.longTpLineColor, slColor: s.side === 'short' ? p.shortSlLineColor : p.longSlLineColor, forming: s.provisional }));
}
