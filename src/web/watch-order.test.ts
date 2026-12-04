// FD-TVLAYOUT §4–5: the order of a list's symbols and section titles on the client.
import { describe, expect, it } from 'vitest';
import type { WatchListView } from '../shared/api-types.ts';
import { dropCoins, entriesOf, entryKey, expandOrder, insertSection, sectionOf, visibleEntries, withOrder } from './watch-order.ts';

const sec = (id: number, at: number, collapsed = false) => ({ id, title: `S${id}`, at, collapsed });
const list = (coins: string[], sections: ReturnType<typeof sec>[] = []): WatchListView => ({ id: 1, name: 'L', coins, sections });
const keys = (l: WatchListView) => entriesOf(l).map(entryKey);

describe('entriesOf', () => {
  it('puts each title before the symbols after it, titles with the same place in their order', () => {
    expect(keys(list(['A', 'B', 'C'], [sec(1, 0), sec(2, 2), sec(3, 2)]))).toEqual(['section:1', 'A', 'B', 'section:2', 'section:3', 'C']);
  });
  it('keeps titles after the last symbol and in an empty list', () => {
    expect(keys(list(['A'], [sec(1, 1)]))).toEqual(['A', 'section:1']);
    expect(keys(list([], [sec(1, 0)]))).toEqual(['section:1']);
  });
  it('a list from an older server (no sections) is its symbols', () => {
    expect(keys({ id: 1, name: 'L', coins: ['A', 'B'] })).toEqual(['A', 'B']);
  });
});

describe('visibleEntries / expandOrder', () => {
  const l = list(['A', 'B', 'C', 'D'], [sec(1, 0, true), sec(2, 2)]);
  it('hides a folded section’s symbols up to the next title', () => {
    expect(visibleEntries(entriesOf(l)).map(entryKey)).toEqual(['section:1', 'section:2', 'C', 'D']);
  });
  it('a folded section moved takes its hidden symbols with it', () => {
    expect(expandOrder(['section:2', 'C', 'D', 'section:1'], entriesOf(l))).toEqual(['section:2', 'C', 'D', 'section:1', 'A', 'B']);
  });
  it('a symbol moved between shown rows keeps the hidden ones under their title', () => {
    expect(expandOrder(['D', 'section:1', 'section:2', 'C'], entriesOf(l))).toEqual(['D', 'section:1', 'A', 'B', 'section:2', 'C']);
  });
});

describe('withOrder', () => {
  it('counts each title’s place again', () => {
    const l = list(['A', 'B', 'C'], [sec(1, 0), sec(2, 2)]);
    const next = withOrder(l, ['A', 'section:1', 'B', 'C', 'section:2']);
    expect(next.coins).toEqual(['A', 'B', 'C']);
    expect(next.sections).toEqual([sec(1, 1), sec(2, 3)]);
  });
  it('drops keys it does not know', () => {
    expect(withOrder(list(['A']), ['A', 'Z', 'section:9']).coins).toEqual(['A']);
  });
});

describe('dropCoins', () => {
  it('keeps the titles among the other symbols', () => {
    const next = dropCoins(list(['A', 'B', 'C'], [sec(1, 1), sec(2, 3)]), new Set(['A', 'C']));
    expect(keys(next)).toEqual(['section:1', 'B', 'section:2']);
    expect(next.sections).toEqual([sec(1, 0), sec(2, 1)]);
  });
});

describe('insertSection', () => {
  const l = list(['A', 'B'], [sec(1, 1)]);
  const n = { id: -5, title: 'NOU', at: 0, collapsed: false };
  it('above a symbol: right above it, under a title already there', () => {
    expect(keys(insertSection(l, n, { coin: 'B' }, 'above'))).toEqual(['A', 'section:1', 'section:-5', 'B']);
  });
  it('below a symbol: right under it', () => {
    expect(keys(insertSection(l, n, { coin: 'A' }, 'below'))).toEqual(['A', 'section:-5', 'section:1', 'B']);
  });
  it('next to a title', () => {
    expect(keys(insertSection(l, n, { section: 1 }, 'above'))).toEqual(['A', 'section:-5', 'section:1', 'B']);
  });
  it('an anchor gone leaves the list as it is', () => {
    expect(insertSection(l, n, { coin: 'Z' }, 'above')).toBe(l);
  });
});

describe('sectionOf', () => {
  it('is the last title before the symbol', () => {
    const e = entriesOf(list(['A', 'B'], [sec(1, 1)]));
    expect(sectionOf(e, 'A')).toBeNull();
    expect(sectionOf(e, 'B')?.id).toBe(1);
  });
});
