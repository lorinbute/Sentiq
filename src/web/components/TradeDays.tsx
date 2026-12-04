// FD-TRADEDAYS: the history by day. „Câștig zilnic” over the history: the winning and losing days, the period's
// total, the trend (the P&L summed since the period's start) over the bars of each day's P&L, a day's values under
// the pointer or the finger (and the arrow keys). Each day's heading: its trades, the sum used, won, lost, the total.
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { clsx } from 'clsx';
import { ChartColumn } from 'lucide-react';
import type { DaySums, TradeDay } from '../../shared/api-types.ts';
import { amountIn, fmtDate, fmtNum, fmtTime, fmtWeekday } from '../format.ts';
import { chartScales, dayChart, dayNoon, dayWord, type DayChart, type DayPoint } from '../trade-days.ts';
import { tradesRo } from './account-text.ts';
import { Panel } from './ui.tsx';

/** A result with its sign („+55,20”, „−31,20”, „0,00”), two decimals as the rows' PnL. */
export const signedMoney = (v: number): string => `${v > 0 ? '+' : v < 0 ? '−' : ''}${fmtNum(Math.abs(v), 2, 2)}`;
const toneOf = (v: number) => (v > 0 ? 'text-bull' : v < 0 ? 'text-bear' : 'text-muted');

/** „Miercuri, 2 decembrie” (a day key, whatever the zone). */
const dateText = (day: string): string => {
  const s = fmtWeekday(dayNoon(day), 'UTC');
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/** A day's name: „Azi” / „Ieri” with the date after it, else the date. */
export function dayName(day: string, tz: string): { title: string; date: string | null } {
  const word = dayWord(day, tz);
  return word ? { title: word, date: fmtWeekday(dayNoon(day), 'UTC') } : { title: dateText(day), date: null };
}

/** What a day's (or the open trades') numbers leave out: the trades without a result, those without a sum. */
function missing(s: DaySums): string[] {
  const out: string[] = [];
  if (s.unknown > 0) out.push(`${s.unknown} fără rezultat`);
  if (s.usedUnknown > 0) out.push(`${s.usedUnknown} fără sumă`);
  return out;
}

const USED_TITLE = 'Sumele luate din buget de tranzacțiile zilei: marja, fără levier; la un broker, suma investită.';

/**
 * FD-TRADEDAYS §2: a group's heading: the day (or „Deschise”) and its trades; used, won, lost and the total (the open
 * ones: used and what is not realized). `compact`: a phone's card list, on two lines.
 */
export function DayHead({ group, sums, currency, tz, compact }: { group: string; sums: DaySums | undefined; currency: string; tz: string; compact?: boolean }) {
  const open = group === 'open';
  const name = open ? { title: 'Deschise', date: null } : dayName(group, tz);
  const left = sums ? missing(sums) : [];
  const count = sums ? tradesRo(sums.trades) : null;
  const total = sums ? (
    <b className={clsx('num text-[14.5px] font-bold whitespace-nowrap', toneOf(sums.net))}>
      {signedMoney(sums.net)} {currency}
    </b>
  ) : null;
  if (compact) {
    return (
      <div className="border-y border-line bg-panel-2 px-5 py-2.5">
        <div className="flex items-baseline justify-between gap-3">
          <h3 className="min-w-0 truncate text-[14px] font-semibold text-text">
            {name.title}
            {name.date && <span className="ml-2 text-[12.5px] font-normal text-muted">{name.date}</span>}
          </h3>
          {total}
        </div>
        {sums && (
          <div className="mt-0.5 flex items-baseline justify-between gap-3 text-[12px] text-muted">
            {/* Only the amount kept whole: on a narrow phone the line breaks before it, never under the sums on the right. */}
            <span className="min-w-0" title={USED_TITLE}>
              {count} · folosit <span className="num">{amountIn(sums.used, currency)}</span>
              {left.length > 0 && <span className="text-faint"> · {left.join(' · ')}</span>}
            </span>
            {open ? (
              <span className="shrink-0">nerealizat</span>
            ) : (
              <span className="num shrink-0">
                <span className={toneOf(sums.won)}>{signedMoney(sums.won)}</span> / <span className={toneOf(sums.lost)}>{signedMoney(sums.lost)}</span>
              </span>
            )}
          </div>
        )}
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
      <h3 className="flex items-baseline gap-2.5 text-[13.5px] font-semibold text-text">
        {name.title}
        {name.date && <span className="text-[12.5px] font-normal text-muted">{name.date}</span>}
        {count && <span className="text-[12.5px] font-normal text-muted">· {count}</span>}
        {left.length > 0 && <span className="text-[12px] font-normal text-faint">· {left.join(' · ')}</span>}
      </h3>
      {sums && (
        <dl className="flex flex-wrap items-baseline gap-x-5 gap-y-1 text-[12.5px] font-normal">
          <div className="flex items-baseline gap-1.5" title={USED_TITLE}>
            <dt className="text-muted">Folosit</dt>
            <dd className="num font-semibold text-text">{amountIn(sums.used, currency)}</dd>
          </div>
          {!open && (
            <>
              <div className="flex items-baseline gap-1.5">
                <dt className="text-muted">Câștigat</dt>
                <dd className={clsx('num font-semibold', toneOf(sums.won))}>{signedMoney(sums.won)}</dd>
              </div>
              <div className="flex items-baseline gap-1.5">
                <dt className="text-muted">Pierdut</dt>
                <dd className={clsx('num font-semibold', toneOf(sums.lost))}>{signedMoney(sums.lost)}</dd>
              </div>
            </>
          )}
          <div className="flex items-baseline gap-1.5">
            <dt className="text-muted">{open ? 'Nerealizat' : 'Total'}</dt>
            <dd>{total}</dd>
          </div>
        </dl>
      )}
    </div>
  );
}

/** The box's size, as it changes (the chart is drawn to it). */
function useSize<T extends HTMLElement>(fallback: number): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const v = Math.round(entry?.contentRect.width ?? 0);
      if (v > 0) setW((was) => (was === v ? was : v));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

/** One stat of the panel's top row: its name above its value. */
function Stat({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col items-end gap-0.5 max-sm:items-start">
      <dt className="text-[11.5px] whitespace-nowrap text-faint">{label}</dt>
      <dd className="num text-[16px] leading-5 font-semibold whitespace-nowrap">{children}</dd>
    </div>
  );
}

/** What VoiceOver / a screen reader says of the chart. */
function summaryOf(c: DayChart, currency: string): string {
  const parts = [`${c.winDays} zile câștigătoare din ${c.tradedDays} cu tranzacții`, `${c.lossDays} pierzătoare`, `total ${signedMoney(c.total)} ${currency}`];
  if (c.best) parts.push(`cea mai bună zi ${dateText(c.best.day)}, ${signedMoney(c.best.net)}`);
  if (c.worst) parts.push(`cea mai slabă ${dateText(c.worst.day)}, ${signedMoney(c.worst.net)}`);
  return `Câștig zilnic: ${parts.join('; ')}.`;
}

/** A day's values as the tooltip shows them, in one sentence (a screen reader's). */
function dayText(p: DayPoint, currency: string, tz: string): string {
  const n = dayName(p.day, tz);
  const name = n.date ? `${n.title}, ${n.date}` : n.title;
  const day = p.trades === 0 ? 'nicio tranzacție închisă' : `ziua ${signedMoney(p.net)} ${currency}, ${tradesRo(p.trades)}, folosit ${amountIn(p.used, currency)}`;
  return `${name}: ${day}; cumulat ${signedMoney(p.cum)}.`;
}

/**
 * FD-TRADEDAYS §4: the panel over the history (`days`: the period's, more than one, with a closed trade among them).
 */
export function DailyPnlPanel({ days, currency, periodLabel, tz }: { days: TradeDay[]; currency: string; periodLabel: string; tz: string }) {
  const c = dayChart(days);
  const pct = c.tradedDays ? Math.round((c.winDays / c.tradedDays) * 100) : null;
  const stats = (
    <dl className="flex gap-7 max-sm:grid max-sm:w-full max-sm:grid-cols-3 max-sm:gap-3">
      <Stat label="Zile câștigătoare">
        <span className="text-bull">{c.winDays}</span>
        <span className="text-[12px] font-medium text-muted">
          {' '}
          din {c.tradedDays}
          {pct !== null && <span className="max-sm:hidden"> · {pct}%</span>}
        </span>
      </Stat>
      <Stat label="Zile pierzătoare">
        <span className={c.lossDays ? 'text-bear' : 'text-muted'}>{c.lossDays}</span>
      </Stat>
      <Stat label={`Total ${periodLabel}`}>
        <span className={toneOf(c.total)}>{signedMoney(c.total)}</span>
        <span className="text-[12px] font-medium text-muted"> {currency}</span>
      </Stat>
    </dl>
  );
  return (
    <Panel title="Câștig zilnic" icon={ChartColumn} actions={stats}>
      <DayChartView c={c} currency={currency} tz={tz} />
    </Panel>
  );
}

/** A stat's value not read yet: a bar in its line (with the value's small text: one line height, the value's). */
const Pending = ({ w }: { w: string }) => (
  <>
    <span className={clsx('inline-block h-3.5 rounded bg-line align-middle', w)} />
    <span className="text-[12px] font-medium">{'\u200b'}</span>
  </>
);

/**
 * FD-TRADEDAYS §4: the panel's place while the history loads, its height the chart's: the history under it does not
 * move down when the chart comes (a period without a closed trade then takes it away).
 */
export function DailyPnlPlaceholder({ periodLabel }: { periodLabel: string }) {
  const [box, W] = useSize<HTMLDivElement>(640);
  const narrow = W < 560;
  const H = (narrow ? 120 : 160) + 30 + (narrow ? 92 : 120);
  const stats = (
    <dl className="flex gap-7 max-sm:grid max-sm:w-full max-sm:grid-cols-3 max-sm:gap-3" aria-hidden>
      <Stat label="Zile câștigătoare">
        <Pending w="w-16" />
      </Stat>
      <Stat label="Zile pierzătoare">
        <Pending w="w-6" />
      </Stat>
      <Stat label={`Total ${periodLabel}`}>
        <Pending w="w-24" />
      </Stat>
    </dl>
  );
  return (
    <Panel title="Câștig zilnic" icon={ChartColumn} actions={stats}>
      <div className="flex flex-col gap-1" role="status" aria-label="Se citește câștigul zilnic…">
        <div ref={box} className="rounded-md bg-panel-2" style={{ height: H + 16 }} />
        {/* The days' line under the chart: its height. */}
        <div className="text-[11px]" aria-hidden>
          &nbsp;
        </div>
      </div>
    </Panel>
  );
}

/** The trend over the bars: one axis of days, a day picked by the pointer, a tap or the arrow keys. */
function DayChartView({ c, currency, tz }: { c: DayChart; currency: string; tz: string }) {
  const [box, W] = useSize<HTMLDivElement>(640);
  const [hover, setHover] = useState<number | null>(null);
  // A day chosen with the keys is said by a screen reader; one under the mouse is not (it would speak at every move).
  const [keyed, setKeyed] = useState(false);
  const tip = useRef<HTMLDivElement>(null);
  const [tipW, setTipW] = useState(0);
  const gradient = useId();
  const n = c.points.length;
  const narrow = W < 560;
  // A gutter on the right for the scales' labels; the trend over the bars, a gap for the bars' caption.
  const GUTTER = narrow ? 44 : 56;
  const TREND = narrow ? 120 : 160;
  const GAP = 30;
  const BARS = narrow ? 92 : 120;
  const H = TREND + GAP + BARS;
  const PW = Math.max(1, W - GUTTER);
  const slot = PW / n;
  const x = (i: number) => (i + 0.5) * slot;
  const { lo, hi, bar } = chartScales(c.points);
  const ty = (v: number) => 6 + (1 - (v - lo) / (hi - lo)) * (TREND - 12);
  const by = (v: number) => TREND + GAP + 6 + (1 - (v + bar) / (2 * bar)) * (BARS - 12);
  const bw = Math.max(2, Math.min(16, slot * 0.62));
  const line = c.points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${ty(p.cum).toFixed(1)}`).join('');
  const area = `${line}L${x(n - 1).toFixed(1)} ${ty(0).toFixed(1)}L${x(0).toFixed(1)} ${ty(0).toFixed(1)}Z`;
  const last = c.points[n - 1] as DayPoint;
  const pick = (e: PointerEvent<HTMLDivElement>) => {
    setKeyed(false);
    const r = e.currentTarget.getBoundingClientRect();
    setHover(Math.min(n - 1, Math.max(0, Math.floor(((e.clientX - r.left) / Math.max(1, r.width - GUTTER)) * n))));
  };
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home' && e.key !== 'End' && e.key !== 'Escape') return;
    e.preventDefault();
    setKeyed(true);
    if (e.key === 'Escape') return setHover(null);
    if (e.key === 'Home') return setHover(0);
    if (e.key === 'End') return setHover(n - 1);
    setHover((h) => (h === null ? n - 1 : Math.min(n - 1, Math.max(0, h + (e.key === 'ArrowLeft' ? -1 : 1)))));
  };
  const p = hover === null ? null : (c.points[hover] ?? null);
  useLayoutEffect(() => setTipW(tip.current?.offsetWidth ?? 0), [hover, W]);
  // Beside the day's line, on the side with room; never out of the box (a phone has room on neither side).
  const tipLeft =
    hover === null
      ? 0
      : (() => {
          const right = x(hover) + 10;
          const left = x(hover) - 10 - tipW;
          const want = right + tipW <= W - 4 ? right : left >= 4 ? left : W - tipW - 4;
          return Math.max(4, Math.min(want, W - tipW - 4));
        })();
  const label = (v: number) => (v === 0 ? '0' : signedMoney(v).replace(/,00$/, ''));
  const scale = (y: number, v: number, k: string) => (
    <text key={k} x={W - 2} y={y + 3.5} textAnchor="end" fontSize="10.5" fill="var(--color-faint)" fontFamily="var(--font-mono)">
      {label(v)}
    </text>
  );
  const mid = c.points[Math.floor((n - 1) / 2)];
  return (
    <div className="flex flex-col gap-1">
      <div
        ref={box}
        className="relative touch-pan-y rounded-md outline-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent"
        style={{ height: H + 16 }}
        tabIndex={0}
        aria-label={`${summaryOf(c, currency)} Săgețile stânga / dreapta aleg ziua.`}
        onPointerMove={pick}
        onPointerDown={pick}
        onPointerLeave={(e) => e.pointerType === 'mouse' && setHover(null)}
        onKeyDown={keys}
        onBlur={() => setHover(null)}
      >
        <span className="absolute top-0 left-0 text-[10.5px] font-semibold tracking-[0.06em] text-faint uppercase" aria-hidden>
          Trend · cumulat
        </span>
        <span className="absolute left-0 text-[10.5px] font-semibold tracking-[0.06em] text-faint uppercase" style={{ top: 16 + TREND + GAP - 16 }} aria-hidden>
          Pe zi
        </span>
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="absolute left-0 block" style={{ top: 16 }} aria-hidden>
          <defs>
            <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor="var(--color-accent)" stopOpacity="0.22" />
              <stop offset="1" stopColor="var(--color-accent)" stopOpacity="0" />
            </linearGradient>
          </defs>
          <line x1={0} x2={PW} y1={ty(0)} y2={ty(0)} stroke="var(--color-line-strong)" strokeDasharray="3 5" />
          <line x1={0} x2={PW} y1={by(0)} y2={by(0)} stroke="var(--color-line-strong)" />
          {hi !== 0 && scale(ty(hi), hi, 'th')}
          {scale(ty(0), 0, 't0')}
          {lo !== 0 && scale(ty(lo), lo, 'tl')}
          {scale(by(bar), bar, 'bh')}
          {scale(by(0), 0, 'b0')}
          {scale(by(-bar), -bar, 'bl')}
          <path d={area} fill={`url(#${gradient})`} />
          <path d={line} fill="none" stroke="var(--color-accent)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          {c.points.map((d, i) => {
            if (d.trades === 0 || d.net === 0) return null;
            const y0 = by(0);
            const y1 = by(d.net);
            const h = Math.abs(y1 - y0);
            const r = Math.min(3, h / 2, bw / 2);
            const l = x(i) - bw / 2;
            const rr = x(i) + bw / 2;
            // Rounded at the data's end, square on the 0 line.
            const path =
              d.net > 0
                ? `M${l} ${y0}V${y1 + r}Q${l} ${y1} ${l + r} ${y1}H${rr - r}Q${rr} ${y1} ${rr} ${y1 + r}V${y0}Z`
                : `M${l} ${y0}V${y1 - r}Q${l} ${y1} ${l + r} ${y1}H${rr - r}Q${rr} ${y1} ${rr} ${y1 - r}V${y0}Z`;
            return <path key={d.day} d={path} fill={d.net > 0 ? 'var(--color-bull)' : 'var(--color-bear)'} opacity={hover === null || hover === i ? 1 : 0.55} />;
          })}
          {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={0} y2={H} stroke="var(--color-line-strong)" />}
          {p && hover !== null && <circle cx={x(hover)} cy={ty(p.cum)} r={4.5} fill="var(--color-panel)" stroke="var(--color-accent)" strokeWidth={2} />}
          <circle cx={x(n - 1)} cy={ty(last.cum)} r={3} fill="var(--color-accent)" />
        </svg>
        {p && (
          <div
            ref={tip}
            className="pointer-events-none absolute z-[1] flex max-w-[calc(100%-8px)] flex-col gap-0.5 rounded-lg border border-line-strong bg-panel-2 px-2.5 py-1.5 text-[12px] shadow-pop"
            style={{ left: tipLeft, top: 22, visibility: tipW ? 'visible' : 'hidden' }}
            aria-hidden
          >
            <span className="font-medium text-text">
              {dayName(p.day, tz).title}
              {dayName(p.day, tz).date && <span className="font-normal text-muted">, {dayName(p.day, tz).date}</span>}
              {p.since !== null && <span className="font-normal text-faint"> · de la {fmtTime(p.since, tz)}</span>}
            </span>
            {p.trades === 0 ? (
              <span className="text-muted">Nicio tranzacție închisă</span>
            ) : (
              <span className="flex items-center gap-1.5 whitespace-nowrap">
                <span className={clsx('inline-block h-[3px] w-2.5 rounded-sm', p.net >= 0 ? 'bg-bull' : 'bg-bear')} aria-hidden />
                <b className={clsx('num font-semibold', toneOf(p.net))}>{signedMoney(p.net)}</b>
                <span className="text-muted">ziua</span>
              </span>
            )}
            <span className="flex items-center gap-1.5 whitespace-nowrap">
              <span className="inline-block h-[3px] w-2.5 rounded-sm bg-accent" aria-hidden />
              <b className="num font-semibold text-text">{signedMoney(p.cum)}</b>
              <span className="text-muted">cumulat</span>
            </span>
            {p.trades > 0 && (
              <span className="num whitespace-nowrap text-muted">
                {tradesRo(p.trades)} · folosit {amountIn(p.used, currency)}
                {p.unknown > 0 && <span className="text-faint"> · {p.unknown} fără rezultat</span>}
              </span>
            )}
          </div>
        )}
        {/* Always there (a live region added with its text is not read): the day chosen with the keys. */}
        <span className="sr-only" aria-live="polite">
          {keyed && p ? dayText(p, currency, tz) : ''}
        </span>
      </div>
      <div className="flex justify-between text-[11px] text-faint" style={{ width: PW }} aria-hidden>
        <span className="num">{fmtDate(dayNoon(c.points[0]?.day ?? ''), 'UTC')}</span>
        {mid && n > 2 && <span className="num">{fmtDate(dayNoon(mid.day), 'UTC')}</span>}
        <span>azi</span>
      </div>
    </div>
  );
}
