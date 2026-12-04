// FD-TRADEDAYS: the site's side of the history by day (TD-TRADEDAYS §4).
import { describe, expect, it } from 'vitest';
import type { TradeDay } from '../shared/api-types.ts';
import { chartScales, dayChart, dayGroups, dayWord, niceCeil, showsChart } from './trade-days.ts';

const day = (d: string, o: Partial<TradeDay> = {}): TradeDay => ({ day: d, since: null, trades: 0, wins: 0, losses: 0, won: 0, lost: 0, net: 0, used: 0, usedUnknown: 0, unknown: 0, ...o });

describe('FD-TRADEDAYS: the chart', () => {
  const days = [
    day('2026-12-01', { since: 1, trades: 3, net: 31.75, won: 48.15, lost: -16.4, used: 760 }),
    day('2026-12-02'),
    day('2026-12-03', { trades: 4, net: -42.2, won: 22.1, lost: -64.3, used: 980 }),
    day('2026-12-04', { trades: 5, net: 55.2, won: 86.4, lost: -31.2, used: 1240 }),
    day('2026-12-05', { trades: 1, unknown: 1 }),
    day('2026-12-06', { trades: 2, net: 0 }),
  ];

  it('the trend sums the days; a day without trades keeps it; the winning and losing days, of the days with trades', () => {
    const c = dayChart(days);
    expect(c.points.map((p) => p.cum)).toEqual([31.75, 31.75, -10.45, 44.75, 44.75, 44.75]);
    expect(c).toMatchObject({ winDays: 2, lossDays: 1, tradedDays: 5, total: 44.75 });
    expect(c.best?.day).toBe('2026-12-04');
    expect(c.worst?.day).toBe('2026-12-03');
  });

  it('no best or worst day without one won or lost', () => {
    const c = dayChart([day('2026-12-01', { trades: 1, net: 0 }), day('2026-12-02')]);
    expect(c.best).toBeNull();
    expect(c.worst).toBeNull();
    expect(c.winDays + c.lossDays).toBe(0);
  });

  it('shown for more than one day with a closed trade; not for „Azi”, not for a period without trades, not without days', () => {
    expect(showsChart(days)).toBe(true);
    expect(showsChart([day('2026-12-04', { trades: 3 })])).toBe(false);
    expect(showsChart([day('2026-12-03'), day('2026-12-04')])).toBe(false);
    expect(showsChart(undefined)).toBe(false);
  });

  it('the scales: round ends with 0 inside; the bars symmetric; an empty one still a scale', () => {
    expect(niceCeil(746.58)).toBe(800);
    expect(niceCeil(55.2)).toBe(60);
    expect(niceCeil(101)).toBe(120);
    expect(niceCeil(0.034)).toBe(0.04);
    expect(niceCeil(0)).toBe(0);
    expect(chartScales(dayChart(days).points)).toEqual({ lo: -12, hi: 50, bar: 60 });
    expect(chartScales(dayChart([day('2026-12-01'), day('2026-12-02')]).points)).toEqual({ lo: 0, hi: 1, bar: 1 });
  });
});

describe('FD-TRADEDAYS: the history by group', () => {
  const tz = 'Europe/Bucharest';
  const r = (key: string, o: { open?: boolean; closedAt?: number | null; openedAt?: number | null }) => ({ key, open: false, closedAt: null, openedAt: null, ...o });

  it('the open ones first (wherever they are), then the days of closing, the newest first, each keeping the rows’ order', () => {
    const rows = [
      r('a', { closedAt: Date.parse('2026-12-04T10:00:00Z') }),
      r('o1', { open: true, openedAt: Date.parse('2026-12-04T09:00:00Z') }),
      r('b', { closedAt: Date.parse('2026-12-04T08:00:00Z') }),
      // 23:30 UTC on the 3rd is the 4th in Bucharest.
      r('c', { closedAt: Date.parse('2026-12-03T22:30:00Z') }),
      r('d', { closedAt: Date.parse('2026-12-03T21:30:00Z') }),
      r('o2', { open: true, openedAt: Date.parse('2026-12-01T09:00:00Z') }),
    ];
    expect(dayGroups(rows, tz).map((g) => [g.key, g.rows.map((x) => x.key)])).toEqual([
      ['open', ['o1', 'o2']],
      ['2026-12-04', ['a', 'b', 'c']],
      ['2026-12-03', ['d']],
    ]);
    expect(dayGroups([], tz)).toEqual([]);
  });

  it('„Azi” and „Ieri” in the user’s zone', () => {
    const now = Date.parse('2026-12-04T22:30:00Z'); // 5 Dec, 00:30 in Bucharest
    expect(dayWord('2026-12-05', tz, now)).toBe('Azi');
    expect(dayWord('2026-12-04', tz, now)).toBe('Ieri');
    expect(dayWord('2026-12-03', tz, now)).toBeNull();
    expect(dayWord('2026-12-04', 'UTC', now)).toBe('Azi');
  });
});
