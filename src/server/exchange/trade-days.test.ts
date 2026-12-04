// FD-TRADEDAYS: the history's days (TD-TRADEDAYS §4).
import { describe, expect, it } from 'vitest';
import { mergeDays, rateInto, sumsCurrency, tradeDays, usedOf } from './trade-days.ts';
import { HISTORY_MAX_ROWS, mergeHistory, type TradeHistoryRow } from './trade-history.ts';

const RO = 'Europe/Bucharest';
const at = (iso: string) => Date.parse(iso);
let n = 0;
const row = (o: Partial<TradeHistoryRow>): TradeHistoryRow => ({
  key: `a|${++n}`,
  source: 'account',
  bot: null,
  open: false,
  symbol: 'BTC/USDT',
  market: 'futures',
  side: 'long',
  qty: 0.01,
  leverage: 10,
  entry: 95_000,
  exit: 96_000,
  sl: null,
  tp: null,
  pnl: 10,
  fee: null,
  funding: null,
  pnlPct: null,
  margin: 95,
  currency: 'USDT',
  openedAt: at('2026-12-03T08:00:00Z'),
  closedAt: at('2026-12-03T10:00:00Z'),
  reason: null,
  ...o,
});
const same = () => 1;

describe('FD-TRADEDAYS: the period’s days', () => {
  it('7z: the 8 calendar days from the hour 7 × 24 h ago to today, the first one from that hour; the empty ones too', () => {
    const to = at('2026-12-04T17:04:00Z');
    const from = to - 7 * 86_400_000;
    const { days, open } = tradeDays([], { tz: RO, from, to, rate: same });
    expect(days.map((d) => d.day)).toEqual(['2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04']);
    expect(days[0]?.since).toBe(from);
    expect(days.slice(1).every((d) => d.since === null && d.trades === 0 && d.net === 0)).toBe(true);
    expect(open).toBeNull();
  });

  it('Azi: one day, from its midnight (no `since`)', () => {
    const from = at('2026-12-03T22:00:00Z'); // 4 Dec, 00:00 in Bucharest
    const { days } = tradeDays([], { tz: RO, from, to: at('2026-12-04T17:00:00Z'), rate: same });
    expect(days).toHaveLength(1);
    expect(days[0]).toMatchObject({ day: '2026-12-04', since: null });
  });

  it('a trade counts on the day it closed, in the user’s time zone (near midnight)', () => {
    const late = row({ closedAt: at('2026-12-03T22:30:00Z'), pnl: 5 });
    const from = at('2026-11-30T00:00:00Z');
    const to = at('2026-12-04T12:00:00Z');
    const ro = tradeDays([late], { tz: RO, from, to, rate: same }).days;
    expect(ro.find((d) => d.trades)?.day).toBe('2026-12-04');
    const utc = tradeDays([late], { tz: 'UTC', from, to, rate: same }).days;
    expect(utc.find((d) => d.trades)?.day).toBe('2026-12-03');
  });

  it('the sums: trades, won, lost, the total, the sums from the budget; a result or a sum not known is counted, not summed', () => {
    const rows = [
      row({ pnl: 41.2, margin: 300 }),
      row({ pnl: 28.7, margin: 250 }),
      row({ pnl: -19.8, margin: 290 }),
      row({ pnl: 0, margin: 100 }),
      row({ pnl: null, margin: 50 }),
      row({ pnl: -11.4, margin: null, leverage: null }),
    ];
    const d = tradeDays(rows, { tz: 'UTC', from: at('2026-12-03T00:00:00Z'), to: at('2026-12-03T23:00:00Z'), rate: same }).days[0];
    expect(d).toEqual({ day: '2026-12-03', since: null, trades: 6, wins: 2, losses: 2, won: 69.9, lost: -31.2, net: 38.7, used: 990, usedUnknown: 1, unknown: 1 });
  });

  it('no floating-point noise in the sums', () => {
    const d = tradeDays([row({ pnl: 0.1, margin: 0.1 }), row({ pnl: 0.2, margin: 0.2 })], { tz: 'UTC', from: at('2026-12-03T00:00:00Z'), to: at('2026-12-03T23:00:00Z'), rate: same }).days[0];
    expect(d?.net).toBe(0.3);
    expect(d?.used).toBe(0.3);
  });

  it('the open trades are summed apart, never in a day; a trade outside the period is left out', () => {
    const rows = [row({ open: true, closedAt: null, pnl: 9.85, margin: 250 }), row({ open: true, closedAt: null, pnl: 2.55, margin: 150 }), row({ closedAt: at('2026-11-01T10:00:00Z') })];
    const { days, open } = tradeDays(rows, { tz: 'UTC', from: at('2026-12-03T00:00:00Z'), to: at('2026-12-03T23:00:00Z'), rate: same });
    expect(days[0]?.trades).toBe(0);
    expect(open).toEqual({ trades: 2, wins: 2, losses: 0, won: 12.4, lost: 0, net: 12.4, used: 400, usedUnknown: 0, unknown: 0 });
  });

  it('what a share or a coin bought without leverage used, when the broker does not say: quantity × entry', () => {
    expect(usedOf({ margin: null, market: 'stock', qty: 10, entry: 182.5, leverage: null })).toBe(1825);
    expect(usedOf({ margin: null, market: 'stock', qty: -10, entry: 182.5, leverage: 1 })).toBe(1825);
    expect(usedOf({ margin: 400, market: 'stock', qty: 10, entry: 182.5, leverage: null })).toBe(400);
    // Leverage not known on futures, or a CFD with leverage: not guessed.
    expect(usedOf({ margin: null, market: 'futures', qty: 1, entry: 100, leverage: null })).toBeNull();
    expect(usedOf({ margin: null, market: 'stock', qty: 1, entry: 100, leverage: 5 })).toBeNull();
  });
});

describe('FD-TRADEDAYS: the currency of the sums', () => {
  it('the rows’ own when they share one; USD for several', () => {
    expect(sumsCurrency([row({ currency: 'USDT' }), row({ currency: 'USDT' })])).toBe('USDT');
    expect(sumsCurrency([row({ currency: 'EUR' })])).toBe('EUR');
    expect(sumsCurrency([row({ currency: 'USDT' }), row({ currency: 'usdc' })])).toBe('USD');
    expect(sumsCurrency([])).toBe('USD');
  });

  it('into USD: the dollars and stablecoins 1:1, the others at their rate; one without a rate counted, not summed', () => {
    const rate = rateInto('USD', (c) => (c === 'EUR' ? 1.1 : null));
    const rows = [
      row({ currency: 'USDT', pnl: 10, margin: 100 }),
      row({ currency: 'USDC', pnl: -4, margin: 50 }),
      row({ currency: 'EUR', pnl: 10, margin: 100 }),
      row({ currency: 'BTC', pnl: 0.001, margin: 0.01 }),
    ];
    const d = tradeDays(rows, { tz: 'UTC', from: at('2026-12-03T00:00:00Z'), to: at('2026-12-03T23:00:00Z'), rate }).days[0];
    expect(d).toMatchObject({ trades: 4, wins: 2, losses: 1, won: 21, lost: -4, net: 17, used: 260, unknown: 1, usedUnknown: 1 });
    // Into another currency: only its own.
    expect(rateInto('EUR', () => 2)('USD')).toBeNull();
    expect(rateInto('EUR', () => 2)('eur')).toBe(1);
  });
});

describe('FD-TRADEDAYS, FD-TRADESALL: „Toate”', () => {
  const tz = 'UTC';
  const from = at('2026-12-02T00:00:00Z');
  const to = at('2026-12-03T23:00:00Z');
  const part = (currency: string, rows: TradeHistoryRow[]) => ({ ...tradeDays(rows, { tz, from, to, rate: same }), currency });

  it('the accounts’ days added up: in their currency when they share one', () => {
    const r = mergeDays([part('USDT', [row({ pnl: 10 })]), part('USDT', [row({ pnl: -3 }), row({ open: true, closedAt: null, pnl: 2 })])], { tz, from, to, usd: () => null });
    expect(r.currency).toBe('USDT');
    expect(r.days.map((d) => [d.day, d.trades, d.net])).toEqual([
      ['2026-12-02', 0, 0],
      ['2026-12-03', 2, 7],
    ]);
    expect(r.open).toMatchObject({ trades: 1, net: 2 });
  });

  it('several currencies: in USD at their rates; an account without a rate is counted, not summed; one without trades changes nothing', () => {
    const usd = (c: string) => (c === 'EUR' ? 1.1 : null);
    const r = mergeDays([part('USDT', [row({ pnl: 10, margin: 100 })]), part('EUR', [row({ pnl: 10, margin: 100, currency: 'EUR' })]), part('GBP', [row({ pnl: 5, currency: 'GBP' })])], {
      tz,
      from,
      to,
      usd,
    });
    expect(r.currency).toBe('USD');
    expect(r.days[1]).toMatchObject({ trades: 3, wins: 2, won: 21, net: 21, used: 210, unknown: 1, usedUnknown: 1 });
    const quiet = mergeDays([part('USDT', [row({ pnl: 10 })]), part('EUR', [])], { tz, from, to, usd: () => null });
    expect(quiet.currency).toBe('USDT');
    expect(quiet.days[1]?.net).toBe(10);
  });
});

describe('FD-TRADEDAYS: the days count every trade kept, not only the rows sent', () => {
  it('mergeHistory gives them all, before the cut', () => {
    const base = at('2026-12-03T00:00:00Z');
    const many = Array.from({ length: HISTORY_MAX_ROWS + 5 }, (_, i) => row({ key: `a|m${i}`, openedAt: base + i * 1000, closedAt: base + i * 1000 + 500 }));
    const m = mergeHistory([], many, base - 86_400_000, base + 86_400_000, base + 86_400_000);
    expect(m.rows).toHaveLength(HISTORY_MAX_ROWS);
    expect(m.truncated).toBe(true);
    expect(m.all).toHaveLength(HISTORY_MAX_ROWS + 5);
    const d = tradeDays(m.all, { tz: 'UTC', from: base, to: base + 86_399_000, rate: same }).days[0];
    expect(d?.trades).toBe(HISTORY_MAX_ROWS + 5);
  });
});
