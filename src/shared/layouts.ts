// FD-TVLAYOUT §2: the layouts of the Charts screen, as TradingView's popover has them (read from its capture of 3 Dec
// 2026), up to 9 charts: rows 1–9, 46 in all. Each is a tree of columns and rows; the charts are its leaves, numbered in
// the tree's order (left to right, top to bottom). The settings keep the layout, each chart's symbol and timeframe.
import { z } from 'zod';
import { TIMEFRAMES } from './time.ts';
import { chartOwnSchema } from './chart-own.ts';

export type LayoutNode = { kind: 'cell' } | { kind: 'cols' | 'rows'; parts: { w: number; node: LayoutNode }[] };

const C: LayoutNode = { kind: 'cell' };
type Part = LayoutNode | [number, LayoutNode];
const part = (x: Part) => (Array.isArray(x) ? { w: x[0], node: x[1] } : { w: 1, node: x });
const cols = (...xs: Part[]): LayoutNode => ({ kind: 'cols', parts: xs.map(part) });
const rows = (...xs: Part[]): LayoutNode => ({ kind: 'rows', parts: xs.map(part) });
const times = (n: number, x: LayoutNode = C): LayoutNode[] => Array.from({ length: n }, () => x);
const colsOf = (n: number) => cols(...times(n));
const rowsOf = (n: number) => rows(...times(n));

/** By count, in the popover's order. The ids are `<count>-<place>` ("4-1" is 2×2). */
const BY_COUNT: Record<number, LayoutNode[]> = {
  1: [C],
  2: [colsOf(2), rowsOf(2)],
  3: [colsOf(3), rowsOf(3), cols(C, rowsOf(2)), cols(rowsOf(2), C), rows(colsOf(2), C), rows(C, colsOf(2))],
  4: [
    rows(colsOf(2), colsOf(2)),
    rowsOf(4),
    colsOf(4),
    cols(C, rowsOf(3)),
    cols(rowsOf(3), C),
    rows(C, colsOf(3)),
    rows(colsOf(3), C),
    cols([2, C], [2, C], [3, rowsOf(2)]),
    cols([3, rowsOf(2)], [2, C], [2, C]),
    rows([2, colsOf(2)], C, C),
  ],
  5: [
    rows(C, colsOf(4)),
    colsOf(5),
    rowsOf(5),
    cols(C, rowsOf(4)),
    cols(rowsOf(4), C),
    rows(colsOf(2), colsOf(3)),
    rows(colsOf(3), colsOf(2)),
    rows(colsOf(4), C),
    cols(C, C, [2, rowsOf(3)]),
    cols([2, rowsOf(3)], C, C),
  ],
  6: [rows(colsOf(3), colsOf(3)), colsOf(6), rowsOf(6), rows(colsOf(2), colsOf(2), colsOf(2)), rows(colsOf(2), colsOf(4)), rows(colsOf(4), colsOf(2))],
  7: [rows(colsOf(4), colsOf(3)), colsOf(7), cols(C, rowsOf(6))],
  8: [rows(colsOf(4), colsOf(4)), rows(...times(4, colsOf(2))), colsOf(8), rowsOf(8)],
  9: [rows(...times(3, colsOf(3))), rows(colsOf(5), colsOf(4)), colsOf(9), rowsOf(9)],
};

export function cellCount(n: LayoutNode): number {
  return n.kind === 'cell' ? 1 : n.parts.reduce((s, p) => s + cellCount(p.node), 0);
}

export interface LayoutDef {
  id: string;
  count: number;
  node: LayoutNode;
}

export const LAYOUTS: readonly LayoutDef[] = Object.entries(BY_COUNT).flatMap(([count, nodes]) => nodes.map((node, i) => ({ id: `${count}-${i + 1}`, count: Number(count), node })));
const BY_ID = new Map(LAYOUTS.map((l) => [l.id, l]));
export const layoutById = (id: string): LayoutDef | undefined => BY_ID.get(id);

/** The most charts on a screen; on a phone (site under 768 px, iPhone; the user: „cel mult 2–4”). */
export const LAYOUT_MAX = 9;
export const PHONE_LAYOUT_MAX = 4;
export const DEFAULT_LAYOUT_ID = '1-1';

/** Where each chart sits, as fractions of the screen (x, y, w, h), in the charts' order. */
export interface CellRect {
  x: number;
  y: number;
  w: number;
  h: number;
}
export function cellRects(node: LayoutNode, box: CellRect = { x: 0, y: 0, w: 1, h: 1 }): CellRect[] {
  if (node.kind === 'cell') return [box];
  const total = node.parts.reduce((s, p) => s + p.w, 0);
  let at = 0;
  return node.parts.flatMap((p) => {
    const f0 = at / total;
    at += p.w;
    const f = p.w / total;
    const sub = node.kind === 'cols' ? { x: box.x + box.w * f0, y: box.y, w: box.w * f, h: box.h } : { x: box.x, y: box.y + box.h * f0, w: box.w, h: box.h * f };
    return cellRects(p.node, sub);
  });
}

/**
 * The pair of a crypto chart ("BTC/USDT"), since FD-SENTIQ a stock ("stock:AAPL"), since FD-INDICES an index
 * ("index:SPX"): `charts.symbol`, the drawings' symbols and each chart of a layout (settings.ts re-exports it).
 */
export const CHART_SYMBOL_RE = /^(?:[A-Z0-9][A-Z0-9._-]{0,29}\/[A-Z0-9]{1,15}|stock:[A-Z][A-Z0-9.-]{0,9}|index:[A-Z]{2,6})$/;

/**
 * A chart of a layout: its symbol (a key as `charts.symbol`) and timeframe; FD-CHARTOWN: its own indicators and
 * „Pozițiile mele” (absent in a layout saved before: the common ones, given to it when the screen opens).
 */
export const layoutCellSchema = z.object({ symbol: z.string().regex(CHART_SYMBOL_RE), tf: z.enum(TIMEFRAMES), own: chartOwnSchema.optional() }).strict();
export type LayoutCell = z.infer<typeof layoutCellSchema>;

const layoutSchemaFor = (max: number) =>
  z
    .object({
      id: z.string().refine((id) => (layoutById(id)?.count ?? Infinity) <= max, 'aranjare necunoscută'),
      /**
       * Each chart's symbol and timeframe, in the layout's order; fewer than its charts: the rest copy the active one.
       * More than its charts (FIX-LAYOUTKEEP): those a smaller layout hides, kept for a larger one.
       */
      cells: z.array(layoutCellSchema).max(max),
      active: z
        .number()
        .int()
        .min(0)
        .max(max - 1),
    })
    .strict();

export const DEFAULT_LAYOUT = { id: DEFAULT_LAYOUT_ID, cells: [], active: 0 };

/**
 * FD-TVLAYOUT §2: TradingView's „Sync in layout” (no „Date range”: no 1D / 5D / All bar here). FD-CHARTOWN §3: the
 * interval off (the user: „nu vreau ca toate graficele să își actualizeze time frame-ul în același timp”).
 */
export const layoutSyncSchema = z
  .object({
    symbol: z.boolean().default(false),
    interval: z.boolean().default(false),
    crosshair: z.boolean().default(false),
    time: z.boolean().default(false),
  })
  .strict();

/** The settings' `chartLayouts`: one layout for wide screens (and the iPad), one for phones; the sync switches. */
export const chartLayoutsSchema = z
  .object({
    wide: layoutSchemaFor(LAYOUT_MAX).default(DEFAULT_LAYOUT),
    phone: layoutSchemaFor(PHONE_LAYOUT_MAX).default(DEFAULT_LAYOUT),
    sync: layoutSyncSchema.prefault({}),
  })
  .strict();
export type ChartLayouts = z.infer<typeof chartLayoutsSchema>;
export type SavedLayout = ChartLayouts['wide'];
export type LayoutSync = ChartLayouts['sync'];

/** A stored layout with each chart's `own` that does not parse taken out (anything else left as it is). */
function withoutBadOwn(layout: unknown): unknown {
  if (typeof layout !== 'object' || layout === null || Array.isArray(layout)) return layout;
  const l = layout as Record<string, unknown>;
  if (!Array.isArray(l.cells)) return layout;
  return {
    ...l,
    cells: l.cells.map((c: unknown) => {
      if (typeof c !== 'object' || c === null || !('own' in c)) return c;
      const { own, ...rest } = c as Record<string, unknown>;
      return chartOwnSchema.safeParse(own).success ? c : rest;
    }),
  };
}

/** What stored layouts keep when they no longer parse whole: each part that does. */
export function salvageChartLayouts(stored: unknown): ChartLayouts {
  const base = chartLayoutsSchema.parse({});
  if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return base;
  const s = stored as Record<string, unknown>;
  const pick = <K extends keyof ChartLayouts>(key: K): ChartLayouts[K] => {
    const r = chartLayoutsSchema.safeParse({ [key]: s[key] });
    if (r.success) return r.data[key];
    // FD-CHARTOWN: a chart's indicators that no longer parse are dropped alone (it shows the common ones).
    const again = chartLayoutsSchema.safeParse({ [key]: withoutBadOwn(s[key]) });
    return again.success ? again.data[key] : base[key];
  };
  return { wide: pick('wide'), phone: pick('phone'), sync: pick('sync') };
}

/**
 * FD-TVLAYOUT §2: the charts of a layout of `count`, the first `count` shown. FIX-LAYOUTKEEP (the user: „fiecare layout
 * change trebuie să țină minte ce simboluri s-au folosit ultima dată”): every chart is kept, those a smaller layout
 * hides too, and a larger one brings them back with their symbol and timeframe; only places never used copy the active
 * one. The active one is clamped to the shown ones.
 */
export function resizeCells(cells: readonly LayoutCell[], count: number, active: number): { cells: LayoutCell[]; active: number } {
  const from = cells[Math.min(Math.max(active, 0), cells.length - 1)];
  const out = cells.slice();
  while (from && out.length < count) out.push({ ...from });
  return { cells: out, active: active >= 0 && active < count ? active : 0 };
}
