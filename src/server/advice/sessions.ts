// FD-AIADVICE §3 (25 nov., the user: „uitându-se la ultimele două-trei zile și evoluția de astăzi”, „în calcul vreau
// să țină cont și de indicatorul vwap”; „prețul … constant deasupra liniei superioare a indicatorului … e un semnal de
// long”): the symbol's recent sessions and today's, candle by candle, with the chart's VWAP anchored on the session
// and its ±1σ bands; the weekly and the monthly VWAP. Facts only: the AI weighs them.
import type { Candle } from '../../shared/indicator/slingshot.ts';
import { minuteOf, vwapBands, type VwapAnchor, type VwapZone } from '../../shared/indicator/vwap.ts';

/** Where a closed candle closed against the session VWAP's ±1σ bands (null: no VWAP, e.g. no volume). */
export type BandPos = 'above' | 'inside' | 'below' | null;

export interface SessionRow {
  t: number;
  c: number;
  v: number;
  vwap: number | null;
  upper: number | null;
  lower: number | null;
  pos: BandPos;
  /** Still forming (its close is the price now). */
  forming: boolean;
  /** In the regular session (a share's 09:30–16:00; a coin's whole day); else its pre-market or after-hours. */
  regular: boolean;
  /** Outside the regular session: before it (a share's pre-market) or after it (after-hours). */
  outside: 'pre' | 'after' | null;
}

export interface SessionSummary {
  /** The time of its first candle. */
  from: number;
  /** Of its regular session (a share's 09:30–16:00; CNBC's after-hours carry the day's volume in their 16:00 candle). */
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  /** Every candle, the pre-market and after-hours ones too. */
  rows: SessionRow[];
  /** The regular session's closed candles, and how many closed over the upper band / under the lower band. */
  closed: number;
  above: number;
  below: number;
}

const finite = (v: number) => (Number.isFinite(v) ? v : null);

/** The session periods of the candles (the chart's Session VWAP), the last ones first-to-last; `tfMs` says which are closed. */
export function sessionsOf(candles: readonly Candle[], zone: VwapZone, tfMs: number, now: number): SessionSummary[] {
  if (!candles.length) return [];
  const s = vwapBands(candles, 'Session', zone);
  const out: SessionSummary[] = [];
  let cur: SessionSummary | null = null;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i]!;
    if (s.periodStart[i] || !cur) {
      cur = { from: c.t, open: Number.NaN, high: Number.NaN, low: Number.NaN, close: Number.NaN, volume: 0, rows: [], closed: 0, above: 0, below: 0 };
      out.push(cur);
    }
    const min = minuteOf(c.t, zone.timezone);
    const regular = min >= zone.sessionStartMin && min < zone.sessionEndMin;
    const vwap = finite(s.vwap[i]!);
    const upper = finite(s.upper[i]!);
    const lower = finite(s.lower[i]!);
    const pos: BandPos = vwap === null || upper === null || lower === null ? null : c.c > upper ? 'above' : c.c < lower ? 'below' : 'inside';
    const forming = c.t + tfMs > now;
    cur.rows.push({ t: c.t, c: c.c, v: c.v, vwap, upper, lower, pos, forming, regular, outside: regular ? null : min < zone.sessionStartMin ? 'pre' : 'after' });
    if (!regular) continue;
    if (Number.isNaN(cur.open)) {
      cur.open = c.o;
      cur.high = c.h;
      cur.low = c.l;
    }
    cur.high = Math.max(cur.high, c.h);
    cur.low = Math.min(cur.low, c.l);
    cur.close = c.c;
    cur.volume += Number.isFinite(c.v) ? c.v : 0;
    if (!forming) {
      cur.closed++;
      if (pos === 'above') cur.above++;
      else if (pos === 'below') cur.below++;
    }
  }
  return out;
}

/** The regular session's closed candles at its end on one side of the bands in a row, and the first one's time. */
export function streakOf(rows: readonly SessionRow[]): { side: 'above' | 'below'; count: number; since: number } | null {
  const closed = rows.filter((r) => !r.forming && r.regular);
  const last = closed.at(-1);
  if (!last || (last.pos !== 'above' && last.pos !== 'below')) return null;
  let i = closed.length - 1;
  while (i > 0 && closed[i - 1]!.pos === last.pos) i--;
  return { side: last.pos, count: closed.length - i, since: closed[i]!.t };
}

/** The anchor's VWAP and bands at the last candle, when the candles hold its whole current period (else null). */
export function anchoredNow(candles: readonly Candle[], anchor: VwapAnchor, zone: VwapZone): { vwap: number; upper: number; lower: number; from: number } | null {
  if (candles.length < 2) return null;
  const s = vwapBands(candles, anchor, zone);
  let start = -1;
  for (let i = candles.length - 1; i >= 0; i--) {
    if (s.periodStart[i]) {
      start = i;
      break;
    }
  }
  // The period's first candle must be a real start, not the first candle read (its beginning may be cut off).
  if (start <= 0) return null;
  const vwap = finite(s.vwap.at(-1)!);
  const upper = finite(s.upper.at(-1)!);
  const lower = finite(s.lower.at(-1)!);
  return vwap === null || upper === null || lower === null ? null : { vwap, upper, lower, from: candles[start]!.t };
}

// ---------------- the lines for the AI ----------------

const num = (v: number): string => String(Number(Math.abs(v) >= 1000 ? v.toFixed(2) : Math.abs(v) >= 1 ? v.toFixed(4) : v.toPrecision(5)));
const vol = (v: number): string => (v >= 1e9 ? `${(v / 1e9).toFixed(2)} mld.` : v >= 1e6 ? `${(v / 1e6).toFixed(2)} mil.` : v >= 1e4 ? `${(v / 1e3).toFixed(1)} mii` : String(Math.round(v)));
/** „+1.25%”, „-0.40%”, „0.00%” (a rounded zero has no sign). */
export function signedPct(v: number): string {
  const r = Number(v.toFixed(2));
  return `${r > 0 ? '+' : ''}${(r === 0 ? 0 : r).toFixed(2)}%`;
}
const POS_RO: Record<'above' | 'inside' | 'below', string> = { above: 'peste banda de sus', inside: 'între benzi', below: 'sub banda de jos' };
const MARK: Record<'above' | 'inside' | 'below', string> = { above: '↑', inside: '·', below: '↓' };

export interface VwapLinesInput {
  /** The intraday candles (several sessions) and their timeframe. */
  candles: readonly Candle[];
  tfLabel: string;
  tfMs: number;
  zone: VwapZone;
  /** „ora New York-ului” / „ora UTC”. */
  zoneRo: string;
  /** The weekly and the monthly VWAP (from their own candles), when known. */
  week: { vwap: number; upper: number; lower: number; from: number } | null;
  month: { vwap: number; upper: number; lower: number; from: number } | null;
  price: number;
  now: number;
  /** How many sessions before the current one are summed up. */
  previous?: number;
}

/** The sessions (the last `previous` ones summed up, the current one candle by candle) and the VWAP levels. */
export function vwapLines(x: VwapLinesInput): string[] {
  const time = new Intl.DateTimeFormat('ro-RO', { timeZone: x.zone.timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const day = new Intl.DateTimeFormat('ro-RO', { timeZone: x.zone.timezone, weekday: 'short', day: 'numeric', month: 'short' });
  const sessions = sessionsOf(x.candles, x.zone, x.tfMs, x.now);
  const noVolume = x.candles.length > 0 && x.candles.every((c) => !(c.v > 0));
  const out: string[] = [];
  out.push(`VWAP-ul graficului (ancorat pe sesiune, sursa hlc3, benzi la ±1 abatere standard), pe lumânări de ${x.tfLabel}; orele sunt ${x.zoneRo}.`);
  if (noVolume) out.push('- Simbolul nu are volum la sursa datelor, deci VWAP-ul nu se poate calcula; mai jos doar prețul.');
  const band = (r: { vwap: number | null; upper: number | null; lower: number | null }) =>
    r.vwap === null ? '' : `VWAP ${num(r.vwap)}, banda de sus ${num(r.upper!)}, banda de jos ${num(r.lower!)}`;
  const share = x.zone.sessionEndMin < 24 * 60;
  // A session's regular part (a share's 09:30–16:00): its figures and counts; the pre-market and after-hours are only
  // listed (CNBC's after-hours carry the whole day's volume in their 16:00 candle).
  const prev = sessions.slice(Math.max(0, sessions.length - 1 - (x.previous ?? 3)), -1).filter((s) => !Number.isNaN(s.open));
  if (prev.length) {
    out.push(share ? 'Sesiunile dinainte (bursa, 09:30–16:00):' : 'Sesiunile dinainte (zilele UTC):');
    for (const s of prev) {
      const last = s.rows.filter((r) => r.regular).at(-1)!;
      out.push(
        `- ${day.format(s.from)}: deschidere ${num(s.open)}, maxim ${num(s.high)}, minim ${num(s.low)}, închidere ${num(s.close)} (${signedPct((s.close / s.open - 1) * 100)}), volum ${vol(s.volume)}` +
          (last.vwap !== null ? `; la închidere ${band(last)}, închiderea ${POS_RO[last.pos!]}; din ${s.closed} lumânări, ${s.above} au închis peste banda de sus și ${s.below} sub banda de jos.` : '.'),
      );
    }
  }
  const cur = sessions.at(-1);
  if (cur) {
    out.push(`Sesiunea curentă, de la ${day.format(cur.from)} ${time.format(cur.from)}, lumânare cu lumânare (ora, închiderea, volumul, poziția: ↑ peste banda de sus, · între benzi, ↓ sub banda de jos; VWAP și benzile la acea lumânare):`);
    for (const r of cur.rows) {
      out.push(`${time.format(r.t)}${r.outside === 'pre' ? ' pre-market' : r.outside === 'after' ? ' after-hours' : ''} C ${num(r.c)} V ${vol(r.v)}${r.pos ? ` ${MARK[r.pos]} (${band(r)})` : ''}${r.forming ? ' — în formare' : ''}`);
    }
    const last = cur.rows.at(-1)!;
    const streak = streakOf(cur.rows);
    if (last.vwap !== null) {
      out.push(
        `Acum: prețul ${num(x.price)}, ${band(last)}; prețul e la ${signedPct(((x.price - last.vwap) / last.vwap) * 100)} față de VWAP. ${share ? 'În sesiunea bursei (09:30–16:00)' : 'În sesiunea curentă'}: din ${cur.closed} lumânări închise, ${cur.above} peste banda de sus, ${cur.below} sub banda de jos` +
          (cur.closed === 0 ? '.' : streak ? `; ultimele ${streak.count} la rând ${POS_RO[streak.side]}, de la ${time.format(streak.since)}.` : '; ultima închisă nu e în afara benzilor.'),
      );
    }
  }
  const level = (name: string, l: VwapLinesInput['week']) =>
    l
      ? `${name}: ${num(l.vwap)} (de la ${day.format(l.from)}), benzile ±1σ ${num(l.lower)} – ${num(l.upper)}; prețul ${x.price > l.upper ? 'peste banda de sus' : x.price < l.lower ? 'sub banda de jos' : x.price >= l.vwap ? 'peste VWAP, sub banda de sus' : 'sub VWAP, peste banda de jos'} (${signedPct(((x.price - l.vwap) / l.vwap) * 100)} față de VWAP).`
      : `${name}: n/a.`;
  if (!noVolume) out.push(level('VWAP-ul săptămânii', x.week), level('VWAP-ul lunii', x.month));
  return out;
}
