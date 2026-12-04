// FD-NEWSMAG §1 (TD-NEWSMAG §7): a day's stories laid out as a news site's page. A pure function: the site calls it
// with its width's layout; the iOS app has the same rules in Swift (NewsMosaic.swift), checked on the same cases.

/**
 * The tiles, as news sites lay a page out (FD-NEWSMAG §1, 4 Dec 2026): the day's main story large, the latest
 * headlines beside it in a compact list with a small picture, then a regular grid of equal cards (picture on top).
 * A story without a picture shows its cover in the picture's place (FD-NEWSMAG §1.1).
 */
export type TileKind = 'lead' | 'headline' | 'card';
/** The width's arrangement: 12 columns (from 1100 px), 3 columns (700–1099 px, iPad), one column (a phone). */
export type MosaicLayout = 'wide' | 'mid' | 'phone';

export interface MosaicItem {
  /** Where the story's picture loads from; null: a story without one (its cover). */
  image: string | null;
  /** The feed's summary; a story with neither a picture nor a summary is only a title. */
  summary: string;
  /** The importance shown (FD-IMPACT). */
  impact: number;
  publishedAt: number;
  flags: readonly string[];
}

export interface MosaicCell<T> {
  item: T;
  kind: TileKind;
}
/** A column of a row: `span` of the row's `grid` columns, one tile or (beside the main story) several stacked. */
export interface MosaicColumn<T> {
  span: number;
  cells: MosaicCell<T>[];
}
export interface MosaicRow<T> {
  grid: number;
  columns: MosaicColumn<T>[];
}

/** The main story is the most important of this many newest stories of the day. */
const LEAD_POOL = 6;
/**
 * Beside the main story: a wide page the 5 newest headlines (a list with small pictures), an iPad 2 cards stacked (its
 * column is too narrow for a list), a phone none (the list follows the main story).
 */
const BESIDE: Record<MosaicLayout, number> = { wide: 5, mid: 2, phone: 0 };
const BESIDE_KIND: Record<'wide' | 'mid', TileKind> = {
  wide: 'headline',
  mid: 'card',
};
/** Cards a row of the grid. */
const COLUMNS: Record<MosaicLayout, number> = { wide: 4, mid: 3, phone: 1 };
/** The main story's columns and the headlines' (of the row's `grid`). */
const OPENING: Record<'wide' | 'mid', { grid: number; lead: number; side: number }> = {
  wide: { grid: 12, lead: 8, side: 4 },
  mid: { grid: 3, lead: 2, side: 1 },
};

const isLow = (x: MosaicItem) => x.flags.includes('lowRelevance');
const hasSummary = (x: MosaicItem) => x.summary.trim() !== '';

/** The index of the day's main story among its newest `LEAD_POOL`: with a picture first, else with a summary; -1: none. */
function leadIndex(items: readonly MosaicItem[]): number {
  const pool = items.slice(0, LEAD_POOL);
  for (const ok of [(x: MosaicItem) => x.image !== null, hasSummary]) {
    let best = -1;
    pool.forEach((c, i) => {
      if (isLow(c) || !ok(c)) return;
      const b = best < 0 ? null : pool[best]!;
      if (!b || c.impact > b.impact || (c.impact === b.impact && c.publishedAt > b.publishedAt)) best = i;
    });
    if (best >= 0) return best;
  }
  return -1;
}

/**
 * A day's stories (newest first) laid out as a news site's page: the day's main story (the most important of its 6
 * newest with a picture, else with a summary; never one of low relevance or only a title) with the newest stories
 * beside it (5 headlines on a wide page, 2 cards on an iPad; on a phone the list follows it), then every other story, in its
 * order, in a grid of equal cards (4, 3, or one a row on a phone: the list of headlines). A day without a main story,
 * or too few stories to fill the opening (a wide page or an iPad), starts with the grid. Every story is in exactly one
 * tile.
 */
export function composeMosaic<T extends MosaicItem>(items: readonly T[], layout: MosaicLayout): MosaicRow<T>[] {
  const queue = [...items];
  const rows: MosaicRow<T>[] = [];
  const lead = leadIndex(queue);
  if (lead >= 0 && (layout === 'phone' || queue.length > BESIDE[layout])) {
    const main = queue.splice(lead, 1)[0]!;
    if (layout === 'phone')
      rows.push({
        grid: 1,
        columns: [{ span: 1, cells: [{ item: main, kind: 'lead' }] }],
      });
    else {
      const o = OPENING[layout];
      const beside = queue.splice(0, BESIDE[layout]).map((item) => ({ item, kind: BESIDE_KIND[layout] }));
      rows.push({
        grid: o.grid,
        columns: [
          { span: o.lead, cells: [{ item: main, kind: 'lead' }] },
          { span: o.side, cells: beside },
        ],
      });
    }
  }
  const per = COLUMNS[layout];
  const kind: TileKind = layout === 'phone' ? 'headline' : 'card';
  for (let i = 0; i < queue.length; i += per) {
    rows.push({
      grid: per,
      columns: queue.slice(i, i + per).map((item) => ({ span: 1, cells: [{ item, kind }] })),
    });
  }
  return rows;
}

/** The arrangement for a container's width in CSS pixels / points (FD-NEWSMAG §1). */
export function mosaicLayoutFor(width: number): MosaicLayout {
  return width >= 1100 ? 'wide' : width >= 700 ? 'mid' : 'phone';
}
