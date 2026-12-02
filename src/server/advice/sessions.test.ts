// FD-AIADVICE §3 (25 nov.): the sessions and today's candles with the session VWAP and its bands, the weekly and the
// monthly VWAP, and the open positions' value the AI reads.
import { describe, expect, it } from 'vitest';
import type { Candle } from '../../shared/indicator/slingshot.ts';
import { SHARE_ZONE, UTC_ZONE } from '../../shared/indicator/vwap.ts';
import { positionsValueOf } from './context.ts';
import { anchoredNow, sessionsOf, signedPct, streakOf, vwapLines } from './sessions.ts';

const M15 = 15 * 60_000;
/** A share's 15m candles of one New York day (EST, UTC−5) from `fromNy` to `toNy` (hours), the close of each from `price`. */
function day(y: number, mo: number, d: number, fromNy: number, toNy: number, price: (i: number) => number, volume = 1000): Candle[] {
  const out: Candle[] = [];
  // Date.UTC drops a fraction of an hour (9.5 would be 9): the hours in milliseconds.
  const start = Date.UTC(y, mo, d) + (fromNy + 5) * 3_600_000;
  const n = ((toNy - fromNy) * 60) / 15;
  for (let i = 0; i < n; i++) {
    const c = price(i);
    const o = i === 0 ? c : price(i - 1);
    out.push({ t: start + i * M15, o, h: Math.max(o, c) + 0.05, l: Math.min(o, c) - 0.05, c, v: volume });
  }
  return out;
}

describe('the sessions and the VWAP the AI reads (FD-AIADVICE §3)', () => {
  // Monday 23 and Tuesday 24 Nov 2026: quiet days around 100; Wednesday 25: a volatile first hour, then a steady climb
  // that stays over the upper band (the user's „long” picture).
  const mon = day(2026, 10, 23, 4, 20, (i) => 100 + Math.sin(i) * 0.3);
  const tue = day(2026, 10, 24, 4, 20, (i) => 100 + Math.cos(i) * 0.3);
  const wedPre = day(2026, 10, 25, 4, 9.5, (i) => 100 + Math.sin(i) * 0.2);
  const wedOpen = day(2026, 10, 25, 9.5, 10.5, (i) => 100 + (i % 2 ? 1.2 : -1.2), 3000);
  const wedClimb = day(2026, 10, 25, 10.5, 13, (i) => 101 + i * 0.4, 2000);
  const candles = [...mon, ...tue, ...wedPre, ...wedOpen, ...wedClimb];
  const last = candles.at(-1)!;
  const now = last.t + 5 * 60_000; // the last candle still forming

  it('a share’s sessions start at the 09:30 open; its pre-market is in the session before', () => {
    const s = sessionsOf(candles, SHARE_ZONE, M15, now);
    const ny = (t: number) => new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(t);
    expect(s.map((x) => ny(x.from))).toEqual(['Mon 04:00', 'Mon 09:30', 'Tue 09:30', 'Wed 09:30']);
    const today = s.at(-1)!;
    expect(today.rows.length).toBe(wedOpen.length + wedClimb.length);
    expect(today.rows.at(-1)!.forming).toBe(true);
    expect(today.closed).toBe(today.rows.length - 1);
  });

  it('the climb after the volatile first hour closes over the upper band, candle after candle', () => {
    const today = sessionsOf(candles, SHARE_ZONE, M15, now).at(-1)!;
    const streak = streakOf(today.rows)!;
    expect(streak.side).toBe('above');
    expect(streak.count).toBeGreaterThanOrEqual(6);
    expect(today.above).toBeGreaterThanOrEqual(streak.count);
    const lines = vwapLines({ candles, tfLabel: '15m', tfMs: M15, zone: SHARE_ZONE, zoneRo: 'ale New York-ului', week: null, month: null, price: last.c, now });
    const text = lines.join('\n');
    expect(text).toContain('Sesiunile dinainte');
    expect(text).toContain('Sesiunea curentă, de la mie., 25 nov. 09:30');
    expect(text).toMatch(new RegExp(`ultimele ${streak.count} la rând peste banda de sus, de la \\d\\d:\\d\\d\\.`));
    expect(text).toContain('— în formare');
    expect(text).toContain('VWAP-ul săptămânii: n/a.');
  });

  it('a share’s after-hours (CNBC’s 16:00 candle with the day’s volume) is listed, not counted', () => {
    const climbEnd = wedClimb.at(-1)!;
    // Wednesday 09:30–16:00, all regular.
    const wedRegular = [...wedOpen, ...wedClimb];
    const close = day(2026, 10, 25, 13, 16, (i) => climbEnd.c + i * 0.1, 2000);
    const after = day(2026, 10, 25, 16, 17, (i) => close.at(-1)!.c - 0.2 * i, 10).map((c, i) => (i === 0 ? { ...c, v: 250_000_000 } : c));
    const all = [...mon, ...tue, ...wedPre, ...wedRegular, ...close, ...after];
    const at = after.at(-1)!.t + 5 * 60_000;
    const today = sessionsOf(all, SHARE_ZONE, M15, at).at(-1)!;
    const regularRows = today.rows.filter((r) => r.regular);
    expect(regularRows.length).toBe(wedRegular.length + close.length);
    expect(today.closed).toBe(regularRows.length);
    expect(today.volume).toBe(regularRows.reduce((a, r) => a + r.v, 0));
    expect(today.rows.filter((r) => r.outside === 'after').length).toBe(after.length);
    const text = vwapLines({ candles: all, tfLabel: '15m', tfMs: M15, zone: SHARE_ZONE, zoneRo: 'ale New York-ului', week: null, month: null, price: after.at(-1)!.c, now: at }).join('\n');
    expect(text).toContain('16:00 after-hours C');
    expect(text).toContain('În sesiunea bursei (09:30–16:00): din ' + regularRows.length + ' lumânări închise');
  });

  it('no volume (a pair, a commodity): said, the prices without a VWAP', () => {
    const fx = candles.map((c) => ({ ...c, v: 0 }));
    const text = vwapLines({ candles: fx, tfLabel: '15m', tfMs: M15, zone: UTC_ZONE, zoneRo: 'UTC', week: null, month: null, price: last.c, now }).join('\n');
    expect(text).toContain('nu are volum');
    expect(text).not.toContain('VWAP-ul săptămânii');
    expect(text).not.toContain('banda de sus 1');
  });

  it('the weekly VWAP only when its whole week is in the candles', () => {
    // Coins, 1h, from Wednesday 18 Nov: this week (from Monday 23) is whole; from Tuesday 24 only, it is not.
    const coin = (from: number, n: number): Candle[] => Array.from({ length: n }, (_, i) => ({ t: from + i * 3_600_000, o: 100, h: 101, l: 99, c: 100 + (i % 5), v: 10 }));
    const whole = anchoredNow(coin(Date.UTC(2026, 10, 18), 200), 'Week', UTC_ZONE);
    expect(whole?.from).toBe(Date.UTC(2026, 10, 23));
    expect(anchoredNow(coin(Date.UTC(2026, 10, 24), 40), 'Week', UTC_ZONE)).toBeNull();
  });
});

describe('a change for the AI', () => {
  it('signed, two decimals; a rounded zero without a sign', () => {
    expect(signedPct(1.254)).toBe('+1.25%');
    expect(signedPct(-0.4)).toBe('-0.40%');
    expect(signedPct(-0.001)).toBe('0.00%');
  });
});

describe('the open positions’ value (FD-AIADVICE §3.8)', () => {
  it('the holdings’ value and each position’s margin with its profit; not the cash or stablecoins', () => {
    const v = positionsValueOf({
      currency: 'USDT',
      balances: [
        { asset: 'USDT', value: 12 },
        { asset: 'USDC', value: 5 },
        { asset: 'ETH', value: 1433.28 },
        { asset: 'SOL', value: null },
      ] as never,
      positions: [
        { margin: 200.5, unrealizedPnl: 17.6, notional: 1020.1, leverage: 5 },
        { margin: null, unrealizedPnl: -10, notional: 500, leverage: 2 },
      ] as never,
      errors: {},
    });
    expect(v).toBeCloseTo(1433.28 + 200.5 + 17.6 + 250 - 10, 9);
    expect(positionsValueOf({ currency: 'USD', balances: [], positions: [], errors: { balances: {} as never, positions: {} as never } })).toBeNull();
  });
});
