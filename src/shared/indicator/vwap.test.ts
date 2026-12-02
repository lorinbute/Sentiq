// FD-AIADVICE §3: the server's VWAP is the chart's: the same values as the chart's indicator (vendor VWAP with
// oakscriptjs, the chart context of `compute.ts`) on the same candles, for every anchor, on coins (UTC) and on US shares
// (New York, with their pre-market and after-hours candles), across a month's end and a change of daylight time.
import { describe, expect, it } from 'vitest';
import { chartContext, toBars } from '../../web/indicators/compute.ts';
import { calculate } from '../../web/indicators/vendor/standard/vwap.ts';
import type { Candle } from './slingshot.ts';
import { anchorKey, SHARE_ZONE, UTC_ZONE, vwapBands, type VwapAnchor, type VwapZone } from './vwap.ts';

/** A walk of candles every `stepMin` minutes from `from`, kept when `keep` says so (a share's 04:00–20:00 in New York). */
function walk(from: number, count: number, stepMin: number, keep: (t: number) => boolean = () => true): Candle[] {
  const out: Candle[] = [];
  let p = 100;
  for (let i = 0, t = from; out.length < count; i++, t += stepMin * 60_000) {
    if (!keep(t)) continue;
    const r = Math.sin(i * 12.9898) * 43758.5453;
    const f = (r - Math.floor(r) - 0.5) * 0.01;
    const o = p;
    const c = p * (1 + f);
    out.push({ t, o, h: Math.max(o, c) * 1.002, l: Math.min(o, c) * 0.998, c, v: 1000 + ((i * 7919) % 5000) });
    p = c;
  }
  return out;
}

const nyMinutes = (t: number) => {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short' }).formatToParts(t);
  const get = (k: string) => p.find((x) => x.type === k)?.value ?? '';
  return { min: Number(get('hour')) * 60 + Number(get('minute')), weekday: get('weekday') };
};
const shareHours = (t: number) => {
  const { min, weekday } = nyMinutes(t);
  return weekday !== 'Sat' && weekday !== 'Sun' && min >= 4 * 60 && min < 20 * 60;
};

function chartVwap(candles: Candle[], anchor: VwapAnchor, kind: 'crypto' | 'stock', tf: string): { vwap: number[]; upper: number[]; lower: number[] } {
  const info = { kind, symbol: kind === 'crypto' ? 'BTC/USDT' : 'AAPL', exchange: 'kucoin', tf, precision: 2 } as never;
  const r = calculate(toBars(candles), { anchor, bandMult1: 1 }, chartContext(info));
  const v = (k: string) => (r.plots[k] as { value: number }[]).map((x) => x.value);
  return { vwap: v('plot0'), upper: v('plot1'), lower: v('plot2') };
}

function expectSame(a: number[], b: number[]) {
  expect(a.length).toBe(b.length);
  for (let i = 0; i < a.length; i++) {
    if (Number.isNaN(b[i]!)) expect(a[i]).toBeNaN();
    else expect(a[i]).toBeCloseTo(b[i]!, 9);
  }
}

describe('the server VWAP is the chart VWAP (FD-AIADVICE §3)', () => {
  const cases: { name: string; kind: 'crypto' | 'stock'; tf: string; candles: Candle[]; zone: VwapZone }[] = [
    // A coin, 15m, across the end of October (UTC).
    { name: 'coin 15m', kind: 'crypto', tf: '15m', candles: walk(Date.UTC(2026, 9, 27), 900, 15), zone: UTC_ZONE },
    // A coin, 1h, five weeks.
    { name: 'coin 1h', kind: 'crypto', tf: '1h', candles: walk(Date.UTC(2026, 9, 20), 840, 60), zone: UTC_ZONE },
    // A share, 15m with its pre-market and after-hours, across New York's change of time (1 Nov 2026), a month and
    // Thanksgiving (26 Nov: no candles; Friday's pre-market stays in Wednesday's session).
    { name: 'share 15m', kind: 'stock', tf: '15m', candles: walk(Date.UTC(2026, 9, 26, 8), 1100, 15, shareHours), zone: SHARE_ZONE },
    // A share, 1h.
    { name: 'share 1h', kind: 'stock', tf: '1h', candles: walk(Date.UTC(2026, 9, 1, 8), 700, 60, shareHours), zone: SHARE_ZONE },
  ];
  for (const c of cases) {
    for (const anchor of ['Session', 'Week', 'Month'] as const) {
      it(`${c.name}, ${anchor}`, () => {
        const mine = vwapBands(c.candles, anchor, c.zone);
        const chart = chartVwap(c.candles, anchor, c.kind, c.tf);
        expectSame(mine.vwap, chart.vwap);
        expectSame(mine.upper, chart.upper);
        expectSame(mine.lower, chart.lower);
      });
    }
  }

  it('no volume (a pair, a commodity): no VWAP', () => {
    const c = walk(Date.UTC(2026, 10, 2), 50, 60).map((x) => ({ ...x, v: 0 }));
    expect(vwapBands(c, 'Session', UTC_ZONE).vwap.every((v) => Number.isNaN(v))).toBe(true);
  });

  it('the keys: a New York day keeps its pre-market and after-hours; weeks from Monday; months', () => {
    // 04:00 and 19:45 in New York on Wednesday 25 Nov 2026 (EST): one session; Thursday's 04:00 another.
    const wed4 = Date.UTC(2026, 10, 25, 9);
    const wed1945 = Date.UTC(2026, 10, 26, 0, 45);
    const thu4 = Date.UTC(2026, 10, 26, 9);
    expect(anchorKey(wed4, 'Session', 'America/New_York')).toBe(anchorKey(wed1945, 'Session', 'America/New_York'));
    expect(anchorKey(thu4, 'Session', 'America/New_York')).not.toBe(anchorKey(wed4, 'Session', 'America/New_York'));
    // Sunday 29 Nov and Monday 30 Nov (UTC): two weeks; Monday 23 Nov and Sunday 29 Nov: one.
    expect(anchorKey(Date.UTC(2026, 10, 29, 12), 'Week', 'Etc/UTC')).toBe(anchorKey(Date.UTC(2026, 10, 23, 1), 'Week', 'Etc/UTC'));
    expect(anchorKey(Date.UTC(2026, 10, 30, 0), 'Week', 'Etc/UTC')).not.toBe(anchorKey(Date.UTC(2026, 10, 29, 23), 'Week', 'Etc/UTC'));
    expect(anchorKey(Date.UTC(2026, 11, 1, 0), 'Month', 'Etc/UTC')).not.toBe(anchorKey(Date.UTC(2026, 10, 30, 23), 'Month', 'Etc/UTC'));
  });
});
