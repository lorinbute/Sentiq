// Sentiq.iOS TD-V4-S2 §8: the engine the app runs in JavaScriptCore, called as the app calls it (JSON in, JSON out):
// its answers, no TP/SL table (FD-VWAPCARD), the premium form's save, the trades' lines and the coin sound's watch
// (FD-TRADESOUND).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { call } from './core.ts';

type Answer<T = unknown> = { ok: boolean; value?: T; error?: string };
const ask = <T = unknown>(name: string, args?: unknown): Answer<T> => JSON.parse(call(name, args === undefined ? '' : JSON.stringify(args))) as Answer<T>;

const raw = JSON.parse(readFileSync(new URL('../shared/indicator/__fixtures__/btc-usdt-1h.json', import.meta.url), 'utf8')) as number[][];
const candles = raw.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }));

function compute(indicator: unknown, bars = candles) {
  const last = bars.at(-1)?.t ?? 0;
  return ask<{ n: number; slingshot: { table?: unknown[]; fast: (number | null)[] } | null }>('compute', {
    key: 'crypto|kucoin|BTC/USDT|1h',
    candles: bars,
    htf: null,
    info: { kind: 'crypto', exchange: 'kucoin', symbol: 'BTC/USDT', tf: '1h', precision: 1 },
    chartTfSec: 3600,
    msTfSec: 3600,
    nowMs: last + 30 * 60_000,
    indicator,
    lma: {},
    chartStyle: {},
    studies: [],
    premium: { slingshot: 'shown', lma: 'off' },
    env: { chartLimit: 1500, chartTfs: null, stockTfs: null },
    extra: {},
    visibleRange: null,
    digits: 1,
  });
}

describe('the iOS chart engine', () => {
  it('answers as the app reads it: ok with a value, or the error; an unknown call is an error', () => {
    expect(ask('version')).toEqual({ ok: true, value: { engine: 1 } });
    const nope = ask('nope');
    expect(nope.ok).toBe(false);
    expect(nope.error).toMatch(/unknown call/);
    expect(ask<{ timeframes: unknown[] }>('catalog').value?.timeframes.length).toBeGreaterThan(5);
  });

  it('writes NaN as null; FD-VWAPCARD: no TP/SL table, a setting saved with Show TP/SL Table read without it', () => {
    const all = compute({});
    expect(all.ok).toBe(true);
    expect(all.value?.n).toBe(candles.length);
    // The EMAs' warm-up: null, never NaN (JSON has none).
    expect(all.value?.slingshot?.fast[0]).toBeNull();
    expect(all.value?.slingshot && 'table' in all.value.slingshot).toBe(false);
    const saved = compute({ showTable: true });
    expect(saved.ok).toBe(true);
    expect(saved.value?.slingshot && 'table' in saved.value.slingshot).toBe(false);
  });

  it("the premium form: the switch set, saved as the indicator's settings", () => {
    const opened = ask<{ id: number; form: unknown }>('form', { op: 'open', target: 'slingshot', settings: { indicator: {} } });
    const id = opened.value?.id ?? 0;
    expect(id).toBeGreaterThan(0);
    expect(JSON.stringify(opened.value?.form)).not.toContain('showTable');
    ask('form', { op: 'set', id, key: 'p:showLines', value: false });
    const saved = ask<{ patch?: { indicator?: { showLines?: boolean } } }>('form', { op: 'save', id });
    expect(saved.value?.patch?.indicator?.showLines).toBe(false);
    expect(ask<{ form: unknown }>('form', { op: 'close', id }).value?.form).toBeNull();
  });

  it('FD-LAYOUTPROFILES: the screen as a profile (its shown charts, indicators as the server keeps them); „modificat” as on the site', () => {
    const common = { charts: { showLma: false }, studies: [] };
    const screen = { id: '2-1', cells: [{ symbol: 'BTC/USDT', tf: '1h' }, { symbol: 'ETH/USDT', tf: '5m', own: { charts: { showPositions: false }, studies: [] } }, { symbol: 'SOL/USDT', tf: '1d' }], active: 1 };
    const p = ask<{ id: string; cells: { symbol: string; own: { charts: { lmaPane: number; showLma: boolean } } }[]; active: number }>('profiles', { op: 'fromScreen', screen, common }).value;
    expect(p?.cells.map((c) => c.symbol)).toEqual(['BTC/USDT', 'ETH/USDT']);
    expect(p?.cells[0]?.own.charts).toMatchObject({ showLma: false, lmaPane: 0.25 });
    expect(p?.active).toBe(1);
    expect(ask('profiles', { op: 'same', screen, profile: p, common }).value).toBe(true);
    // Another interval, or other common indicators (the first chart has none of its own): modified.
    expect(ask('profiles', { op: 'same', screen: { ...screen, cells: [{ symbol: 'BTC/USDT', tf: '4h' }, ...screen.cells.slice(1)] }, profile: p, common }).value).toBe(false);
    expect(ask('profiles', { op: 'same', screen, profile: p, common: { charts: { showLma: true }, studies: [] } }).value).toBe(false);
    // A profile this version cannot read: never the same.
    expect(ask('profiles', { op: 'same', screen, profile: { id: '2-1', cells: [], active: 0 }, common }).value).toBe(false);
  });

  it('„Șterge N indicatori”: all removed, each one remembered; „Anulează” puts them back before any added since', () => {
    type Patch = { studies: { uid: string; id: string }[]; studyMemory?: { id: string }[] };
    const first = ask<Patch>('studies', { op: 'add', id: 'rsi', uid: 'u1', studies: [], studyMemory: [] }).value?.studies ?? [];
    const both = [...first, ...(ask<Patch>('studies', { op: 'add', id: 'macd', uid: 'u2', studies: first, studyMemory: [] }).value?.studies.slice(1) ?? [])];
    expect(both.map((x) => x.uid)).toEqual(['u1', 'u2']);
    const gone = ask<Patch>('studies', { op: 'removeAll', studies: both, studyMemory: [] }).value;
    expect(gone?.studies).toEqual([]);
    expect(gone?.studyMemory?.map((m) => m.id).sort()).toEqual(['macd', 'rsi']);
    const added = ask<Patch>('studies', { op: 'add', id: 'rsi', uid: 'u3', studies: [], studyMemory: gone?.studyMemory }).value?.studies ?? [];
    const back = ask<Patch>('studies', { op: 'restore', before: both, studies: added }).value;
    expect(back?.studies.map((x) => x.uid)).toEqual(['u1', 'u2', 'u3']);
  });

  it("a holding's stop sell: its line can be dragged, its × asks to delete the stop loss", () => {
    const now = Date.now();
    const account = { id: 7, exchange: 'kucoin', label: 'KuCoin', kind: 'crypto', env: 'real', trading: { enabled: true, markets: ['spot', 'futures'] } };
    const portfolio = {
      accountId: 7, exchange: 'kucoin', kind: 'crypto', currency: 'USDT', cash: null, asOf: null, mode: 'classic',
      balances: [{ asset: 'ETH', account: 'trade', total: 0.42, free: 0.42, used: 0, price: 3412.57, value: 1433.28, avgPrice: 3120.5, avgSource: 'fills', pnl: 122.67, pnlPct: 9.36 }],
      positions: [],
      orders: [{ id: 'o2', symbol: 'ETH/USDT', market: 'spot', type: 'stop', side: 'sell', price: null, triggerPrice: 2950, amount: 0.42, filled: 0, timestamp: now, reduceOnly: false, positionSide: null, stop: 'down' }],
      fills: [], totals: {}, errors: {}, stale: {}, fetchedAt: now,
    };
    const base = { symbol: 'ETH/USDT', stock: false, lastPrice: 3412.57, accounts: [account], portfolios: { '7': portfolio }, botLevels: [], drafts: {}, now };
    const lines = ask<{ lines: { id: string; role: string; draggable: boolean }[] }>('trades', { ...base, op: 'lines' }).value?.lines ?? [];
    const sl = lines.find((l) => l.role === 'sl');
    expect(sl?.draggable).toBe(true);
    expect(lines.find((l) => l.role === 'entry')?.draggable).toBe(false);
    const act = ask<{ kind: string; title?: string }>('trades', { ...base, op: 'action', id: sl?.id });
    expect(act.value?.kind).toBe('modify');
    expect(act.value?.title).toMatch(/stop loss/i);
  });

  it('the coin sound: a trade gone between two readings made while watching; nothing across a 50 s gap or before the start', () => {
    const p = (eth: number) => ({ accountId: 3, positions: [], orders: [], errors: {}, stale: {}, balances: [{ asset: 'ETH', total: eth, value: eth * 3400 }] });
    const read = (at: number, eth: number) => ask<{ ended: boolean }>('tradeEnds', { op: 'read', accountId: 3, at, portfolio: p(eth), base: 'ETH' }).value?.ended;
    expect(ask('tradeEnds', { op: 'start', now: 1_000 })).toEqual({ ok: true, value: null });
    expect(read(2_000, 0.42)).toBe(false);
    expect(read(22_000, 0)).toBe(true);
    expect(read(42_000, 0.42)).toBe(false);
    // The app in the background for a minute: what closed meanwhile stays silent.
    expect(read(102_000, 0)).toBe(false);
    // Watching again from a later start: the reading before it is not compared.
    expect(read(110_000, 0.5)).toBe(false);
    ask('tradeEnds', { op: 'start', now: 120_000 });
    expect(read(130_000, 0)).toBe(false);
    // Another coin's holding is not the chart's.
    expect(ask<{ ended: boolean }>('tradeEnds', { op: 'read', accountId: 3, at: 140_000, portfolio: p(0.3), base: 'SOL' }).value?.ended).toBe(false);
  });

  it('the coin sound with several charts (FD-TVLAYOUT): each chart watches on its own, another chart\u2019s start or symbol never hides an end', () => {
    const p = (eth: number, sol: number) => ({
      accountId: 3,
      positions: [],
      orders: [],
      errors: {},
      stale: {},
      balances: [
        { asset: 'ETH', total: eth, value: eth * 3400 },
        { asset: 'SOL', total: sol, value: sol * 150 },
      ],
    });
    const read = (watch: string, base: string, at: number, eth: number, sol: number) =>
      ask<{ ended: boolean }>('tradeEnds', { op: 'read', accountId: 3, at, portfolio: p(eth, sol), base, watch }).value?.ended;
    ask('tradeEnds', { op: 'start', now: 1_000, watch: 'a' });
    ask('tradeEnds', { op: 'start', now: 1_000, watch: 'b' });
    expect(read('a', 'ETH', 2_000, 0.42, 5)).toBe(false);
    expect(read('b', 'SOL', 3_000, 0.42, 5)).toBe(false);
    // The ETH chart's trade ends; the SOL chart reads first: its reading never takes the ETH chart's place.
    expect(read('b', 'SOL', 20_000, 0, 5)).toBe(false);
    expect(read('a', 'ETH', 22_000, 0, 5)).toBe(true);
    // Another chart starting again: this one's watch goes on.
    ask('tradeEnds', { op: 'start', now: 30_000, watch: 'b' });
    expect(read('a', 'ETH', 32_000, 0.5, 5)).toBe(false);
    expect(read('a', 'ETH', 42_000, 0, 5)).toBe(true);
  });
});
