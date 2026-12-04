import { describe, expect, it } from 'vitest';
import { mergeEntries, regroup, sectionTitle } from './service.ts';

// FD-TVLAYOUT §4: a list's symbols and section titles in one order.
describe('FD-TVLAYOUT: the order of a list with sections', () => {
  it('one space of places: a section before the symbols after it, and before a symbol on the same place', () => {
    const order = mergeEntries(
      [
        { coin: 'AAPL', position: 1 },
        { coin: 'BTC', position: 4 },
        { coin: 'NVDA', position: 2 },
      ],
      [
        { id: 7, position: 0 },
        { id: 9, position: 4 },
        { id: 3, position: 9 },
      ],
    );
    expect(order).toEqual([
      { kind: 'section', id: 7 },
      { kind: 'item', coin: 'AAPL' },
      { kind: 'item', coin: 'NVDA' },
      { kind: 'section', id: 9 },
      { kind: 'item', coin: 'BTC' },
      { kind: 'section', id: 3 },
    ]);
  });

  it("a client without sections reorders the symbols: each stays in its section, in the order asked for within it", () => {
    const now = mergeEntries(
      [
        { coin: 'SPX', position: 0 },
        { coin: 'AAPL', position: 2 },
        { coin: 'NVDA', position: 3 },
        { coin: 'BTC', position: 5 },
        { coin: 'ETH', position: 6 },
      ],
      [
        { id: 1, position: 1 },
        { id: 2, position: 4 },
      ],
    );
    // BTC dragged to the top: it stays in its section (2), first there; the others keep theirs.
    expect(regroup(now, ['BTC', 'SPX', 'AAPL', 'NVDA', 'ETH'])).toEqual([
      { kind: 'item', coin: 'SPX' },
      { kind: 'section', id: 1 },
      { kind: 'item', coin: 'AAPL' },
      { kind: 'item', coin: 'NVDA' },
      { kind: 'section', id: 2 },
      { kind: 'item', coin: 'BTC' },
      { kind: 'item', coin: 'ETH' },
    ]);
    // Symbols left out (another tab's) keep their order after the ones named; unknown names are ignored.
    expect(regroup(now, ['NVDA', 'ZZZ'])).toEqual([
      { kind: 'item', coin: 'SPX' },
      { kind: 'section', id: 1 },
      { kind: 'item', coin: 'NVDA' },
      { kind: 'item', coin: 'AAPL' },
      { kind: 'section', id: 2 },
      { kind: 'item', coin: 'BTC' },
      { kind: 'item', coin: 'ETH' },
    ]);
  });

  it('a title: trimmed, 1–40 characters', () => {
    expect(sectionTitle('  Acțiuni   SUA ')).toBe('Acțiuni SUA');
    expect(() => sectionTitle('   ')).toThrow(/titlu/);
    expect(() => sectionTitle('x'.repeat(41))).toThrow(/40/);
  });
});
