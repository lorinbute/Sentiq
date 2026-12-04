import { describe, expect, it } from 'vitest';
import { composeMosaic, mosaicLayoutFor, type MosaicLayout, type MosaicRow } from './news-mosaic.ts';

interface It {
  id: string;
  image: string | null;
  summary: string;
  impact: number;
  publishedAt: number;
  flags: string[];
}
const T0 = Date.parse('2026-12-04T16:00:00Z');
/**
 * `spec`: one letter a story, newest first: P a picture and a summary, T a summary without a picture, B only a title,
 * L a picture of low relevance; `impacts` by index.
 */
const day = (spec: string, impacts: Record<number, number> = {}): It[] =>
  [...spec].map((c, i) => ({
    id: `${c}${i}`,
    image: c === 'P' || c === 'L' ? `/img/${i}` : null,
    summary: c === 'B' ? '' : 'Rezumat.',
    impact: impacts[i] ?? 0.3,
    publishedAt: T0 - i * 60_000,
    flags: c === 'L' ? ['lowRelevance'] : [],
  }));
/** A row as text: its columns' tiles ("12: 8=lead:P0 | 4=headline:T1+headline:P2"). */
const show = (rows: MosaicRow<It>[]) => rows.map((r) => `${r.grid}: ${r.columns.map((c) => `${c.span}=${c.cells.map((x) => `${x.kind}:${x.item.id}`).join('+')}`).join(' | ')}`);
const ids = (rows: MosaicRow<It>[]) => rows.flatMap((r) => r.columns.flatMap((c) => c.cells.map((x) => x.item.id)));

describe('FD-NEWSMAG §1: the day as a news site lays it out', () => {
  it('desktop: the main story with the 5 newest headlines beside it, then the others in rows of 4 equal cards, in order', () => {
    expect(show(composeMosaic(day('PTPBTPPTBPP'), 'wide'))).toEqual([
      '12: 8=lead:P0 | 4=headline:T1+headline:P2+headline:B3+headline:T4+headline:P5',
      '4: 1=card:P6 | 1=card:T7 | 1=card:B8 | 1=card:P9',
      '4: 1=card:P10',
    ]);
  });

  it('the main story: the most important of the 6 newest with a picture (then the newest); the others keep their order', () => {
    expect(show(composeMosaic(day('PPPPPPPP', { 3: 0.9, 5: 0.9, 7: 1 }), 'wide'))[0]).toBe('12: 8=lead:P3 | 4=headline:P0+headline:P1+headline:P2+headline:P4+headline:P5');
    // The 7th is never looked at.
    expect(composeMosaic(day('TTTTTTP', { 6: 1 }), 'wide')[0]!.columns[0]!.cells[0]!.item.id).toBe('T0');
  });

  it('without a picture among the 6 newest: the most important with a summary; never one that is only a title or of low relevance', () => {
    expect(composeMosaic(day('BTBTBB', { 3: 0.8 }), 'wide')[0]!.columns[0]!.cells[0]!.item.id).toBe('T3');
    expect(composeMosaic(day('LLBPBB', { 0: 1, 1: 1 }), 'mid')[0]!.columns[0]!.cells[0]!.item.id).toBe('P3');
    // Only titles, or only low relevance: no main story, the grid from the first row.
    expect(show(composeMosaic(day('BBBBBB'), 'wide'))).toEqual(['4: 1=card:B0 | 1=card:B1 | 1=card:B2 | 1=card:B3', '4: 1=card:B4 | 1=card:B5']);
    expect(composeMosaic(day('LLLLLLLL'), 'mid').flatMap((r) => r.columns.flatMap((c) => c.cells.map((x) => x.kind)))).toEqual(Array(8).fill('card'));
  });

  it('too few stories for the opening: the grid alone (a short last row keeps the cards their width)', () => {
    expect(show(composeMosaic(day('PTP'), 'wide'))).toEqual(['4: 1=card:P0 | 1=card:T1 | 1=card:P2']);
    expect(show(composeMosaic(day('P'), 'mid'))).toEqual(['3: 1=card:P0']);
    expect(composeMosaic([], 'wide')).toEqual([]);
  });

  it('the iPad: the main story with 2 cards stacked beside it, then rows of 3 cards', () => {
    expect(show(composeMosaic(day('TPPBTPPB'), 'mid'))).toEqual(['3: 2=lead:P1 | 1=card:T0+card:P2', '3: 1=card:B3 | 1=card:T4 | 1=card:P5', '3: 1=card:P6 | 1=card:B7']);
    // Two stories: too few for the opening.
    expect(show(composeMosaic(day('PT'), 'mid'))).toEqual(['3: 1=card:P0 | 1=card:T1']);
  });

  it('a phone: the main story, then the list of headlines, one a row', () => {
    expect(show(composeMosaic(day('BPTB'), 'phone'))).toEqual(['1: 1=lead:P1', '1: 1=headline:B0', '1: 1=headline:T2', '1: 1=headline:B3']);
    expect(show(composeMosaic(day('BB'), 'phone'))).toEqual(['1: 1=headline:B0', '1: 1=headline:B1']);
  });

  it('every story exactly once, in every arrangement and mix', () => {
    const mixes = ['', 'P', 'T', 'B', 'L', 'PT', 'PLTB', 'BBBBBBBBBBBBB', 'PPPPPPPPPPPPPPPPPPPPP', 'LPLPLPTTLPLTPLB', 'PTPTBTPTPTBTPTPTPTPTPTPTPTPTPT', 'LLLLLLTTTTBB'];
    for (const m of mixes) {
      for (const layout of ['wide', 'mid', 'phone'] as MosaicLayout[]) {
        const items = day(m, { 2: 0.8, 4: 0.9 });
        expect([...ids(composeMosaic(items, layout))].sort(), `${m} ${layout}`).toEqual(items.map((x) => x.id).sort());
      }
    }
  });

  it('the arrangement by the width: 12 columns from 1100 px, 3 from 700, one below', () => {
    expect([1440, 1100, 1099, 700, 699, 390].map(mosaicLayoutFor)).toEqual(['wide', 'wide', 'mid', 'mid', 'phone', 'phone']);
  });
});
