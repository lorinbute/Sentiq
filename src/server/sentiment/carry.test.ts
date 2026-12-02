// FIX-CARRY (the user: „nu există macro scor”, after „ziua de astăzi trăiește în umbra zilei de ieri” and „nu contează
// dacă avem știri sau nu”): each news side starts the day where the day before left it.
import { describe, expect, it } from 'vitest';
import { addDays, dayBounds, dayKey } from '../../shared/time.ts';
import { testDb } from '../test/db.ts';
import { SecretBox } from '../secrets/crypto.ts';
import { SettingsService } from '../settings.ts';
import { computeIndex, DEFAULT_INDEX_PARAMS, effects, explainIndex, intradaySeries, newsSide, toIndex, valueOfShrunk, type IndexItem, type IndexPrior } from './daily-index.ts';
import { DailySentimentService } from './daily.ts';
import { marketAt, sessionsOf, type MarketTape } from './market-move.ts';
import type { Candle } from '../../shared/indicator/slingshot.ts';

const P = DEFAULT_INDEX_PARAMS;
const H = 3_600_000;
const DAY = '2026-11-21';
const window = dayBounds(DAY, 'UTC');
const asOf = window.start + 20 * H;
const r1 = (v: number) => Math.round(v * 10) / 10;

let seq = 0;
function item(over: Partial<IndexItem> = {}): IndexItem {
  seq++;
  return {
    id: `c${seq}`,
    title: `t${seq}`,
    url: null,
    sourceId: `s${seq % 5}`,
    sourceName: `S${seq % 5}`,
    sourceWeight: 1,
    category: 'macro',
    publishedAt: asOf - 2 * H,
    relevance: 1,
    impact: 1,
    flags: [],
    clusterId: `k${seq}`,
    sentiment: -0.5,
    ...over,
  };
}

/** A day before with the macro news at −0,4 (21,8 on the scale), the day at −0,3, the stocks at +0,2. */
const PRIOR: IndexPrior = { day: -0.3, parts: { macro: -0.4, stocks: 0.2, crypto: -0.6, geopolitics: 0.1 } };

describe('FIX-CARRY: the news start where the day before left them', () => {
  const some = [...Array.from({ length: 3 }, () => item()), ...Array.from({ length: 30 }, () => item({ category: 'stocks', sentiment: 0.1 }))];

  it('without a day before: as before, to the last digit (pulled towards neutral)', () => {
    const a = computeIndex(some, window, asOf, P, null);
    const b = computeIndex(some, window, asOf, P, null, null);
    expect(b).toEqual(a);
    expect(b.breakdown.macro.index).toBe(toIndex(b.breakdown.macro.raw, b.breakdown.macro.weight, P));
    expect(b.breakdown.macro.prior).toBeUndefined();
    expect(b.prior).toBeNull();
    // An empty part, with nothing before it: neutral, "—" on the card.
    expect(b.breakdown.geopolitics).toMatchObject({ index: 50, count: 0, carry: 0 });
  });

  it('no news today: every part and the day are the day before’s, exactly', () => {
    const r = computeIndex([], window, asOf, P, null, PRIOR);
    expect(r.index).toBe(r1(valueOfShrunk(-0.3, P)));
    expect(r.prior).toBe(r1(valueOfShrunk(-0.3, P)));
    expect(r.carry).toBe(-0.3);
    for (const c of ['macro', 'stocks', 'crypto', 'geopolitics'] as const) {
      const v = PRIOR.parts[c] as number;
      expect(r.breakdown[c]).toMatchObject({ index: r1(valueOfShrunk(v, P)), prior: r1(valueOfShrunk(v, P)), carry: v, count: 0 });
    }
    // As the user's day: macro 21,8 the day before, no macro news yet: 21,8, not "—".
    expect(r.breakdown.macro.index).toBe(21.8);
  });

  it('few news are pulled towards the day before’s, many hardly (the same K as towards neutral)', () => {
    const r = computeIndex(some, window, asOf, P, null, PRIOR);
    const m = r.breakdown.macro;
    expect(m.carry).toBeCloseTo((m.raw * m.weight + -0.4 * P.shrinkK) / (m.weight + P.shrinkK), 12);
    expect(m.index).toBe(r1(valueOfShrunk(m.carry as number, P)));
    // Three news at −0,5: between the day before's −0,4 and their own −0,5.
    expect(m.carry as number).toBeLessThan(-0.4);
    expect(m.carry as number).toBeGreaterThan(-0.5);
    // A hundred news: today's.
    const many = Array.from({ length: 100 }, () => item({ sentiment: 0.5, publishedAt: asOf - 0.5 * H }));
    const busy = computeIndex(many, window, asOf, P, null, PRIOR).breakdown.macro;
    expect(busy.carry as number).toBeGreaterThan(0.45);
    // The day too, from the day before's −0,3.
    expect(r.carry).toBeCloseTo(newsSide({ raw: r.raw, weight: r.weight }, P, -0.3), 12);
  });

  it('day after day: a part without news keeps the value it ended with', () => {
    const end = computeIndex(some, window, window.end, P, null, PRIOR);
    const next = dayBounds(addDays(DAY, 1), 'UTC');
    const prior: IndexPrior = { day: end.carry, parts: Object.fromEntries((['crypto', 'macro', 'geopolitics', 'stocks'] as const).map((c) => [c, end.breakdown[c].carry as number])) };
    const r = computeIndex([], next, next.start + 4 * H, P, null, prior);
    expect(r.breakdown.macro.index).toBe(end.breakdown.macro.index);
    expect(r.breakdown.stocks.index).toBe(end.breakdown.stocks.index);
    expect(r.index).toBe(r1(valueOfShrunk(end.carry, P)));
    // Its first news hardly moves it (no jump at midnight).
    const first = computeIndex([item({ publishedAt: next.start + 3 * H, sentiment: 0.9, impact: 0.3 })], next, next.start + 4 * H, P, null, prior);
    expect(Math.abs(first.breakdown.macro.index - end.breakdown.macro.index)).toBeLessThan(5);
  });

  it('a market’s reaction is not pulled: without news the part is still the reaction alone; its news side carries on', () => {
    const daily = (n: number, last: number): Candle[] => {
      let c = 100;
      return Array.from({ length: n }, (_, i) => {
        const t = Date.UTC(2026, 7, 1) + i * 86_400_000;
        const o = c;
        c *= 1 + (i === n - 1 ? last : i % 2 ? 0.0051 : -0.005);
        return { t, o, h: Math.max(o, c), l: Math.min(o, c), c, v: 0 };
      });
    };
    const bars = daily(113, -0.03);
    const tape: MarketTape = { series: [{ id: '^SPX', name: 'S&P 500', sessions: sessionsOf(bars), bars: [] }] };
    const t = (bars.at(-1) as Candle).t + 20 * H;
    const w = { start: (bars.at(-1) as Candle).t, end: (bars.at(-1) as Candle).t + 24 * H };
    expect(marketAt(tape, t, P)).not.toBeNull();
    const a = computeIndex([], w, t, P, tape, PRIOR);
    const b = computeIndex([], w, t, P, tape, null);
    expect(a.breakdown.stocks.index).toBe(b.breakdown.stocks.index);
    expect(a.breakdown.stocks).toMatchObject({ market: true, count: 0, carry: 0.2 });
    // The other parts the day before's.
    expect(a.breakdown.macro.index).toBe(21.8);
  });

  it('"Cum s-a calculat?", the items’ effects and the hours: the same numbers', () => {
    const r = computeIndex(some, window, asOf, P, null, PRIOR);
    const e = explainIndex(some, window, asOf, P, null, PRIOR);
    expect(e.total.index).toBe(r.index);
    expect(e.news).toMatchObject({ prior: -0.3 });
    expect(e.news.shrunk).toBeCloseTo(newsSide({ raw: e.news.raw, weight: e.news.weight }, P, -0.3), 12);
    expect(e.breakdown).toEqual(r.breakdown);
    const id = (some[0] as IndexItem).id;
    const m = effects(some, window, asOf, [id], P, null, PRIOR).get(id);
    expect((m?.without ?? 0) + (m?.effect ?? 0)).toBeCloseTo(e.total.value, 9);
    const hours = intradaySeries(some, window, asOf, P, null, PRIOR);
    expect(hours[0]).toMatchObject({ t: window.start, index: r1(valueOfShrunk(-0.3, P)) });
    expect(hours.at(-1)?.index).toBe(r.index);
  });
});

describe('FIX-CARRY in the service: the day before’s snapshot', () => {
  async function setup() {
    const db = await testDb();
    const settings = new SettingsService(db, new SecretBox(Buffer.alloc(32, 5)));
    await settings.updateFor(1, true, { timezone: 'UTC' });
    await db.run("INSERT INTO sources(id, name, url, category, builtin) VALUES ('s1', 'Source 1', 'https://s1.example/rss', 'macro', 0)");
    const now = Date.now();
    const today = dayKey(now, 'UTC');
    const news = async (id: string, day: string, category: string, sentiment: number) => {
      const t = dayBounds(day, 'UTC').start + 10 * H;
      await db.run(
        `INSERT INTO news(id, source_id, title, published_at, fetched_at, category, relevance, impact, cluster_id, sentiment, sentiment_label, sentiment_engine)
         VALUES (?, 's1', ?, ?, ?, ?, 1, 1, ?, ?, 'negative', 'local')`,
        [id, id, t, t, category, id, sentiment],
      );
    };
    return { db, settings, now, today, news, daily: new DailySentimentService(db, settings) };
  }

  it('a part without news is the last day’s; the days rebuilt in order, the carry kept', async () => {
    const { db, now, today, news, daily } = await setup();
    const d3 = addDays(today, -3);
    const d2 = addDays(today, -2);
    const d1 = addDays(today, -1);
    for (let i = 0; i < 4; i++) await news(`m${i}`, d3, 'macro', -0.6);
    await news('s0', d2, 'stocks', 0.4);
    // d1: no news at all (not saved); today: none.
    await daily.refreshZone('UTC', now);
    const row = async (day: string) => db.get<{ value: number; carry: number | null; breakdown: string }>("SELECT value, carry, breakdown FROM daily_sentiment WHERE tz = 'UTC' AND day = ?", [day]);
    const first = await row(d3);
    const macro3 = JSON.parse(first?.breakdown ?? '{}').macro;
    expect(macro3.count).toBe(4);
    expect(typeof first?.carry).toBe('number');
    // d2: only a stock news; its macro is d3's, and says so.
    const second = JSON.parse((await row(d2))?.breakdown ?? '{}');
    expect(second.macro).toMatchObject({ count: 0, index: macro3.index, prior: macro3.index });
    expect(await row(d1)).toBeUndefined();
    // Today, after a day with nothing: from d2 (the last snapshot).
    const t = await daily.today('UTC', now);
    expect(t.breakdown.macro).toMatchObject({ count: 0, index: macro3.index });
    expect(t.breakdown.stocks.index).toBe(second.stocks.index);
    expect(t.prior).not.toBeNull();
    expect(t.intraday[0]?.index).toBe(t.index);
    // Rebuilt (a new INDEX_VERSION): the same values, day by day in order.
    await daily.recomputeHistory(now);
    expect(JSON.parse((await row(d2))?.breakdown ?? '{}').macro.index).toBe(macro3.index);
  });

  it('a user’s own index without a snapshot of their own starts from the common one', async () => {
    const { db, now, today, news, daily } = await setup();
    await news('m0', addDays(today, -1), 'macro', -0.7);
    await daily.refreshZone('UTC', now);
    const common = await daily.priorOf(today, 'UTC', null);
    expect(common?.parts.macro).toBeLessThan(0);
    expect(await daily.priorOf(today, 'UTC', 1)).toEqual(common);
    // Theirs, once there: theirs.
    await db.run(
      "INSERT INTO ai_daily_sentiment(user_id, day, tz, value, raw, confidence, counts, breakdown, drivers, computed_at, final, carry) VALUES (1, ?, 'UTC', 60, 0, 'low', '{}', ?, '{}', 0, 1, 0.25)",
      [addDays(today, -1), JSON.stringify({ macro: { index: 60, raw: 0.3, weight: 1, count: 1, carry: 0.25 } })],
    );
    expect(await daily.priorOf(today, 'UTC', 1)).toEqual({ day: 0.25, parts: { macro: 0.25 } });
    // A snapshot from before FIX-CARRY: neutral.
    await db.run("UPDATE ai_daily_sentiment SET carry = NULL, breakdown = N'{\"macro\":{\"index\":60}}' WHERE user_id = 1");
    expect(await daily.priorOf(today, 'UTC', 1)).toBeNull();
  });
});
