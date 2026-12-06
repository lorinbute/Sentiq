// FD-VWAPIND: what "[DE] VWAP" draws over the candles, as Slingshot's (slingshot-draw.ts): the LONG / SHORT triangles and
// their TAKE PROFIT / STOP LOSS / EXIT labels, the levels of each side's latest signal with their labels. FD-VWAPEMA: each
// signal's risk / reward zones and the measured move from the local low (FD-LOCALLOW). FD-VWAPCARD: no TP/SL table (the user: „scoate
// tabelul complet”). FIX-VWAPZONE: an open signal's zones end at the last candle and grow with each new one. Pure, shared
// by the chart page and the iOS app's chart engine.
import type { Candle } from '../../shared/indicator/slingshot.ts';
import type { SignalSizeName } from '../../shared/indicator/params.ts';
import type { VwapIndParams } from '../../shared/indicator/vwap-params.ts';
import { latestBySide, type VwapIndMarker, type VwapIndResult, type VwapIndSignal } from '../../shared/indicator/vwap-indicator.ts';
import type { Segment, ShapeLabel, Zone } from './primitives.ts';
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
    // FD-VWAPEMA: the measured move: FD-LOCALLOW the local low (a SHORT: high) the unit counts from, from its candle to the entry.
    if (p.showMove && s.extremeBar < s.bar) {
      out.push({
        fromBar: s.extremeBar,
        toBar: s.bar,
        price: s.extreme,
        color: p.moveColor,
        width: p.moveWidth,
        style: styleOf(p.moveStyle),
        label: { text: [short ? 'HIGH OF DAY' : 'LOW OF DAY'], bar: s.extremeBar, placement: short ? 'above' : 'below', size: textPx(p.zoneTextSize) },
      });
    }
  }
  return out;
}

/** A colour without its opacity (#RRGGBBAA → #RRGGBB): a zone's text over its fill. */
const opaque = (c: string): string => (/^#[0-9a-fA-F]{8}$/.test(c) ? c.slice(0, 7) : c);
/** A ratio risk first (the user's way, „1:3”), its reward to two decimals. */
export const rrRatio = (entry: number, sl: number, tp: number): string => {
  const risk = Math.abs(entry - sl);
  return risk > 0 ? `1:${Math.round((Math.abs(tp - entry) / risk) * 100) / 100}` : '—';
};

/**
 * FD-VWAPEMA: each signal's zones, as TradingView's position tools: the reward's from the entry to the take profit, the
 * risk's from the entry to the stop loss, from its candle to its end, each with its text by its outer edge (the target's,
 * the stop's, their distance in percent) and the ratio by the entry. FIX-VWAPZONE (the user: „să se mărească live cu
 * fiecare adăugare de lumânare, cât timp trade-ul mai este valid”): an open (or forming) signal's end at the last candle,
 * growing with each new one; „Levels Right Extension” is the TP / SL lines' only.
 */
export function vwapZones(r: Pick<VwapIndResult, 'signals' | 'forming'>, p: VwapIndParams, candleCount: number, precision: number): Zone[] {
  if (!p.showZones) return [];
  const out: Zone[] = [];
  const size = textPx(p.zoneTextSize);
  const fmt = (v: number) => v.toFixed(precision);
  for (const s of r.forming ? [...r.signals, r.forming] : r.signals) {
    const long = s.side === 'long';
    const toBar = s.closedBar ?? candleCount - 1;
    const pct = (v: number) => `${((Math.abs(v - s.entry) / Math.abs(s.entry)) * 100).toFixed(2)}%`;
    const reward = opaque(p.rewardColor);
    const risk = opaque(p.riskColor);
    const say = p.showZoneText;
    out.push({
      fromBar: s.bar,
      toBar,
      top: long ? s.tp : s.entry,
      bottom: long ? s.entry : s.tp,
      fill: p.rewardColor,
      texts: say
        ? [
            { text: `Target ${fmt(s.tp)} (${pct(s.tp)})`, color: reward, size, edge: long ? 'top' : 'bottom' },
            { text: `R:R ${rrRatio(s.entry, s.sl, s.tp)}`, color: reward, size, edge: long ? 'bottom' : 'top' },
          ]
        : [],
    });
    out.push({
      fromBar: s.bar,
      toBar,
      top: long ? s.entry : s.sl,
      bottom: long ? s.sl : s.entry,
      fill: p.riskColor,
      texts: say ? [{ text: `Stop ${fmt(s.sl)} (${pct(s.sl)})`, color: risk, size, edge: long ? 'bottom' : 'top' }] : [],
    });
  }
  return out;
}

