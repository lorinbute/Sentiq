// FD-CHARTOWN, TD-CHARTOWN §1: what is each chart's own in a layout of the Charts screen: its indicators (which are on
// it, the other indicators' inputs and styles, the panes' order and heights, the legend folded) and „Pozițiile mele”.
// The settings' `charts` keys and `studies` are the common ones: the active chart's, as `market.defaultTf` is its
// timeframe (a chart opened over a page, an older client and a new chart read them). Slingshot's, the LMA's and
// [DE] VWAP's inputs stay common (the user: „Rămân comune”: the bots and the signals read them).
import { z } from 'zod';
import { STUDY_MAX, studiesSchema, type Study } from './studies.ts';

/** The `charts` keys that are each chart's own (the others, `symbol`, `logScale`, `listId`, stay common). */
export const chartOwnPrefsShape = {
  showPositions: z.boolean().default(true),
  showLma: z.boolean().default(true),
  /** Slingshot drawn on the chart (FD-CHARTFAV §1); the panels below the chart stay. */
  showSlingshot: z.boolean().default(true),
  /** On the chart but not drawn, hidden with the legend's eye (FD-PREMIUMHIDE). */
  slingshotHidden: z.boolean().default(false),
  lmaHidden: z.boolean().default(false),
  /** FD-VWAPIND: [DE] VWAP on the chart (added from the Premium list), and hidden with the legend's eye. */
  showVwap: z.boolean().default(false),
  vwapHidden: z.boolean().default(false),
  /** The price pane's list of indicators folded under the status line; they stay drawn (FD-LEGENDCOLLAPSE). */
  legendCollapsed: z.boolean().default(false),
  /** Share of the chart height given to the LMA pane. */
  lmaPane: z.number().min(0.1).max(0.7).default(0.25),
  /**
   * The panes below the price in the order set with the legend's ↑ / ↓ (FD-PANEORDER): 'lma' and the uids of the
   * indicators with a pane of their own; the ones not listed follow in the default order. Empty: never moved.
   */
  paneOrder: z
    .array(z.string().regex(/^(lma|[a-z0-9]{6,24})$/))
    .max(STUDY_MAX + 1)
    .default([]),
} as const;

export type ChartOwnKey = keyof typeof chartOwnPrefsShape;
export const CHART_OWN_KEYS = Object.keys(chartOwnPrefsShape) as ChartOwnKey[];
const OWN_KEY_SET = new Set<string>(CHART_OWN_KEYS);

const chartOwnPrefsSchema = z.object(chartOwnPrefsShape).strict();
export type ChartOwnPrefs = z.infer<typeof chartOwnPrefsSchema>;

/** A chart's own part of the settings, kept in its cell of the layout. */
export const chartOwnSchema = z
  .object({
    charts: chartOwnPrefsSchema.prefault({}),
    studies: studiesSchema.default([]),
  })
  .strict();
export type ChartOwn = z.infer<typeof chartOwnSchema>;

/** What `ownOf` reads: the settings' `charts` (all its keys, or an older server's few) and `studies`. */
export interface OwnSource {
  charts?: Partial<Record<string, unknown>> | null;
  studies?: readonly Study[] | null;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The common indicators (the settings'), as a chart's own: what a chart without its own shows, what it starts with. */
export function ownOf(s: OwnSource | null | undefined): ChartOwn {
  const charts: Record<string, unknown> = {};
  const from = isObj(s?.charts) ? s.charts : {};
  for (const k of CHART_OWN_KEYS) if (from[k] !== undefined) charts[k] = from[k];
  const r = chartOwnSchema.safeParse({ charts, studies: s?.studies ?? [] });
  if (r.success) return r.data;
  // A part that does not parse (an older server's value) falls back alone.
  const c = chartOwnPrefsSchema.safeParse(charts);
  const st = studiesSchema.safeParse(s?.studies ?? []);
  return { charts: c.success ? c.data : chartOwnPrefsSchema.parse({}), studies: st.success ? st.data : [] };
}

/** The settings as a chart sees them: its own keys over the common ones (none of its own: the common ones). */
export function withOwn<T extends OwnSource>(s: T, own: ChartOwn | null | undefined): T {
  if (!own) return s;
  return { ...s, charts: { ...(isObj(s.charts) ? s.charts : {}), ...own.charts }, studies: own.studies };
}

/** A change to a chart's own part: some of its `charts` keys, its whole `studies`. */
export interface OwnPart {
  charts?: Partial<ChartOwnPrefs>;
  studies?: Study[];
}

/**
 * A settings change split: the chart's own part (its `charts` keys, `studies`) and the rest (null: nothing). The rest
 * keeps every other key, `charts`' common ones (`logScale`…) included.
 */
export function splitOwn(patch: Record<string, unknown>): { own: OwnPart | null; rest: Record<string, unknown> | null } {
  const own: OwnPart = {};
  const rest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) {
    if (k === 'studies') own.studies = v as Study[];
    else if (k === 'charts' && isObj(v)) {
      const mine: Record<string, unknown> = {};
      const common: Record<string, unknown> = {};
      for (const [ck, cv] of Object.entries(v)) (OWN_KEY_SET.has(ck) ? mine : common)[ck] = cv;
      if (Object.keys(mine).length) own.charts = mine as Partial<ChartOwnPrefs>;
      if (Object.keys(common).length) rest.charts = common;
    } else rest[k] = v;
  }
  return { own: own.charts || own.studies ? own : null, rest: Object.keys(rest).length ? rest : null };
}

/** A chart's own part changed: its `charts` keys merged, its `studies` replaced. */
export function mergeOwn(own: ChartOwn, part: OwnPart): ChartOwn {
  return { charts: part.charts ? { ...own.charts, ...part.charts } : own.charts, studies: part.studies ?? own.studies };
}

/** The settings patch that makes a chart's own part the common one (the active chart's mirror). */
export const commonPatch = (own: ChartOwn): { charts: ChartOwnPrefs; studies: Study[] } => ({ charts: { ...own.charts }, studies: own.studies });

/** Deep equality of JSON values, the keys' order aside (a server's answer and a page's object list them differently). */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((x, i) => sameJson(x, b[i]));
  }
  if (!isObj(a) || !isObj(b)) return false;
  const ka = Object.keys(a).filter((k) => a[k] !== undefined);
  const kb = Object.keys(b).filter((k) => b[k] !== undefined);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => sameJson(a[k], b[k]));
}

/** Two charts' own parts the same (absent: the same as absent only). */
export const sameOwn = (a: ChartOwn | null | undefined, b: ChartOwn | null | undefined): boolean => (a && b ? sameJson(a, b) : !a && !b);
