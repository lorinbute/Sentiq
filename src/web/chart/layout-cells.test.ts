// FD-TVLAYOUT §2: the screen's charts from the saved layout and the address.
import { describe, expect, it } from 'vitest';
import { ownOf, type ChartOwn } from '../../shared/chart-own.ts';
import { atAddress, cellsFor, chooseLayout, keyOf, sameLayout, targetOf, withOwnPart, withTimeframe } from './layout-cells.ts';

/** The common indicators (FD-CHARTOWN): what a chart saved before gets. */
const C: ChartOwn = ownOf({ charts: { showLma: false }, studies: [] });

describe('targetOf / keyOf', () => {
  it('reads a pair, a share and an index, and writes them back', () => {
    for (const k of ['BTC/USDT', 'stock:AAPL', 'index:SPX']) {
      const t = targetOf(k);
      expect(t).not.toBeNull();
      expect(keyOf(t!)).toBe(k);
    }
    expect(targetOf('stock:AAPL')).toEqual({ symbol: 'AAPL', stock: true, index: false });
  });
  it('an unknown index is null', () => {
    expect(targetOf('index:NOPE')).toBeNull();
  });
});

describe('cellsFor', () => {
  it('without a saved layout: one chart with the address’s symbol and the timeframe', () => {
    expect(cellsFor(undefined, 'stock:AAPL', '5m', { symbol: false }, C)).toEqual({ id: '1-1', cells: [{ symbol: 'stock:AAPL', tf: '5m', own: C }], active: 0 });
  });
  it('the active chart takes the address’s symbol; the others keep theirs', () => {
    const saved = {
      id: '2-1',
      cells: [
        { symbol: 'BTC/USDT', tf: '1h' as const },
        { symbol: 'stock:AAPL', tf: '5m' as const },
      ],
      active: 1,
    };
    expect(cellsFor(saved, 'stock:MSFT', '1h', { symbol: false }, C).cells).toEqual([
      { symbol: 'BTC/USDT', tf: '1h', own: C },
      { symbol: 'stock:MSFT', tf: '5m', own: C },
    ]);
  });
  it('with the symbol synced, every chart shows the address’s symbol', () => {
    const saved = {
      id: '2-1',
      cells: [
        { symbol: 'BTC/USDT', tf: '1h' as const },
        { symbol: 'stock:AAPL', tf: '5m' as const },
      ],
      active: 0,
    };
    expect(cellsFor(saved, 'ETH/USDT', '1h', { symbol: true }, C).cells.map((c) => c.symbol)).toEqual(['ETH/USDT', 'ETH/USDT']);
  });
  it('an unknown layout id: a single chart', () => {
    const saved = { id: '9-99', cells: [{ symbol: 'BTC/USDT', tf: '1h' as const }], active: 0 };
    expect(cellsFor(saved, 'BTC/USDT', '1h', { symbol: false }, C).id).toBe('1-1');
  });
});

describe('chooseLayout', () => {
  const now = {
    id: '2-1',
    cells: [
      { symbol: 'A/USDT', tf: '1h' as const },
      { symbol: 'B/USDT', tf: '5m' as const },
    ],
    active: 1,
  };
  it('more places: the charts kept in order, the new ones as the active one', () => {
    const next = chooseLayout(now, '3-1');
    expect(next.cells).toEqual([...now.cells, { symbol: 'B/USDT', tf: '5m' }]);
    expect(next.active).toBe(1);
  });
  it('fewer places: the first ones shown, the others kept; an active one hidden makes the first active', () => {
    const next = chooseLayout(now, '1-1');
    expect(next.cells).toEqual(now.cells);
    expect(next.active).toBe(0);
  });
  // FIX-LAYOUTKEEP: the user: „fiecare layout change trebuie să țină minte ce simboluri s-au folosit ultima dată”.
  it('4 → 2 → 4 brings back the 3rd and 4th charts with their symbol and timeframe', () => {
    const four = {
      id: '4-1',
      cells: [
        { symbol: 'A/USDT', tf: '1h' as const },
        { symbol: 'stock:AAPL', tf: '5m' as const },
        { symbol: 'index:SPX', tf: '1d' as const },
        { symbol: 'ETH/USDT', tf: '15m' as const },
      ],
      active: 3,
    };
    const two = chooseLayout(four, '2-1');
    expect(two.cells).toEqual(four.cells);
    expect(two.active).toBe(0);
    expect(chooseLayout(two, '4-2')).toEqual({ ...four, id: '4-2', active: 0 });
    // A chart changed while hidden ones wait: only that one; a larger layout still brings the others back.
    const changed = withTimeframe(two, '4h', false);
    expect(chooseLayout(changed, '4-1').cells.map((c) => c.tf)).toEqual(['4h', '5m', '1d', '15m']);
    // Past the kept ones, the places copy the active chart.
    expect(chooseLayout(two, '6-1').cells.slice(4)).toEqual([four.cells[0], four.cells[0]]);
  });
  it('with the symbol or the interval synced, the hidden charts follow too (they come back as the others)', () => {
    const two = {
      id: '2-1',
      cells: [
        { symbol: 'A/USDT', tf: '1h' as const },
        { symbol: 'B/USDT', tf: '5m' as const },
        { symbol: 'C/USDT', tf: '4h' as const },
      ],
      active: 0,
    };
    expect(cellsFor(two, 'ETH/USDT', '1h', { symbol: true }, C).cells.map((c) => c.symbol)).toEqual(['ETH/USDT', 'ETH/USDT', 'ETH/USDT']);
    expect(withTimeframe(two, '1d', true).cells.map((c) => c.tf)).toEqual(['1d', '1d', '1d']);
    expect(cellsFor(two, 'ETH/USDT', '1h', { symbol: false }, C).cells.map((c) => c.symbol)).toEqual(['ETH/USDT', 'B/USDT', 'C/USDT']);
  });
  it('an unknown id changes nothing', () => {
    expect(chooseLayout(now, 'x')).toBe(now);
  });
});

describe('withTimeframe / sameLayout', () => {
  const now = {
    id: '2-1',
    cells: [
      { symbol: 'A/USDT', tf: '1h' as const },
      { symbol: 'B/USDT', tf: '5m' as const },
    ],
    active: 0,
  };
  it('the active chart only, or all with the interval synced', () => {
    expect(withTimeframe(now, '1d', false).cells.map((c) => c.tf)).toEqual(['1d', '5m']);
    expect(withTimeframe(now, '1d', true).cells.map((c) => c.tf)).toEqual(['1d', '1d']);
  });
  it('compares with what is saved', () => {
    expect(sameLayout(now, { ...now, cells: now.cells.map((c) => ({ ...c })) })).toBe(true);
    expect(sameLayout(now, { ...now, active: 1 })).toBe(false);
    expect(sameLayout(now, undefined)).toBe(false);
  });
});

// FD-CHARTOWN: each chart of the grid with its own indicators and „Pozițiile mele”.
describe('FD-CHARTOWN: the charts’ own indicators', () => {
  const rsi = { uid: 'rsi000001', id: 'rsi', inputs: {}, visible: true } as const;
  const A: ChartOwn = ownOf({ charts: { showPositions: false }, studies: [rsi] });
  it('a chart saved before gets the common indicators; one with its own keeps them', () => {
    const saved = {
      id: '2-1',
      cells: [
        { symbol: 'stock:ANT', tf: '1m' as const, own: A },
        { symbol: 'stock:ANT', tf: '5m' as const },
      ],
      active: 0,
    };
    const l = cellsFor(saved, 'stock:ANT', '1h', { symbol: false }, C);
    expect(l.cells.map((c) => c.own)).toEqual([A, C]);
    expect(l.cells.map((c) => c.tf)).toEqual(['1m', '5m']);
  });
  it('a place never used copies the active chart, its indicators too; the hidden ones keep theirs', () => {
    const two = {
      id: '2-1',
      cells: [
        { symbol: 'A/USDT', tf: '1h' as const, own: C },
        { symbol: 'B/USDT', tf: '5m' as const, own: A },
      ],
      active: 1,
    };
    expect(chooseLayout(two, '3-1').cells[2]).toEqual({ symbol: 'B/USDT', tf: '5m', own: A });
    expect(chooseLayout(chooseLayout(two, '1-1'), '2-1').cells.map((c) => c.own)).toEqual([C, A]);
  });
  it('the interval and the symbol, synced or not, leave each chart’s indicators', () => {
    const two = {
      id: '2-1',
      cells: [
        { symbol: 'A/USDT', tf: '1h' as const, own: C },
        { symbol: 'B/USDT', tf: '5m' as const, own: A },
      ],
      active: 0,
    };
    expect(withTimeframe(two, '1d', true).cells.map((c) => c.own)).toEqual([C, A]);
    expect(cellsFor(two, 'ETH/USDT', '1h', { symbol: true }, C).cells.map((c) => c.own)).toEqual([C, A]);
  });
  it('a chart’s change touches that chart only: its charts keys merged, its list replaced', () => {
    const two = {
      id: '2-1',
      cells: [
        { symbol: 'A/USDT', tf: '1h' as const, own: C },
        { symbol: 'A/USDT', tf: '5m' as const, own: C },
      ],
      active: 0,
    };
    const next = withOwnPart(two, 1, { charts: { showSlingshot: false }, studies: [rsi] }, C);
    expect(next.cells[0]!.own).toEqual(C);
    expect(next.cells[1]!.own!.charts).toEqual({ ...C.charts, showSlingshot: false });
    expect(next.cells[1]!.own!.studies).toEqual([rsi]);
    // A place that is not there changes nothing; one without its own starts from the common ones.
    expect(withOwnPart(two, 5, { studies: [] }, C)).toBe(two);
    const bare = { id: '1-1', cells: [{ symbol: 'A/USDT', tf: '1h' as const }], active: 0 };
    expect(withOwnPart(bare, 0, { charts: { showPositions: false } }, C).cells[0]!.own!.charts).toEqual({ ...C.charts, showPositions: false });
  });
  it('sameLayout sees a chart’s indicators, whatever the keys’ order', () => {
    const one = { id: '1-1', cells: [{ symbol: 'A/USDT', tf: '1h' as const, own: A }], active: 0 };
    const reordered = { studies: A.studies, charts: Object.fromEntries(Object.entries(A.charts).reverse()) } as ChartOwn;
    expect(sameLayout(one, { ...one, cells: [{ symbol: 'A/USDT', tf: '1h', own: reordered }] })).toBe(true);
    expect(sameLayout(one, { ...one, cells: [{ symbol: 'A/USDT', tf: '1h', own: C }] })).toBe(false);
    expect(sameLayout(one, { ...one, cells: [{ symbol: 'A/USDT', tf: '1h' }] })).toBe(false);
  });
});

describe('FD-LAYOUTPROFILES: a tab’s own layout again (atAddress)', () => {
  const l = { id: '2-1', cells: [{ symbol: 'BTC/USDT', tf: '1h' as const }, { symbol: 'ETH/USDT', tf: '5m' as const }, { symbol: 'SOL/USDT', tf: '1d' as const }], active: 1 };
  it('as it was when the address shows its active chart (a loaded profile’s other symbols stay, even with the symbol synced)', () => {
    expect(atAddress(l, 'ETH/USDT', { symbol: true })).toEqual(l);
  });
  it('another symbol in the address: on the active chart (with the symbol synced, all); the active one clamped to the shown charts', () => {
    expect(atAddress(l, 'stock:AAPL', { symbol: false }).cells.map((c) => c.symbol)).toEqual(['BTC/USDT', 'stock:AAPL', 'SOL/USDT']);
    expect(atAddress(l, 'stock:AAPL', { symbol: true }).cells.map((c) => c.symbol)).toEqual(['stock:AAPL', 'stock:AAPL', 'stock:AAPL']);
    expect(atAddress({ ...l, active: 2 }, 'BTC/USDT', { symbol: false })).toMatchObject({ active: 0, cells: [{ symbol: 'BTC/USDT' }, { symbol: 'ETH/USDT' }, { symbol: 'SOL/USDT' }] });
    expect(atAddress({ ...l, id: 'nope' }, 'BTC/USDT', { symbol: false })).toMatchObject({ id: '1-1', active: 0 });
  });
});
