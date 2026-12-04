// FD-TVLAYOUT §3: the drawings' geometry. A point is a moment (UTC ms) and a price; on screen its moment is a place on
// the time scale (the library's logical index: candle i at i, between two candles in proportion, after the last one a
// candle length each), so a drawing stays put on every timeframe and may reach into the future.
import type { Drawing, DrawingPoint } from '../../shared/drawings.ts';
import { fmtPct, fmtPrice } from '../format.ts';

/** The index of the last candle whose time is ≤ t (−1 before the first). */
function floorIndex(times: readonly number[], t: number): number {
  let lo = 0;
  let hi = times.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((times[mid] as number) <= t) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

/** A moment → its place on the time scale (fractional). Before the first candle and after the last: `tfMs` per place. */
export function timeToLogical(t: number, times: readonly number[], tfMs: number): number {
  const n = times.length;
  if (n === 0) return 0;
  const step = tfMs > 0 ? tfMs : 60_000;
  const first = times[0] as number;
  const last = times[n - 1] as number;
  if (t <= first) return (t - first) / step;
  if (t >= last) return n - 1 + (t - last) / step;
  const i = floorIndex(times, t);
  const a = times[i] as number;
  const b = times[i + 1] as number;
  return b > a ? i + (t - a) / (b - a) : i;
}

/** A place on the time scale → its moment (the inverse of `timeToLogical`). */
export function logicalToTime(l: number, times: readonly number[], tfMs: number): number {
  const n = times.length;
  if (n === 0) return 0;
  const step = tfMs > 0 ? tfMs : 60_000;
  const first = times[0] as number;
  const last = times[n - 1] as number;
  if (l <= 0) return first + l * step;
  if (l >= n - 1) return last + (l - (n - 1)) * step;
  const i = Math.floor(l);
  const a = times[i] as number;
  const b = times[i + 1] as number;
  return a + (l - i) * (b - a);
}

export interface XY {
  x: number;
  y: number;
}

/** The distance from p to the segment ab. */
export function distToSegment(p: XY, a: XY, b: XY): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const k = len2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
  return Math.hypot(p.x - (a.x + k * dx), p.y - (a.y + k * dy));
}

/** How near a pointer reaches a drawing, px (a finger: more). */
export const DRAW_CATCH_PX = 6;
export const DRAW_TOUCH_CATCH_PX = 14;
/** A handle's radius, px. */
export const HANDLE_R = 5;

/** A drawing on screen: its points in px, and a text's box. */
export interface ScreenDrawing {
  d: Drawing;
  pts: (XY | null)[];
  /** A text's box (its top-left corner and size). */
  box?: { x: number; y: number; w: number; h: number };
}

export type DrawingHit = { id: string; part: 'body' } | { id: string; part: 'point'; index: number };

/** Which part of a drawing is at p: one of its handles (only the selected one's), else its body; null: none. */
export function hitDrawing(s: ScreenDrawing, p: XY, tol: number, selected: boolean): DrawingHit | null {
  const d = s.d;
  const pts = s.pts;
  if (selected && (d.kind === 'trend' || d.kind === 'ellipse')) {
    for (let i = 0; i < pts.length; i++) {
      const q = pts[i];
      if (q && Math.hypot(q.x - p.x, q.y - p.y) <= HANDLE_R + tol / 2) return { id: d.id, part: 'point', index: i };
    }
  }
  if (d.kind === 'text') {
    const b = s.box;
    return b && p.x >= b.x - tol / 2 && p.x <= b.x + b.w + tol / 2 && p.y >= b.y - tol / 2 && p.y <= b.y + b.h + tol / 2 ? { id: d.id, part: 'body' } : null;
  }
  if (d.kind === 'ellipse') {
    const [a, b] = pts;
    if (!a || !b) return null;
    const cx = (a.x + b.x) / 2;
    const cy = (a.y + b.y) / 2;
    const rx = Math.max(Math.abs(b.x - a.x) / 2, 1);
    const ry = Math.max(Math.abs(b.y - a.y) / 2, 1);
    // Inside (it is filled) or near its outline.
    const r = Math.hypot((p.x - cx) / rx, (p.y - cy) / ry);
    const near = Math.abs(r - 1) * Math.min(rx, ry) <= tol;
    return r <= 1 || near ? { id: d.id, part: 'body' } : null;
  }
  // A line or a stroke: near one of its segments (a stroke's half width counts).
  const reach = tol + (d.kind === 'highlight' || d.kind === 'brush' ? d.width / 2 : 0);
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    if (a && b && distToSegment(p, a, b) <= reach) return { id: d.id, part: 'body' };
  }
  return null;
}

/** The topmost drawing at p (the last drawn), the selected one first. */
export function hitDrawings(list: readonly ScreenDrawing[], p: XY, tol: number, selected: string | null): DrawingHit | null {
  const sel = selected ? list.find((s) => s.d.id === selected) : undefined;
  const own = sel ? hitDrawing(sel, p, tol, true) : null;
  if (own) return own;
  for (let i = list.length - 1; i >= 0; i--) {
    const s = list[i] as ScreenDrawing;
    if (s.d.id === selected) continue;
    const h = hitDrawing(s, p, tol, false);
    if (h) return h;
  }
  return null;
}

/** A drawing moved by (dt ms, dp price): all of it, or one of its points. */
export function moveDrawing(d: Drawing, dt: number, dp: number, point: number | null): Drawing {
  const pts = d.points.map((q, i) => (point === null || i === point ? { t: Math.round(q.t + dt), p: q.p + dp } : q));
  return { ...d, points: pts } as Drawing;
}

/** FD-TVLAYOUT §3: the measure's box text: the price difference, the percent, the bars and the time between. */
export function measureLines(a: DrawingPoint, b: DrawingPoint, bars: number, precision: number): [string, string] {
  const diff = b.p - a.p;
  const pct = a.p !== 0 ? (diff / Math.abs(a.p)) * 100 : 0;
  const sign = diff > 0 ? '+' : diff < 0 ? '−' : '';
  // The site's number style for both (FD-TVLAYOUT §3): „+10,00 (+10,00%)”.
  const price = `${sign}${fmtPrice(Math.abs(diff), precision)} (${sign}${fmtPct(Math.abs(pct), 2, false)})`;
  const n = Math.round(Math.abs(bars));
  return [price, `${n} ${n === 1 ? 'bară' : 'bare'}, ${spanText(Math.abs(b.t - a.t))}`];
}

/** A span as TradingView writes it: „3d 4h”, „45m”, „0m”. */
export function spanText(ms: number): string {
  const min = Math.round(ms / 60_000);
  const d = Math.floor(min / 1440);
  const h = Math.floor((min % 1440) / 60);
  const m = min % 60;
  const parts = [d ? `${d}d` : '', h ? `${h}h` : '', m && d === 0 ? `${m}m` : ''].filter(Boolean);
  return parts.length ? parts.join(' ') : '0m';
}

/** A drawing's id: 12 lowercase letters and digits. */
export function newDrawingId(): string {
  const a = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  for (let i = 0; i < 12; i++) s += a[Math.floor(Math.random() * a.length)];
  return s;
}

/** A price kept with 10 significant digits (a drawing needs no more; the JSON stays short). */
export const roundPrice = (p: number): number => Number(p.toPrecision(10));
