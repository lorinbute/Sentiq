import { afterEach, describe, expect, it } from 'vitest';
import type { Candle } from '../../shared/indicator/slingshot.ts';
import { zonedTimeToUtc } from '../../shared/time.ts';
import { setFetchImpl } from '../net/http.ts';
import { parseCnbcBars, parseCnbcQuotes, type CnbcClient, type CnbcQuote } from './cnbc.ts';
import { candleEnd, candleStart, cnbcCandles, earlyCloseDay, extCandles, in235Night, nyClock, sessionsByRules, sessionsOf, withCnbcVolume, withExtended, withLivePrice } from './ext-hours.ts';
import { MarketError } from './market.ts';
import { readQuote, type QuoteDeps } from './quote.ts';
import { cnbcStockQuote, StockData, type MarketStatus, type NasdaqClient } from './stocks.ts';

// FD-EXTHOURS: a share's live price and its candles outside the regular session (CNBC).
const NY = 'America/New_York';
const H = 3_600_000;
const at = (day: string, hh: number, mm = 0) => zonedTimeToUtc(day, NY, hh, mm);
const bar = (t: number, o: number, h = o, l = o, c = o, v = 1): Candle => ({ t, o, h, l, c, v });
/** CNBC's 30-minute bars of a whole day, 04:00–20:00, each priced by its time (09:30 → 9.5). */
const halfHours = (day: string): Candle[] => Array.from({ length: 32 }, (_, i) => 4 * 60 + i * 30).map((m) => bar(at(day, Math.floor(m / 60), m % 60), m / 60));
/** Twelve Data's hourly session candles (09:30 … 15:30, or to 12:30 on an early close). */
const sessionHours = (day: string, last = 15): Candle[] => Array.from({ length: last - 8 }, (_, i) => bar(at(day, 9 + i, 30), 100));
const hhmm = (t: number) => {
  const { min } = nyClock(t);
  return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
};

describe('FD-EXTHOURS: candles outside the session', () => {
  it('1h: pre-market 04:00 … 09:00–09:30 and after-hours 16:00 … 19:00, never across an edge; the session is left to Twelve Data', () => {
    const day = '2026-11-20';
    const regular = sessionHours(day);
    const ext = extCandles(halfHours(day), H, sessionsOf(regular, null), 0);
    expect(ext.map((c) => hhmm(c.t))).toEqual(['04:00', '05:00', '06:00', '07:00', '08:00', '09:00', '16:00', '17:00', '18:00', '19:00']);
    // Two half hours make the hour: the open of the first, the close of the last, the volumes summed.
    expect(ext[0]).toEqual({ t: at(day, 4), o: 4, h: 4.5, l: 4, c: 4.5, v: 2 });
    // 09:00–09:30 only: the 09:30 bar is the session's.
    expect(ext[5]).toEqual({ t: at(day, 9), o: 9, h: 9, l: 9, c: 9, v: 1 });
    const all = withExtended(regular, ext);
    expect(all.map((c) => hhmm(c.t))).toEqual(['04:00', '05:00', '06:00', '07:00', '08:00', '09:00', '09:30', '10:30', '11:30', '12:30', '13:30', '14:30', '15:30', '16:00', '17:00', '18:00', '19:00']);
  });

  it('4h: 04:00–08:00, 08:00–09:30, after-hours 16:00–20:00; an early close (the last session candle before 13:00): after-hours from 13:00', () => {
    const day = '2026-11-20';
    const four = extCandles(halfHours(day), 4 * H, sessionsOf(sessionHours(day), null), 0);
    expect(four.map((c) => [hhmm(c.t), c.o, c.c])).toEqual([
      ['04:00', 4, 7.5],
      ['08:00', 8, 9],
      ['16:00', 16, 19.5],
    ]);
    const half = '2026-11-27';
    const early = extCandles(halfHours(half), H, sessionsOf(sessionHours(half, 12), null), 0);
    expect(early.filter((c) => c.t > at(half, 12)).map((c) => hhmm(c.t))).toEqual(['13:00', '14:00', '15:00', '16:00', '17:00', '18:00', '19:00']);
  });

  it("FIX-CNBCVOLUME: after-hours bars count no volume (CNBC's are not the trades'); the pre-market's stay; an early close's from 13:00", () => {
    const day = '2026-11-30';
    // CNBC's 30 Nov: 2,117 mil. at 16:00 against 25 mil. in the whole session.
    const bars = halfHours(day).map((b) => ({ ...b, v: nyClock(b.t).min >= 16 * 60 ? 2_117_000_000 : 70_000 }));
    const ext = extCandles(bars, H, sessionsOf(sessionHours(day), null), 0);
    expect(ext.filter((c) => nyClock(c.t).min < 9 * 60 + 30).map((c) => c.v)).toEqual([140_000, 140_000, 140_000, 140_000, 140_000, 70_000]);
    expect(ext.filter((c) => nyClock(c.t).min >= 16 * 60).map((c) => c.v)).toEqual([0, 0, 0, 0]);
    // 27 Nov: the session ends at 13:00, so do the volumes counted (626 mil. at 13:00 at CNBC).
    const half = '2026-11-27';
    const early = extCandles(halfHours(half).map((b) => ({ ...b, v: 626_000_000 })), H, sessionsOf(sessionHours(half, 12), null), 0);
    expect(early.filter((c) => nyClock(c.t).min >= 13 * 60).every((c) => c.v === 0)).toBe(true);
    expect(early.filter((c) => nyClock(c.t).min < 9 * 60 + 30).every((c) => c.v > 0)).toBe(true);
  });

  it("today's session comes from the market's state (its candles are not all there yet): at 11:00 nothing after 11:00 is after-hours", () => {
    const day = '2026-11-20';
    const morning = [bar(at(day, 9, 30), 100), bar(at(day, 10, 30), 100)];
    const bars = halfHours(day).filter((b) => b.t <= at(day, 11));
    const today = sessionsOf(morning, { day, session: { open: 9 * 60 + 30, close: 16 * 60 } });
    expect(extCandles(bars, H, today, 0).map((c) => hhmm(c.t))).toEqual(['04:00', '05:00', '06:00', '07:00', '08:00', '09:00']);
    // Without it, a day whose candles end before 13:00 reads as an early close.
    expect(extCandles(bars, H, sessionsOf(morning, null), 0).length).toBe(6);
  });

  it('the night, when a source gives it, is a session of its own from 20:00 (4h: 20:00 and 00:00)', () => {
    const night = [bar(at('2026-11-19', 21), 1), bar(at('2026-11-19', 23, 30), 2), bar(at('2026-11-20', 2), 3)];
    const s = sessionsOf([], null);
    expect(extCandles(night, 4 * H, s, 0).map((c) => [c.t, c.o, c.c])).toEqual([
      [at('2026-11-19', 20), 1, 2],
      [at('2026-11-20', 0), 3, 3],
    ]);
  });

  it('from the first session candle on; a time the session has keeps the session candle', () => {
    const day = '2026-11-20';
    const regular = sessionHours(day);
    expect(extCandles(halfHours(day), H, sessionsOf(regular, null), regular[0]!.t).map((c) => hhmm(c.t))).toEqual(['16:00', '17:00', '18:00', '19:00']);
    expect(withExtended([bar(at(day, 16), 1)], [bar(at(day, 16), 2), bar(at(day, 17), 3)]).map((c) => c.o)).toEqual([1, 3]);
  });

  it('the candle forming follows the live price: it grows while its hour lasts, a new hour opens at the close before; nothing in the session', () => {
    const day = '2026-11-20';
    const s = sessionsOf(sessionHours(day), null);
    const candles = [bar(at(day, 15, 30), 100, 101, 99, 100.5), bar(at(day, 16), 100.5, 101, 100, 100.2)];
    expect(withLivePrice(candles, 102, at(day, 16, 40), H, s).at(-1)).toEqual({ t: at(day, 16), o: 100.5, h: 102, l: 100, c: 102, v: 1 });
    expect(withLivePrice(candles, 99, at(day, 17, 5), H, s).at(-1)).toEqual({ t: at(day, 17), o: 100.2, h: 100.2, l: 99, c: 99, v: 0 });
    expect(withLivePrice(candles, 99, at(day, 11), H, s)).toBe(candles);
  });
});

describe('FIX-TDVOLUME: the session candles take CNBC volume', () => {
  // CNBC's 30-minute bars, each with its own volume (its minute of the day); the after-hours' are not the trades' (huge).
  const cnbc = (day: string) => halfHours(day).map((b) => ({ ...b, v: nyClock(b.t).min >= 16 * 60 ? 1e9 : nyClock(b.t).min }));

  it('1h: each candle the volume of its two half-hours, the last (15:30–16:00) without the after-hours; the prices stay', () => {
    const td = sessionHours('2026-11-20');
    const out = withCnbcVolume(td, cnbc('2026-11-20'), H, sessionsOf(td, null));
    expect(out.map((c) => [hhmm(c.t), c.v])).toEqual([
      ['09:30', 570 + 600],
      ['10:30', 630 + 660],
      ['11:30', 690 + 720],
      ['12:30', 750 + 780],
      ['13:30', 810 + 840],
      ['14:30', 870 + 900],
      ['15:30', 930],
    ]);
    expect(out.every((c) => c.o === 100 && c.h === 100 && c.l === 100 && c.c === 100)).toBe(true);
  });

  it('an early close: the 12:30 candle ends at 13:00 (the after-hours from 13:00 count nothing)', () => {
    const td = sessionHours('2026-11-27', 12);
    const bars = halfHours('2026-11-27').map((b) => ({ ...b, v: nyClock(b.t).min >= 13 * 60 ? 1e9 : nyClock(b.t).min }));
    const out = withCnbcVolume(td, bars, H, sessionsOf(td, null));
    expect(out.map((c) => c.v)).toEqual([570 + 600, 630 + 660, 690 + 720, 750]);
  });

  it("a day CNBC does not cover whole keeps Twelve Data's volume (no day mixes the two)", () => {
    const td = [...sessionHours('2026-11-19'), ...sessionHours('2026-11-20')];
    const sessionOf = sessionsOf(td, null);
    // CNBC from the 20th's pre-market: the 19th Twelve Data's, the 20th CNBC's.
    const out = withCnbcVolume(td, cnbc('2026-11-20'), H, sessionOf);
    expect(out.slice(0, 7).map((c) => c.v)).toEqual([1, 1, 1, 1, 1, 1, 1]);
    expect(out[7]!.v).toBe(570 + 600);
    // CNBC's first bar after the open (11:00): that day stays Twelve Data's.
    const late = cnbc('2026-11-20').filter((b) => nyClock(b.t).min >= 11 * 60);
    expect(withCnbcVolume(td, late, H, sessionOf).map((c) => c.v)).toEqual(td.map(() => 1));
  });

  it('the newest candles: as much as CNBC has read (none yet: 0); no bars at all: the candles as they are', () => {
    const td = sessionHours('2026-11-20');
    const bars = cnbc('2026-11-20').filter((b) => b.t < at('2026-11-20', 12));
    const out = withCnbcVolume(td, bars, H, sessionsOf(td, null));
    expect(out.map((c) => c.v)).toEqual([570 + 600, 630 + 660, 690, 0, 0, 0, 0]);
    expect(withCnbcVolume(td, [], H, sessionsOf(td, null))).toBe(td);
  });
});

describe("FD-CNBCBARS: a share's candles from CNBC's bars", () => {
  it('1h: the pre-market from 04:00 (09:00–09:30 the last), the session from 09:30 (15:30–16:00 the last), the after-hours from 16:00, none of its volume', () => {
    const sessionOf = sessionsByRules(null);
    const out = cnbcCandles(halfHours('2026-11-20'), H, sessionOf);
    expect(out.map((c) => hhmm(c.t))).toEqual(['04:00', '05:00', '06:00', '07:00', '08:00', '09:00', '09:30', '10:30', '11:30', '12:30', '13:30', '14:30', '15:30', '16:00', '17:00', '18:00', '19:00']);
    expect(out.map((c) => c.v)).toEqual([2, 2, 2, 2, 2, 1, 2, 2, 2, 2, 2, 2, 1, 0, 0, 0, 0]);
    expect(out[6]).toMatchObject({ o: 9.5, h: 10, l: 9.5, c: 10 });
    expect(hhmm(candleEnd(at('2026-11-20', 15, 30), H, sessionOf))).toBe('16:00');
    expect(hhmm(candleEnd(at('2026-11-20', 9), H, sessionOf))).toBe('09:30');
    expect(hhmm(candleStart(at('2026-11-20', 10, 59), H, sessionOf))).toBe('10:30');
  });

  it('an early close by the rules (27 Nov): the session to 13:00, the after-hours from 13:00; 4h: 09:30 and the 13:00 after-hours', () => {
    const sessionOf = sessionsByRules(null);
    const out = cnbcCandles(halfHours('2026-11-27'), 4 * H, sessionOf);
    expect(out.map((c) => hhmm(c.t))).toEqual(['04:00', '08:00', '09:30', '13:00', '17:00']);
    expect(out.map((c) => c.v)).toEqual([8, 3, 7, 0, 0]);
    // Today's session from the market's state wins.
    const today = sessionsByRules({ day: '2026-11-20', session: { open: 9 * 60 + 30, close: 13 * 60 } });
    expect(today('2026-11-20').close).toBe(13 * 60);
    expect(today('2026-11-19').close).toBe(16 * 60);
  });
});

describe('FD-EXTHOURS: CNBC', () => {
  const ant = (over: Record<string, unknown> = {}): CnbcQuote =>
    parseCnbcQuotes({
      FormattedQuoteResult: {
        FormattedQuote: [
          {
            symbol: 'ANT',
            code: 0,
            name: 'Anthropic, PBC',
            last: '88.91',
            change: '-8.26',
            change_pct: '-8.50%',
            curmktstatus: 'POST_MKT',
            realTime: 'true',
            ExtendedMktQuote: { type: 'POST_MKT', last: '87.80', change: '-1.11', change_pct: '-1.25%', volume: '5,898,951' },
            ...over,
          },
        ],
      },
    })[0]!;
  const closed: MarketStatus = { state: 'closed', label: 'Market Closed', opensAt: null, closesAt: null, fetchedAt: 0 };

  it("a share's live price: the after-hours one and its change from the close (ANT on Saturday: 87,80, −1,25%)", () => {
    expect(ant().ext).toEqual({ type: 'POST_MKT', last: 87.8, change: -1.11, changePct: -1.25 });
    expect(cnbcStockQuote('ANT', ant(), 5, closed)).toEqual({ symbol: 'ANT', name: 'Anthropic, PBC', last: 87.8, change: -1.11, changePct: -1.25, status: 'Market Closed', fetchedAt: 5, session: 'post' });
    // In the session, its price (CNBC may still carry the pre-market's).
    expect(cnbcStockQuote('ANT', ant({ curmktstatus: 'REG_MKT', ExtendedMktQuote: { type: 'PRE_MKT', last: '90' } }), 5, null)).toMatchObject({ last: 88.91, changePct: -8.5, session: 'regular', status: 'Market Open' });
    expect(cnbcStockQuote('ANT', ant({ curmktstatus: 'PRE_MKT', ExtendedMktQuote: { type: 'PRE_MKT', last: '90.10', change: '1.19', change_pct: '1.34%' } }), 5, null)).toMatchObject({ last: 90.1, changePct: 1.34, session: 'pre', status: 'Pre-Market' });
    // No trade outside the session yet: the close.
    expect(cnbcStockQuote('ANT', ant({ ExtendedMktQuote: undefined }), 5, null)).toMatchObject({ last: 88.91, session: 'regular', status: 'After-Hours' });
    expect(cnbcStockQuote('ZZZZQ', ant({ code: 1, last: null }), 5, null)).toBeNull();
  });

  it("a share's bars keep every hour and the volume (an index's only the session's)", () => {
    const json = { barData: { priceBars: [4, 9.5, 16, 19].map((h) => ({ open: '1', high: '2', low: '1', close: '2', volume: '300', tradeTime: `20261120${String(Math.floor(h)).padStart(2, '0')}${h % 1 ? '30' : '00'}00`, tradeTimeinMills: at('2026-11-20', Math.floor(h), h % 1 ? 30 : 0) })) } };
    expect(parseCnbcBars(json, '30M', true).map((c) => [hhmm(c.t), c.v])).toEqual([
      ['04:00', 300],
      ['09:30', 300],
      ['16:00', 300],
      ['19:00', 300],
    ]);
    expect(parseCnbcBars(json, '30M').map((c) => hhmm(c.t))).toEqual(['09:30']);
  });
});

type Route = (url: URL) => { status?: number; body: unknown } | undefined;
function serve(...routes: Route[]) {
  setFetchImpl((async (input: string | URL | Request) => {
    const url = new URL(String(input));
    for (const r of routes) {
      const res = r(url);
      if (res) return new Response(JSON.stringify(res.body), { status: res.status ?? 200 });
    }
    throw new Error(`unexpected request ${url}`);
  }) as typeof fetch);
}
afterEach(() => setFetchImpl(null));

function fakeNasdaq(state: MarketStatus['state']) {
  const calls = { quote: 0 };
  const n = {
    quote: async (sym: string, now: number) => {
      calls.quote++;
      if (sym === 'NONE') throw new MarketError('UNKNOWN_SYMBOL', `${sym} nu e listat la Nasdaq / NYSE`);
      return { symbol: sym, name: null, last: 97.17, change: 14.17, changePct: 17.07, status: 'Closed', fetchedAt: now };
    },
    marketStatus: async (now: number) => ({ state, label: state, opensAt: null, closesAt: null, fetchedAt: now }),
  };
  return { n: n as unknown as NasdaqClient, calls };
}

/** CNBC: ANT's after-hours quote; a day's 30-minute bars for every share (to `until`); `down`: neither answers. */
function fakeCnbc(day = '2026-11-20') {
  const calls = { quotes: [] as string[][], bars: [] as string[] };
  const state = { down: false, until: Infinity, ext: { type: 'POST_MKT', last: '87.80', change: '-1.11', change_pct: '-1.25%' } as Record<string, string> };
  const c = {
    quotes: async (symbols: string[]) => {
      calls.quotes.push(symbols);
      if (state.down) throw new MarketError('EXCHANGE_ERROR', 'CNBC: HTTP 503');
      return parseCnbcQuotes({
        FormattedQuoteResult: {
          FormattedQuote: symbols.map((symbol) =>
            symbol === 'ZZZZQ' ? { symbol, code: 1 } : { symbol, code: 0, name: symbol, last: '88.91', change: '-8.26', change_pct: '-8.50%', curmktstatus: 'POST_MKT', ExtendedMktQuote: state.ext },
          ),
        },
      });
    },
    bars: async (symbol: string, interval: string, from: string, to: string, extended: boolean) => {
      calls.bars.push(`${symbol} ${interval} ${from} ${to} ${extended}`);
      if (state.down) throw new MarketError('EXCHANGE_ERROR', 'CNBC: HTTP 503');
      return halfHours(day).filter((b) => b.t <= state.until);
    },
  };
  return { c: c as unknown as CnbcClient, calls, state };
}

/**
 * FD-CNBCBARS: CNBC with ANT's 1-minute bars of 20 Nov from 04:00, each published 15 s after its minute ends (priced by
 * its minute: 12:05 → 72.5, volume 10), whatever the interval asked; its quote in the session at `price`.
 */
function minuteCnbc(now: () => number) {
  const calls = { bars: [] as string[] };
  const state = { down: false, price: 72 };
  const c = {
    quotes: async (symbols: string[]) => {
      if (state.down) throw new MarketError('EXCHANGE_ERROR', 'CNBC: HTTP 503');
      return parseCnbcQuotes({ FormattedQuoteResult: { FormattedQuote: symbols.map((symbol) => ({ symbol, code: 0, name: symbol, last: String(state.price), change: '0', change_pct: '0%', curmktstatus: 'REG_MKT' })) } });
    },
    bars: async (symbol: string, interval: string, from: string, to: string, extended: boolean, fresh: boolean) => {
      calls.bars.push(`${symbol} ${interval} ${from} ${to} ${extended} ${fresh}`);
      if (state.down) throw new MarketError('EXCHANGE_ERROR', 'CNBC: HTTP 503');
      const out: Candle[] = [];
      for (let m = 4 * 60; m < 20 * 60; m++) {
        const t = at('2026-11-20', Math.floor(m / 60), m % 60);
        if (t + 75_000 > now()) break;
        out.push(bar(t, m / 10, m / 10, m / 10, m / 10, 10));
      }
      return out;
    },
  };
  return { c: c as unknown as CnbcClient, calls, state };
}

/** Twelve Data's hourly candles of the session of 20 Nov 2026 (09:30 … 15:30). */
const tdHours = () =>
  serve((u) =>
    u.pathname === '/time_series'
      ? { body: { meta: { exchange: 'NASDAQ', exchange_timezone: NY }, values: [9, 10, 11, 12, 13, 14, 15].map((h) => ({ datetime: `2026-11-20 ${String(h).padStart(2, '0')}:30:00`, open: '88', high: '89', low: '87', close: '88.5', volume: '1' })), status: 'ok' } }
      : undefined,
  );

describe('FD-EXTHOURS: StockData', () => {
  it('quotes from CNBC in one request (a share class with a dot); Nasdaq only for what CNBC does not know', async () => {
    const nq = fakeNasdaq('closed');
    const cn = fakeCnbc();
    const s = new StockData({ key: async () => null, nasdaq: nq.n, cnbc: cn.c, now: () => Date.parse('2026-11-21T18:30:00Z') });
    const [a, b, z] = await s.quoteMany(['ANT', 'BRK-B', 'ZZZZQ']);
    expect(cn.calls.quotes).toEqual([['ANT', 'BRK.B', 'ZZZZQ']]);
    expect(a).toMatchObject({ symbol: 'ANT', last: 87.8, changePct: -1.25, session: 'post', status: 'Market Closed' });
    expect(b).toMatchObject({ symbol: 'BRK-B', last: 87.8 });
    expect(z).toMatchObject({ symbol: 'ZZZZQ', last: 97.17 });
    expect(nq.calls.quote).toBe(1);
  });

  it("CNBC down: its last quote of the share while recent, not Nasdaq's (a day late); nothing yet: Nasdaq's", async () => {
    let now = Date.parse('2026-11-20T22:00:00Z');
    const nq = fakeNasdaq('after');
    const cn = fakeCnbc();
    const s = new StockData({ key: async () => null, nasdaq: nq.n, cnbc: cn.c, now: () => now });
    expect((await s.quote('ANT')).last).toBe(87.8);
    cn.state.down = true;
    now += 2 * 60_000;
    expect((await s.quote('ANT')).last).toBe(87.8);
    expect((await s.quote('NVDA')).last).toBe(97.17);
    expect(nq.calls.quote).toBe(1);
    // Kept 15 minutes at most: then Nasdaq's (a bot never trades on an old price while Nasdaq answers).
    now += 15 * 60_000;
    expect((await s.quote('ANT')).last).toBe(97.17);
  });

  it("FD-CNBCBARS: a share's hourly chart on Saturday, all CNBC's: Friday's pre-market, session and after-hours (no volume), the last at 19:00", async () => {
    let now = Date.parse('2026-11-21T18:30:00Z');
    const cn = fakeCnbc();
    const s = new StockData({ key: async () => 'a'.repeat(32), nasdaq: fakeNasdaq('closed').n, cnbc: cn.c, now: () => now });
    const r = await s.candles('ANT', '1h', 100, 1, true);
    expect(r.exchange).toBe('cnbc');
    expect(r.candles.map((c) => hhmm(c.t))).toEqual(['04:00', '05:00', '06:00', '07:00', '08:00', '09:00', '09:30', '10:30', '11:30', '12:30', '13:30', '14:30', '15:30', '16:00', '17:00', '18:00', '19:00']);
    // 09:30–10:30: CNBC's 09:30 and 10:00 bars; 09:00–09:30: the pre-market's last; the after-hours count no volume.
    expect(r.candles[6]).toMatchObject({ o: 9.5, h: 10, l: 9.5, c: 10, v: 2 });
    expect(r.candles[5]).toMatchObject({ o: 9, c: 9, v: 1 });
    expect(r.candles[13]).toMatchObject({ o: 16, c: 16.5, v: 0 });
    expect(r.lastClosedIndex).toBe(16);
    expect(r.notice).toBeUndefined();
    // Saturday's minutes (none) and the days before from the 30-minute bars; while closed, kept 15 minutes.
    expect(cn.calls.bars.map((c) => c.split(' ').slice(0, 2).join(' '))).toEqual(['ANT 1M', 'ANT 30M']);
    now += 5 * 60_000;
    await s.candles('ANT', '30m', 100, 1, true);
    expect(cn.calls.bars).toHaveLength(2);
  });

  it('in the after-hours the chart\'s candle forming follows the live price, and the session\'s last candle (15:30–16:00) counts as closed', async () => {
    const now = Date.parse('2026-11-20T21:40:00Z'); // 16:40 in New York
    const cn = fakeCnbc();
    cn.state.ext = { type: 'POST_MKT', last: '87.10', change: '-1.81', change_pct: '-2.04%' };
    cn.state.until = now;
    const s = new StockData({ key: async () => 'a'.repeat(32), nasdaq: fakeNasdaq('after').n, cnbc: cn.c, now: () => now });
    tdHours();
    const chart = await s.candles('ANT', '1h', 100, 1, true);
    expect(chart.candles.at(-1)).toMatchObject({ t: at('2026-11-20', 16), o: 16, c: 87.1, l: 16 });
    expect(hhmm(chart.candles[chart.lastClosedIndex]!.t)).toBe('15:30');
    // A bot's read: CNBC's bars only (no candle from the price).
    const bot = await s.candles('ANT', '1h', 100, 1, false, 'bot');
    expect(bot.candles.at(-1)).toMatchObject({ t: at('2026-11-20', 16), o: 16, c: 16.5 });
  });

  it("FD-CNBCBARS: a 1-minute chart in the session: CNBC's bars, the minutes it has not published from the live price, closed once CNBC has them", async () => {
    let now = at('2026-11-20', 12, 10) + 20_000;
    const cn = minuteCnbc(() => now);
    cn.state.price = 73.5;
    const s = new StockData({ key: async () => 'a'.repeat(32), nasdaq: fakeNasdaq('open').n, cnbc: cn.c, now: () => now });
    const tail = (r: { candles: Candle[] }) => r.candles.slice(-3).map((c) => [hhmm(c.t), c.o, c.h, c.l, c.c, c.v]);
    let r = await s.candles('ANT', '1m', 100, 1, true);
    expect(r.exchange).toBe('cnbc');
    // CNBC's to 12:09 (12:10 comes at 12:11:15); 12:10 from the price, opened at 12:09's close, no volume yet.
    expect(tail(r)).toEqual([
      ['12:08', 72.8, 72.8, 72.8, 72.8, 10],
      ['12:09', 72.9, 72.9, 72.9, 72.9, 10],
      ['12:10', 72.9, 73.5, 72.9, 73.5, 0],
    ]);
    expect(hhmm(r.candles[r.lastClosedIndex]!.t)).toBe('12:09');
    // Read past CNBC's cache (`fresh`), from enough days back for 100 candles.
    expect(cn.calls.bars).toEqual(['ANT 1M 2026-11-15 2026-11-20 true true']);
    // 5 s later, lower: the minute running goes down with it; the bars kept (a chart's: 10 s).
    now += 5_000;
    cn.state.price = 72.4;
    r = await s.candles('ANT', '1m', 100, 1, true);
    expect(tail(r).at(-1)).toEqual(['12:10', 72.9, 73.5, 72.4, 72.4, 0]);
    expect(cn.calls.bars).toHaveLength(1);
    // 12:11:10: CNBC has not published 12:10: it stays the price's, not closed; 12:11 opens at its close.
    now = at('2026-11-20', 12, 11) + 10_000;
    cn.state.price = 72.6;
    r = await s.candles('ANT', '1m', 100, 1, true);
    expect(cn.calls.bars).toHaveLength(2);
    expect(tail(r)).toEqual([
      ['12:09', 72.9, 72.9, 72.9, 72.9, 10],
      ['12:10', 72.9, 73.5, 72.4, 72.4, 0],
      ['12:11', 72.4, 72.6, 72.4, 72.6, 0],
    ]);
    expect(hhmm(r.candles[r.lastClosedIndex]!.t)).toBe('12:09');
    // 12:11:20: CNBC's 12:10 takes the price's place, closed.
    now += 10_000;
    r = await s.candles('ANT', '1m', 100, 1, true);
    expect(tail(r).slice(1)).toEqual([
      ['12:10', 73, 73, 73, 73, 10],
      ['12:11', 72.4, 72.6, 72.4, 72.6, 0],
    ]);
    expect(hhmm(r.candles[r.lastClosedIndex]!.t)).toBe('12:10');
    // A bot's read: CNBC's bars only, the last closed.
    const bot = await s.candles('ANT', '1m', 100, 1, false, 'bot');
    expect(hhmm(bot.candles.at(-1)!.t)).toBe('12:10');
    expect(bot.lastClosedIndex).toBe(bot.candles.length - 1);
    // 5m: today's from the minutes (12:05–12:10: five bars, their volumes added), closed when CNBC has 12:09.
    const five = await s.candles('ANT', '5m', 100, 1, true);
    expect(five.candles.find((c) => hhmm(c.t) === '12:05')).toMatchObject({ o: 72.5, h: 72.9, l: 72.5, c: 72.9, v: 50 });
    expect(hhmm(five.candles[five.lastClosedIndex]!.t)).toBe('12:05');
    // CNBC down: Twelve Data's (the user's key); Twelve Data refusing too: CNBC's read before, with a note.
    cn.state.down = true;
    now += 31_000;
    serve((u) => (u.pathname === '/time_series' ? { status: 500, body: { status: 'error', code: 500, message: 'down' } } : undefined));
    const kept = await s.candles('ANT', '1m', 100, 1, true);
    expect(kept.exchange).toBe('cnbc');
    expect(kept.notice).toBe('CNBC nu răspunde: lumânările noi lipsesc.');
    serve((u) =>
      u.pathname === '/time_series'
        ? { body: { meta: { exchange: 'NASDAQ', exchange_timezone: NY }, values: [{ datetime: '2026-11-20 12:10:00', open: '88', high: '89', low: '87', close: '88.5', volume: '7' }], status: 'ok' } }
        : undefined,
    );
    const td = await s.candles('ANT', '1m', 100, 1, true);
    expect(td.exchange).toBe('twelvedata');
    expect(td.candles.find((c) => hhmm(c.t) === '12:10')).toMatchObject({ o: 88, c: 88.5 });
  });

  it('CNBC down with nothing read: the session only, and a note', async () => {
    const cn = fakeCnbc();
    cn.state.down = true;
    const s = new StockData({ key: async () => 'a'.repeat(32), nasdaq: fakeNasdaq('closed').n, cnbc: cn.c, now: () => Date.parse('2026-11-21T18:30:00Z') });
    tdHours();
    const r = await s.candles('ANT', '1h', 100, 1, true);
    expect(r.candles).toHaveLength(7);
    expect(r.notice).toBe('CNBC nu răspunde: lipsesc orele extinse.');
  });
});

describe('FD-EXTHOURS: the bots and Paper Trading', () => {
  const deps = (state: MarketStatus['state']): QuoteDeps =>
    ({
      market: null,
      source: null,
      stocks: { confirmedStatus: async () => ({ state }), quote: async () => ({ last: 87.8 }) },
    }) as unknown as QuoteDeps;

  it('a share trades in the pre-market and the after-hours too; at night, on a weekend, or with the state unknown, not', async () => {
    expect(await readQuote(deps('pre'), 1, 'stock', 'ANT', true)).toEqual({ price: 87.8, lastTrade: false });
    expect(await readQuote(deps('after'), 1, 'stock', 'ANT', true)).toEqual({ price: 87.8, lastTrade: false });
    expect(await readQuote(deps('closed'), 1, 'stock', 'ANT', true)).toBe('closed');
    const unknown = { ...deps('open'), stocks: { confirmedStatus: async () => null, quote: async () => ({ last: 1 }) } } as unknown as QuoteDeps;
    expect(await readQuote(unknown, 1, 'stock', 'ANT', true)).toBe('closed');
    // Without `open` (eToro's fallback, a trade's price): the live price at any hour.
    expect(await readQuote(deps('closed'), 1, 'stock', 'ANT', false)).toEqual({ price: 87.8, lastTrade: false });
  });
});

describe('FD-VWAPSIG: a share’s sessions from CNBC’s 1-minute bars', () => {
  it('the NYSE’s early closes: the day after Thanksgiving, 24 Dec and 3 Jul from Monday to Thursday', () => {
    expect(earlyCloseDay('2026-11-27')).toBe(true);
    expect(earlyCloseDay('2026-11-26')).toBe(false);
    expect(earlyCloseDay('2027-11-26')).toBe(true);
    expect(earlyCloseDay('2026-12-24')).toBe(true);
    expect(earlyCloseDay('2027-12-24')).toBe(false); // a Friday: the holiday observed for Saturday's Christmas
    expect(earlyCloseDay('2025-12-24')).toBe(true);
    expect(earlyCloseDay('2026-07-03')).toBe(false); // a Friday: the Independence Day holiday observed
    expect(earlyCloseDay('2028-07-03')).toBe(true);
    expect(earlyCloseDay('2026-12-02')).toBe(false);
  });
});

describe('FIX-VWAPFRESH: the VWAP signals\' bars, past CNBC\'s cache', () => {
  it('read with an address of its own while the market trades (not while it is closed); a read a minute behind keeps the minute already seen', async () => {
    const asked: boolean[] = [];
    let until = Date.parse('2026-11-30T17:10:00Z'); // 12:10 New York
    const day = Array.from({ length: 16 * 60 }, (_, m) => ({ t: Date.parse('2026-11-30T09:00:00Z') + m * 60_000, o: 10, h: 10, l: 10, c: 10, v: 1 }));
    const cnbc = { bars: async (_s: string, _i: string, _f: string, _t: string, _e: boolean, fresh: boolean) => (asked.push(fresh), day.filter((b) => b.t < until)) } as unknown as CnbcClient;
    let now = until + 20_000;
    let state: MarketStatus['state'] = 'open';
    const nq = { quote: async () => ({}), marketStatus: async (t: number) => ({ state, label: state, opensAt: null, closesAt: null, fetchedAt: t }) } as unknown as NasdaqClient;
    const s = new StockData({ key: async () => null, nasdaq: nq, cnbc, now: () => now });
    const last = async () => nyClock((await s.sessionBars('ANT', '1m')).candles.at(-1)!.t).min;
    expect(await last()).toBe(12 * 60 + 9);
    // 50 s later the answer is a minute behind (12:08 the last): 12:09 stays.
    until -= 60_000;
    now += 51_000;
    expect(await last()).toBe(12 * 60 + 9);
    expect(asked).toEqual([true, true]);
    // Closed: CNBC's cache will do.
    state = 'closed';
    now += 20 * 60_000;
    await s.sessionBars('ANT', '1m');
    expect(asked.at(-1)).toBe(false);
    // FD-VWAP235: closed by Nasdaq's state, but a 23/5 night (Monday 7 Dec, 22:00 New York): past the cache.
    now = Date.parse('2026-12-08T03:00:00Z');
    await s.sessionBars('ANT', '1m');
    expect(asked.at(-1)).toBe(true);
  });

  it('FD-VWAP235: the 23/5 nights, 21:00 – 04:00 New York from Sunday’s to Friday’s morning', () => {
    const ny = (d: number, h: number, m = 0) => Date.UTC(2026, 11, d, h + 5, m);
    expect([ny(6, 20, 59), ny(6, 21), ny(7, 3, 59), ny(7, 4), ny(7, 20, 30), ny(10, 23), ny(11, 3), ny(11, 21), ny(12, 2)].map(in235Night)).toEqual([false, true, true, false, false, true, true, false, false]);
  });
});

describe('FD-VWAPSIG: StockData.sessionBars', () => {
  /** Every minute from 04:00 to 20:00 New York on the days given (EST: +5 h), volume 1 in the session, 1e6 outside. */
  function extendedDays(days: string[]): Candle[] {
    const out: Candle[] = [];
    for (const d of days) {
      const start = Date.parse(`${d}T09:00:00Z`);
      for (let m = 0; m < 16 * 60; m++) {
        const min = 4 * 60 + m;
        const inside = min >= 9 * 60 + 30 && min < 16 * 60;
        out.push({ t: start + m * 60_000, o: 10, h: 10.1, l: 9.9, c: 10, v: inside ? 1 : 1e6 });
      }
    }
    return out;
  }

  it('FD-VWAP235: the last two 23/5 days whole, as the chart’s candles: the after-hours without volume (13:00 on an early close, by the rules for a past day), the pre-market with it', async () => {
    const asked: string[] = [];
    const bars = extendedDays(['2026-11-25', '2026-11-27', '2026-11-30']);
    const cnbc = { bars: async (sym: string, interval: string) => (asked.push(`${sym}:${interval}`), bars) } as unknown as CnbcClient;
    let now = Date.parse('2026-11-30T16:00:00Z'); // Monday 11:00 New York
    const s = new StockData({ key: async () => null, nasdaq: fakeNasdaq('open').n, cnbc, now: () => now });
    const r = await s.sessionBars('BRK-B', '1m');
    expect(asked).toEqual(['BRK.B:1M']);
    const days = [...new Set(r.candles.map((c) => nyClock(c.t).day))];
    expect(days).toEqual(['2026-11-27', '2026-11-30']);
    // Friday after Thanksgiving: 04:00–20:00, all of it; its after-hours from the early close (13:00) without volume.
    const fri = r.candles.filter((c) => nyClock(c.t).day === '2026-11-27');
    expect(fri.length).toBe(16 * 60);
    expect(nyClock(fri[0]!.t).min).toBe(4 * 60);
    const volumeOf = (c: Candle) => {
      const { day, min } = nyClock(c.t);
      if (min < 9 * 60 + 30) return 1e6;
      return min < (day === '2026-11-27' ? 13 * 60 : 16 * 60) ? 1 : 0;
    };
    expect(r.candles.every((c) => c.v === volumeOf(c))).toBe(true);
    // Kept under a minute for everyone: no new read.
    now += 30_000;
    await s.sessionBars('BRK-B', '5m');
    expect(asked).toEqual(['BRK.B:1M']);
    now += 30_000;
    const five = await s.sessionBars('BRK-B', '5m');
    expect(asked).toEqual(['BRK.B:1M', 'BRK.B:1M']);
    expect(nyClock(five.candles[0]!.t).min).toBe(4 * 60);
    expect(five.candles[0]!.v).toBe(5e6);
    // The session's first 5-minute candle at the open; a candle cut by its part's end (the chart's `candleEnd`).
    const open = five.candles.find((c) => nyClock(c.t).min >= 9 * 60 + 30)!;
    expect(nyClock(open.t).min).toBe(9 * 60 + 30);
    expect(open.v).toBe(5);
    expect(nyClock(five.end(Date.parse('2026-11-30T14:25:00Z'))).min).toBe(9 * 60 + 30);
    expect(nyClock(five.end(Date.parse('2026-11-27T17:55:00Z'))).min).toBe(13 * 60);
    expect(five.end(Date.parse('2026-11-30T15:00:00Z'))).toBe(Date.parse('2026-11-30T15:05:00Z'));
  });

  it('FD-VWAP235: the night (from 21:00 New York) is the next day’s, with its volume: Sunday’s night opens Monday', async () => {
    const night = (fromUtc: string) => Array.from({ length: 60 }, (_, m) => ({ t: Date.parse(fromUtc) + m * 60_000, o: 10, h: 10.1, l: 9.9, c: 10, v: 7 }));
    const bars = [...extendedDays(['2026-12-04']), ...night('2026-12-07T02:00:00Z'), ...extendedDays(['2026-12-07']), ...night('2026-12-08T02:00:00Z')].sort((a, b) => a.t - b.t);
    const cnbc = { bars: async () => bars } as unknown as CnbcClient;
    const s = new StockData({ key: async () => null, nasdaq: fakeNasdaq('open').n, cnbc, now: () => Date.parse('2026-12-08T03:00:00Z') }); // Monday 22:00 New York
    const r = await s.sessionBars('BRK-B', '1m');
    // Monday's day (Sunday 21:00 on) and Tuesday's (Monday 21:00 on); Friday's dropped.
    expect(r.candles.length).toBe(60 + 16 * 60 + 60);
    expect(r.candles[0]).toMatchObject({ t: Date.parse('2026-12-07T02:00:00Z'), v: 7 });
    expect(r.candles.at(-1)).toMatchObject({ t: Date.parse('2026-12-08T02:59:00Z'), v: 7 });
  });
});
