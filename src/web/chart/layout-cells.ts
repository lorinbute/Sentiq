// FD-TVLAYOUT §2: the charts of the Charts screen from the layout saved and the page's address. The address is the
// active chart's symbol (a link opens the same symbol); the rest comes from the layout saved on the server.
import { DEFAULT_LAYOUT_ID, layoutById, resizeCells, type LayoutCell, type LayoutSync, type SavedLayout } from '../../shared/layouts.ts';
import { indexId, plainSymbol } from '../../shared/indices.ts';
import type { Timeframe } from '../../shared/time.ts';
import { chartOwnSchema, mergeOwn, sameOwn, type ChartOwn, type OwnPart } from '../../shared/chart-own.ts';

/** A chart's symbol as `ChartView` takes it: "BTC/USDT", a share's ticker or an index's id ("^SPX"); null: unknown index. */
export interface ChartTarget {
  symbol: string;
  stock: boolean;
  index: boolean;
}

/** "BTC/USDT", "stock:AAPL", "index:SPX" → what the chart shows; an index not in the list → null. */
export function targetOf(key: string): ChartTarget | null {
  if (key.startsWith('stock:')) return { symbol: key.slice('stock:'.length), stock: true, index: false };
  if (key.startsWith('index:')) {
    const id = indexId(key.slice('index:'.length));
    return id ? { symbol: id, stock: true, index: true } : null;
  }
  return { symbol: key, stock: false, index: false };
}

/** What a chart remembers for its symbol (the inverse of `targetOf`). */
export const keyOf = (t: ChartTarget): string => (t.index ? `index:${plainSymbol(t.symbol)}` : t.stock ? `stock:${t.symbol}` : t.symbol);

export interface ScreenLayout {
  id: string;
  cells: LayoutCell[];
  active: number;
}

/**
 * The screen's charts: the saved layout (an unknown one: a single chart), its charts in order with the missing places
 * copied from the active one (those it hides kept, FIX-LAYOUTKEEP); the active one shows the address's symbol (with the
 * symbol synced, every chart does, the hidden ones too). Without a saved chart, the first gets the address's symbol and `tf`.
 */
export function cellsFor(saved: SavedLayout | undefined, urlKey: string, tf: Timeframe, sync: Pick<LayoutSync, 'symbol'>, common: ChartOwn): ScreenLayout {
  const def = layoutById(saved?.id ?? DEFAULT_LAYOUT_ID) ?? layoutById(DEFAULT_LAYOUT_ID)!;
  const start = saved && saved.cells.length > 0 ? saved.cells : [{ symbol: urlKey, tf }];
  // FD-CHARTOWN §4: a chart saved before (or the first one) gets the common indicators: nothing changes on screen.
  const owned = start.map((c) => (c.own ? c : { ...c, own: common }));
  const { cells, active } = resizeCells(owned, def.count, saved?.active ?? 0);
  const out = cells.map((c, i) => (i === active || sync.symbol ? { ...c, symbol: urlKey } : c));
  return { id: def.id, cells: out, active };
}

/**
 * FD-LAYOUTPROFILES §1: a tab's own layout again (a reload, back from another page): as it was, the active one clamped
 * to the shown charts; an address naming another symbol (typed, a link in the same tab) puts it on the active chart (with
 * the symbol synced, on all of them), as a change of address does.
 */
export function atAddress(l: ScreenLayout, urlKey: string, sync: Pick<LayoutSync, 'symbol'>): ScreenLayout {
  const def = layoutById(l.id) ?? layoutById(DEFAULT_LAYOUT_ID)!;
  const { cells, active } = resizeCells(l.cells, def.count, l.active);
  if (cells[active]?.symbol === urlKey) return { id: def.id, cells, active };
  return { id: def.id, cells: cells.map((c, i) => (i === active || sync.symbol ? { ...c, symbol: urlKey } : c)), active };
}

/** Same layout, charts (their indicators too) and active one (what is saved already). */
export const sameLayout = (a: ScreenLayout, b: SavedLayout | undefined): boolean =>
  !!b &&
  a.id === b.id &&
  a.active === b.active &&
  a.cells.length === b.cells.length &&
  a.cells.every((c, i) => c.symbol === b.cells[i]?.symbol && c.tf === b.cells[i]?.tf && sameOwn(c.own, b.cells[i]?.own));

/** FD-CHARTOWN: a chart's own part changed (`place`: its index in the layout, the hidden ones too). */
export function withOwnPart(now: ScreenLayout, place: number, part: OwnPart, common: ChartOwn): ScreenLayout {
  const c = now.cells[place];
  if (!c) return now;
  const merged = mergeOwn(c.own ?? common, part);
  // As the server keeps it (its defaults filled in): the saved layout and the screen's compare equal.
  const parsed = chartOwnSchema.safeParse(merged);
  const own = parsed.success ? parsed.data : merged;
  return { ...now, cells: now.cells.map((x, i) => (i === place ? { ...x, own } : x)) };
}

/**
 * Another layout chosen (FD-TVLAYOUT §2): the charts kept in order; a smaller one hides the last, a larger one brings
 * them back (FIX-LAYOUTKEEP); places never used get the active one's.
 */
export function chooseLayout(now: ScreenLayout, id: string): ScreenLayout {
  const def = layoutById(id);
  if (!def) return now;
  const { cells, active } = resizeCells(now.cells, def.count, now.active);
  return { id: def.id, cells, active };
}

/** A timeframe for the active chart; with the interval synced, for all of them (the hidden ones too). */
export function withTimeframe(now: ScreenLayout, tf: Timeframe, synced: boolean): ScreenLayout {
  return { ...now, cells: now.cells.map((c, i) => (synced || i === now.active ? { ...c, tf } : c)) };
}
