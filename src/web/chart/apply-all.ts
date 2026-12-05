// FD-INDTEMPLATES §3 and §5: an indicator's settings given to a copy of it (a template), and „Aplică pe toate
// graficele”: given to every copy of it on every chart of both layouts (the wide screens' and the phones'), the charts
// a smaller layout hides included (the user: „5. a”; „dacă e de 2 ori normal că ambele”). A standard indicator's
// settings are its inputs, its style, its eye and its pane's height (the user: „2. b”); a premium one's on a chart are
// its eye and (the LMA) its pane's share (its inputs are common to every chart). A copy keeps its uid; a chart keeps its
// panes' order. Shared by the site's ChartScreen and the iOS app's grid (ios-core).
import type { ChartOwn, ChartOwnPrefs } from '../../shared/chart-own.ts';
import type { PremiumChart } from '../../shared/indicator-templates.ts';
import type { SavedLayout } from '../../shared/layouts.ts';
import type { PremiumKey, Study, StudyId } from '../../shared/studies.ts';

export type StudyLook = Pick<Study, 'inputs' | 'plots' | 'hlines' | 'fills' | 'visible' | 'height'>;

/** A copy's settings (no key left undefined: a template is compared and saved whole). */
export function lookOf(s: StudyLook): StudyLook {
  const out: StudyLook = { inputs: { ...s.inputs }, visible: s.visible };
  if (s.plots) out.plots = s.plots;
  if (s.hlines) out.hlines = s.hlines;
  if (s.fills) out.fills = s.fills;
  if (s.height !== undefined) out.height = s.height;
  return out;
}

/** `s` with `look` in place of its settings; its uid and id stay. */
export const withLook = (s: Study, look: StudyLook): Study => ({ uid: s.uid, id: s.id, ...lookOf(look) });

/** The chart prefs of a premium indicator: on the chart, hidden (the legend's eye). */
export const PREMIUM_PREF_KEYS: Record<PremiumKey, { show: 'showSlingshot' | 'showLma' | 'showVwap'; hidden: 'slingshotHidden' | 'lmaHidden' | 'vwapHidden' }> = {
  slingshot: { show: 'showSlingshot', hidden: 'slingshotHidden' },
  lma: { show: 'showLma', hidden: 'lmaHidden' },
  devwap: { show: 'showVwap', hidden: 'vwapHidden' },
};

/** A premium indicator's part of a chart, as its prefs hold it. */
export function premiumChartOf(key: PremiumKey, prefs: Partial<ChartOwnPrefs> | undefined): PremiumChart {
  const out: PremiumChart = { hidden: prefs?.[PREMIUM_PREF_KEYS[key].hidden] === true };
  if (key === 'lma' && typeof prefs?.lmaPane === 'number') out.pane = prefs.lmaPane;
  return out;
}

/** The chart prefs that give a premium indicator `chart` (its eye; the LMA's pane when the template has one). */
export function premiumChartPrefs(key: PremiumKey, chart: PremiumChart): Partial<ChartOwnPrefs> {
  const out: Partial<ChartOwnPrefs> = { [PREMIUM_PREF_KEYS[key].hidden]: chart.hidden };
  if (key === 'lma' && chart.pane !== undefined) out.lmaPane = chart.pane;
  return out;
}

/** What „Aplică pe toate graficele” gives: a standard indicator's settings, or a premium one's part of a chart. */
export type Everywhere = { kind: 'study'; id: StudyId; look: StudyLook } | { kind: 'premium'; key: PremiumKey; chart: PremiumChart };

/** A chart's own part with `what` given, or null when the chart does not have the indicator. */
export function onOwn(own: ChartOwn, what: Everywhere): ChartOwn | null {
  if (what.kind === 'premium') {
    if (own.charts[PREMIUM_PREF_KEYS[what.key].show] !== true) return null;
    return { ...own, charts: { ...own.charts, ...premiumChartPrefs(what.key, what.chart) } };
  }
  if (!own.studies.some((s) => s.id === what.id)) return null;
  return { ...own, studies: own.studies.map((s) => (s.id === what.id ? withLook(s, what.look) : s)) };
}

/**
 * A layout with `what` given on each of its charts that has the indicator. A chart without its own indicators shows the
 * common ones (`common`): it gets them as its own when they have it, as the screen would give them when it opens.
 * `count`: the charts that have the indicator.
 */
export function onLayout(layout: SavedLayout, common: ChartOwn, what: Everywhere): { layout: SavedLayout; count: number } {
  let count = 0;
  const cells = layout.cells.map((c) => {
    const next = onOwn(c.own ?? common, what);
    if (!next) return c;
    count += 1;
    return { ...c, own: next };
  });
  return { layout: { ...layout, cells }, count };
}

/** The note after „Aplică pe toate graficele” (`n`: the charts that have the indicator, this one included). */
export const appliedNote = (n: number): string => (n > 1 ? `Aplicat pe ${n}${n >= 20 ? ' de' : ''} grafice.` : 'Niciun alt grafic nu are acest indicator; setările au fost salvate pe acesta.');
