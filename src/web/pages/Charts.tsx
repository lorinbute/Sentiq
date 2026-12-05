import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate, useParams } from 'react-router';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import type { IndicatorResult } from 'oakscriptjs';
import { clsx } from 'clsx';
import type { ZodType } from 'zod';
import { ArrowDownUp, ArrowRightLeft, Bell, Bot, ListChecks, RotateCcw, Settings as Cog, SlidersHorizontal, Sparkles, Trash2, X } from 'lucide-react';
import type { AccountView, CandlesResult, Portfolio, StockQuoteRow } from '../../shared/api-types.ts';
import type { BotLevel } from '../../shared/bot.ts';
import { DEFAULT_SLINGSHOT_PARAMS, SIGNAL_SIZE_NAMES, SLINGSHOT_SHORT_TITLE, SLINGSHOT_TITLE, SLINGSHOT_VERSION, slingshotParamsSchema, type SlingshotParams } from '../../shared/indicator/params.ts';
import {
  DEFAULT_LMA_PARAMS,
  effectiveLmaParams,
  LMA_MA_TYPES,
  LMA_PRESET_VALUES,
  LMA_PRESETS,
  LMA_SHORT_TITLE,
  LMA_TITLE,
  LMA_TOOLTIPS,
  lmaParamsSchema,
  type LmaParams,
} from '../../shared/indicator/lma-params.ts';
import { rgbaCss, runLma } from '../../shared/indicator/lma.ts';
import { htfCandleCount, runSlingshot, type SlingshotAlert, type SlingshotSignal } from '../../shared/indicator/slingshot.ts';
import { TIMEFRAMES, tfSeconds, type Timeframe } from '../../shared/time.ts';
import type { ModifyStepPlan } from '../../shared/trading.ts';
import { CHART_SYMBOL_RE, type Settings, type SettingsView } from '../../shared/settings.ts';
import { STUDY_MAX, type FavoriteId, type Study, type StudyId, type StudyMemoryEntry } from '../../shared/studies.ts';
import { DEFAULT_CHART_STYLE, type ChartLineStyle, type ChartStyle } from '../../shared/chart-style.ts';
import { api, ApiError, errorMessage, qs } from '../api.ts';
import { CandleChart, DEFAULT_PANE_FACTOR, type PriceLineSpec, type StudyDraw } from '../chart/CandleChart.tsx';
import { lmaHlines, lmaScriptLineColors } from '../chart/lma-lines.ts';
import { arrangePanes, movePane } from '../chart/pane-order.ts';
import { modalOpen } from '../chart/fullscreen.ts';
import { stockChangeLabel, stockHeaderPrice } from '../chart/stock-quote.ts';
import { useTradeEndSound } from '../chart/useTradeEndSound.ts';
import { ChartScreen, type CellCtl } from './ChartScreen.tsx';
import { keyOf } from '../chart/layout-cells.ts';
import { useDrawings } from '../chart/useDrawings.ts';
import type { Drawing } from '../../shared/drawings.ts';
import { BAR_BTN, BAR_ICON, BAR_ON, BAR_PRIMARY, BAR_SEP, TOOL_BTN } from '../components/chart-bar.ts';
import { PNL_COLORS, PNL_COLORS_LIGHT, tradeLinesOf } from '../chart/pnl.ts';
import { botLinesOf, onChart, withoutDuplicates, stillHeld } from '../chart/bot-lines.ts';
import { chartPortfolio, chartQuote, holdsOnChart } from '../chart/chart-accounts.ts';
import {
  anchorOf,
  botDraftOf,
  draftGroups,
  draftTicket,
  isDraggable,
  lineActionOf,
  lineCloses,
  liveDrafts,
  sentLevels,
  withDrafts,
  withSent,
  type AccountLine,
  type Drafts,
  type SentLevel,
} from '../chart/trade-drafts.ts';
import { chartLineOf, labelText, lineColor, TRADE_COLORS, TRADE_COLORS_LIGHT } from '../chart/trade-labels.ts';
import { LineActionDialog, type LineAction } from '../components/LineActionDialog.tsx';
import { entryBasisOf, stepImpact } from '../components/modify-seeds.ts';
import { BotDraftBar, BOX, TradeDraftBar } from '../components/TradeDraftBar.tsx';
import { canReverse, ReverseDialog } from '../components/ReverseDialog.tsx';
import { useTheme } from '../theme.ts';
import { saveSettingsPatch, type SettingsPatch } from '../chart/prefs.ts';
import { splitOwn } from '../../shared/chart-own.ts';
import { premiumPrefs, premiumState } from '../chart/premium.ts';
import {
  boxStyle,
  LMA_GROUPS,
  lmaLocked,
  PINE_STYLE,
  premiumCheck,
  premiumHostField,
  rowsOf,
  SLINGSHOT_GROUPS,
  VWAP_IND_GROUPS,
  VWAP_IND_INTRO,
  type FieldDef,
  type GroupDef,
} from '../chart/premium-form.ts';
import { DEFAULT_VWAP_IND_PARAMS, VWAP_IND_SHORT_TITLE, VWAP_IND_TITLE, vwapIndParamsSchema, type VwapIndParams } from '../../shared/indicator/vwap-params.ts';
import { runVwapIndicator } from '../../shared/indicator/vwap-indicator.ts';
import { SHARE_VWAP_ZONE, UTC_ZONE } from '../../shared/indicator/vwap.ts';
import { countRo, fmtAgo, fmtDateTime, fmtPct, fmtPrice } from '../format.ts';
import { chartPrecision, chartTimeZone, prevDayCloses } from '../chart/chart-look.ts';
import { ChartMenu, type ChartMenuItem } from '../components/ChartMenu.tsx';
import { ChartSettingsDialog } from '../components/ChartSettingsDialog.tsx';
import { ChartStatusLine, statusLineOn } from '../components/ChartStatusLine.tsx';
import { isMac } from '../components/CommandPalette.tsx';
import { chartPathOf, nearestTimeframe, rememberedPath } from '../chart/paths.ts';
import { INDEX_DELAY_NOTE, INDEX_TIMEFRAMES, INDICES, indexById, indexId, plainSymbol } from '../../shared/indices.ts';
import { useMarketSource, useRevealInRow, useSettings, useStocksInfo, useTz, useWatchlist } from '../hooks.ts';
import { ErrorNote, Loading, Panel, Toast, Warning, type ToastMessage } from '../components/ui.tsx';
import { OrderTicket, useTradingCaps, type TicketSeed } from '../components/OrderTicket.tsx';
import { BotsDialog } from '../components/bots/BotsDialog.tsx';
import { AiAdvice } from '../components/AiAdvice.tsx';
import { portfolioInterval } from '../portfolio-settle.ts';
import { useInUse } from '../presence.ts';
import { LIVE_EVERY_MS, withLiveTail } from '../chart/live.ts';
import type { BotSeed } from '../components/bots/bot-form.ts';
import { IndicatorPicker, PremiumBadge, type PremiumItem, type PremiumKey } from '../components/IndicatorPicker.tsx';
import { StudySettings } from '../components/StudySettings.tsx';
import { LEGEND_INPUTS, LEGEND_TITLE, LEGEND_VALUES, LegendButtons, LegendCollapse, LegendRow, StudyLegendRow, type PaneMoves } from '../components/StudyLegend.tsx';
import { STUDY_CATEGORIES, STUDY_META, studyMeta } from '../indicators/catalog-meta.ts';
import { legendParams, sanitizeInputs, type ChartInfo } from '../indicators/compute.ts';
import { useStudyRuntime, type StudyRuntime } from '../indicators/runtime.ts';
import { legendNumbers, styledEntry } from '../indicators/style.ts';
import { linkStyle } from '../indicators/color-links.ts';
import { chartOf, useStudies } from '../indicators/useStudies.ts';
import { fromMemory, memoryOf, rememberStudy } from '../indicators/memory.ts';
import { templateDeleted, templateSaved, templateWaiting, TEMPLATES_FULL, withoutTemplate, withTemplate, type PremiumChart, type StudyTemplate, type TemplateKey } from '../../shared/indicator-templates.ts';
import { appliedNote, lookOf, premiumChartOf, premiumChartPrefs } from '../chart/apply-all.ts';
import { TemplateMenu } from '../components/TemplateMenu.tsx';
import { ColorPicker } from '../components/ColorPicker.tsx';
import { InfoTip } from '../components/InfoTip.tsx';
import { AlertIcon, CoinLogo, OutcomeIcon } from '../components/icons.tsx';
import { useScrollLock } from '../scroll-lock.ts';
import { useVisibleArea } from '../visible-area.ts';
import { HLineSettings } from '../components/HLineSettings.tsx';
import { sendToHost, useEmbedCommands, useEmbedded, useHostReport } from '../embed.ts';
import { HostSetters, useHostForm, type HostField, type HostForm } from '../host-form.ts';
import { HLINE_DEFAULT_STYLE, HLINE_MAX, hlineVisibleOn, styleOf, type HLine, type HLineStyle } from '../../shared/hlines.ts';
import { ALERT_RO, collapseAlerts, EXCHANGE_NAME, MARKET_RO, OUTCOME_RO, reasonRo } from '../chart/signal-text.ts';
import { PREMIUM_ITEMS } from '../chart/premium.ts';
import { tabLayouts } from '../chart/tab-layout.ts';
import { useMediaQuery } from '../media.ts';

export { collapseAlerts } from '../chart/signal-text.ts';

/** The last non-null value seen (FD-CHARTSTEADY §1). */
function useLatched(value: string | null): string | null {
  const [kept, setKept] = useState(value);
  useEffect(() => {
    if (value !== null) setKept(value);
  }, [value]);
  return value ?? kept;
}

/**
 * A header value while a new symbol loads (FD-CHARTSTEADY §1): a grey dash over the previous symbol's text, kept
 * invisible so it holds the same width and the header does not change its lines twice.
 */
function Holding({ ghost, dash, start = false }: { ghost: string | null; dash: string; start?: boolean }) {
  if (!ghost) return <>{dash}</>;
  return (
    <span className="relative inline-flex">
      <span className="invisible">{ghost}</span>
      <span className={clsx('absolute inset-0 flex items-center', start ? 'justify-start' : 'justify-center')}>{dash}</span>
    </span>
  );
}

/** What Slingshot's and LMA's forms say above their fields. */
const TV_INTRO = 'Aceleași nume, limite și valori implicite ca în TradingView.';

function IndicatorForm<P extends Record<string, unknown>>({
  title,
  settingsKey,
  params,
  defaults,
  groups,
  schema,
  locked,
  intro = TV_INTRO,
  templates,
  chart,
  onSave,
  onApplyAll,
}: {
  /** Its name (the drawer's title; the app's sheet, FD-V3-S19). */
  title: string;
  settingsKey: 'indicator' | 'lma' | 'vwapInd';
  params: P;
  defaults: P;
  groups: GroupDef<P>[];
  schema: ZodType<P>;
  locked?: (draft: P) => Partial<P> | null;
  /** What it says above its fields (Slingshot's and LMA's: TradingView's names; [DE] VWAP's: its rules). */
  intro?: string;
  /** FD-INDTEMPLATES: its templates (whole settings, eye, the LMA's pane) and their saving. */
  templates: TemplatesOf<P>;
  /** Its eye and (the LMA) pane on this chart, as they are. */
  chart: PremiumChart;
  /** „Salvează”: the common settings and, from a template (null: none), its eye and pane on this chart. */
  onSave: (values: P, chart: PremiumChart | null) => Promise<unknown>;
  /** FD-INDTEMPLATES §5: the settings saved, its eye and pane on every chart that has it; resolves with their number. */
  onApplyAll?: (values: P, chart: PremiumChart) => Promise<number>;
}) {
  const [draft, setDraft] = useState<P>(params);
  const [invalid, setInvalid] = useState<string | null>(null);
  // FD-INDTEMPLATES: what a template did, in place of „Setările au fost salvate.”.
  const [note, setNote] = useState<string | null>(null);
  // FD-INDTEMPLATES §3 (the user: „2. b”): a template's eye and pane on this chart, waiting for „Salvează”.
  const [pending, setPending] = useState<{ template: string; chart: PremiumChart } | null>(null);
  // Reset the form only when the saved values really change (not when the settings are merely re-read).
  const savedKey = JSON.stringify(params);
  useEffect(() => {
    setDraft(params);
    setPending(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedKey]);
  const save = useMutation({
    mutationFn: (v: { values: P; all: boolean }): Promise<unknown> => (v.all && onApplyAll ? onApplyAll(v.values, pending?.chart ?? chart) : onSave(v.values, pending?.chart ?? null)),
    onSuccess: () => setPending(null),
  });
  const set = (k: keyof P, v: unknown) => setDraft((d) => ({ ...d, [k]: v }));
  const forced = locked?.(draft) ?? null;
  // The (i) shows the Pine tooltip on hover and on a click or a tap (FIX-INFOTIP); the same text stays the control's
  // description (`title`), so the field's name stays just its label.
  const tipIcon = (tip?: string) =>
    tip ? (
      // On the first line's middle, however the name wraps.
      <span className="flex h-[1lh] shrink-0 items-center">
        <InfoTip text={tip} />
      </span>
    ) : null;
  const renderField = (f: FieldDef<P>, inRow: boolean) => {
    const isForced = forced !== null && f.key in forced;
    // FD-VWAPIND: a field that does not matter now (a percent with the bands) is greyed and cannot change.
    const inactive = f.activeWhen ? !f.activeWhen(draft) : false;
    const v = isForced ? (forced as Record<string, unknown>)[f.key] : draft[f.key];
    const id = `${settingsKey}-${f.key}`;
    if (f.kind === 'bool') {
      // Checkboxes on the left of their label, as in TradingView.
      const lockedWhy = f.lockedWhen?.(draft) ?? null;
      const off = lockedWhy !== null || inactive;
      return (
        <div key={f.key} className="flex items-center justify-between gap-3 text-[13px]">
          <label htmlFor={id} className="flex min-w-0 items-center gap-2.5">
            {/* A long label wraps; the box keeps its size (it shrank at 320 px). */}
            <input id={id} type="checkbox" className="shrink-0" checked={Boolean(v)} disabled={off} title={lockedWhy ?? f.tip} onChange={(e) => set(f.key, e.target.checked)} />
            <span className={off ? 'text-faint' : 'text-muted'}>{f.label}</span>
            {tipIcon(f.tip)}
          </label>
        </div>
      );
    }
    if (f.kind === 'look') {
      // FD-STYLEUNIFY: [☐] Name ……… [colour · width · style] [size] [level]; on a phone the name wraps and the controls stay
      // on the right, the same on every row.
      const colorKey = f.color;
      const saved = colorKey ? draft[colorKey] : null;
      const color = colorKey ? String(saved ?? f.scriptColor?.(draft) ?? '#000000') : (f.swatch?.(draft) ?? '#000000');
      const level = f.value?.(draft);
      const name = (
        <>
          <span className="text-muted">{f.label}</span>
          {tipIcon(f.tip)}
        </>
      );
      return (
        <div key={f.key} className="flex items-center justify-between gap-3 text-[13px]">
          {f.toggle ? (
            <label htmlFor={`${id}-on`} className="flex min-w-0 items-start gap-2.5">
              <span className="flex h-[1lh] shrink-0 items-center">
                <input id={`${id}-on`} type="checkbox" checked={Boolean(draft[f.toggle])} title={f.tip} onChange={(e) => set(f.toggle as keyof P, e.target.checked)} />
              </span>
              <span className="flex min-w-0 items-start gap-1.5">{name}</span>
            </label>
          ) : (
            <span className="flex min-w-0 items-start gap-1.5">{name}</span>
          )}
          <span className="flex shrink-0 items-center gap-2">
            <ColorPicker
              id={id}
              label={f.label}
              value={color}
              onChange={colorKey ? (c) => set(colorKey, c) : undefined}
              colorNote={f.note}
              lineWidth={f.width ? Number(draft[f.width]) : undefined}
              onLineWidth={f.width ? (w) => set(f.width as keyof P, w) : undefined}
              lineStyle={f.style ? boxStyle(draft[f.style]) : undefined}
              onLineStyle={f.style ? (st) => set(f.style as keyof P, PINE_STYLE[st]) : undefined}
            />
            {f.size && (
              <select aria-label={`${f.label}: mărime`} value={String(draft[f.size])} onChange={(e) => set(f.size as keyof P, e.target.value)} className="w-[88px]">
                {SIGNAL_SIZE_NAMES.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            )}
            {level !== undefined && <span className="num w-10 text-right text-muted">{Number.isFinite(level) ? level : '—'}</span>}
          </span>
        </div>
      );
    }
    return (
      <label key={f.key} htmlFor={id} className={clsx('flex items-center gap-3 text-[13px]', !inRow && 'justify-between')}>
        <span className={clsx('inline-flex items-center gap-1.5', isForced || inactive ? 'text-faint' : 'text-muted')}>
          {f.label}
          {tipIcon(f.tip)}
          {isForced && <span className="text-[11.5px] text-faint">din preset</span>}
        </span>
        {f.kind === 'color' ? (
          <ColorPicker id={id} label={f.label} value={String(v)} onChange={(c) => set(f.key, c)} />
        ) : f.kind === 'select' ? (
          <select id={id} value={String(v)} title={f.tip} disabled={inactive} onChange={(e) => set(f.key, e.target.value)} className="w-40 disabled:opacity-60">
            {f.options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        ) : f.kind === 'text' ? (
          <input id={id} value={String(v)} maxLength={200} onChange={(e) => set(f.key, e.target.value)} className="w-40" />
        ) : (
          <input
            id={id}
            type="number"
            disabled={isForced || inactive}
            title={f.tip}
            step={f.kind === 'int' ? 1 : (f.step ?? 0.1)}
            min={f.min}
            max={f.max}
            value={Number.isFinite(v as number) ? (v as number) : ''}
            onChange={(e) => set(f.key, e.target.value === '' ? NaN : Number(e.target.value))}
            className="w-24 text-right disabled:opacity-60"
          />
        )}
      </label>
    );
  };
  /** „Salvează”: checked by the settings' schema, then saved (the drawer's button, the app's sheet). */
  const submit = () => {
    const r = premiumCheck(schema, draft, groups);
    if (!r.ok) {
      setInvalid(r.invalid);
      return;
    }
    setInvalid(null);
    setNote(null);
    save.mutate({ values: r.data, all: false });
  };
  /** The form's values checked (their problem shown); null when they cannot be saved. */
  const checked = (): P | null => {
    const r = premiumCheck(schema, draft, groups);
    if (!r.ok) {
      setInvalid(r.invalid);
      return null;
    }
    setInvalid(null);
    return r.data;
  };
  // FD-INDTEMPLATES §3 (the user: „1. la salvează”): the template in the form, its eye and pane waiting with it;
  // „Salvează” applies them (the common settings: the charts, Today, the alerts, the bots), with the usual checks.
  const applyTemplate = (name: string) => {
    const t = templates.list.find((x) => x.name === name);
    if (!t) return;
    setDraft(t.params);
    setPending({ template: t.name, chart: t.chart });
    setInvalid(null);
    save.reset();
    setNote(null);
  };
  // FD-INDTEMPLATES §5: the settings saved, its eye and pane on every chart that has it.
  const applyAll = () => {
    const values = checked();
    if (!values) return;
    setNote(null);
    save.mutate({ values, all: true }, { onSuccess: (n) => setNote(appliedNote(n as number)) });
  };
  const resetToDefaults = () => {
    setInvalid(null);
    setDraft(defaults);
    setPending(null);
  };

  // Sentiq.iOS FD-V3-S19: the same fields, values and setters as the drawer's, described for the app's native sheet.
  const embedded = useEmbedded();
  const host = new HostSetters();
  const hostField = (f: FieldDef<P>): HostField => premiumHostField(f, draft, forced, (k, fn) => host.add(`p:${k}`, (v) => setDraft((d) => fn(d, v))));
  const hostForm: HostForm | null = embedded
    ? {
        target: settingsKey === 'indicator' ? 'slingshot' : settingsKey === 'lma' ? 'lma' : 'devwap',
        title,
        premium: true,
        intro,
        groups: groups.map((g) => ({ title: g.title, fields: g.fields.map(hostField) })),
        invalid,
        error: save.isError ? errorMessage(save.error) : null,
        saving: save.isPending,
        saved: save.isSuccess && !save.isPending && !invalid,
      }
    : null;
  useHostForm(embedded, hostForm, host, {
    save: submit,
    defaults: resetToDefaults,
  });

  return (
    <form
      noValidate
      className="flex flex-1 flex-col overflow-y-auto overscroll-contain px-5 pt-4"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <p className="mb-4 text-[12.5px] text-faint">{intro}</p>
      {groups.map((g) => (
        <fieldset key={g.title} className="mb-5">
          <legend className="mb-2.5 text-[13.5px] font-semibold text-accent">{g.title}</legend>
          <div className="flex flex-col gap-2.5">
            {rowsOf(g.fields).map((row) =>
              row.length > 1 ? (
                <div key={row[0]?.key} className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  {row.map((f) => renderField(f, true))}
                </div>
              ) : (
                renderField(row[0] as FieldDef<P>, false)
              ),
            )}
          </div>
        </fieldset>
      ))}
      {invalid && <div className="mb-2 text-[13px] text-bear">{invalid}</div>}
      {save.isError && <div className="mb-2 text-[13px] text-bear">{errorMessage(save.error)}</div>}
      <div className="sticky bottom-0 z-10 -mx-5 mt-auto flex flex-col gap-2 border-t border-line bg-panel px-5 py-4">
        {/* FD-INDTEMPLATES: a template waiting for „Salvează”, said right above it in a quiet tone (not a success yet). */}
        {pending && !save.isPending && !invalid && !save.isSuccess && <p className="text-[13px] text-muted">{templateWaiting(pending.template)}</p>}
        {/* „Aplicat pe N grafice.”, a template saved or deleted, „Setările au fost salvate.”: in view on a long form too. */}
        {!save.isPending && !invalid && (note || save.isSuccess) && <p className="text-[13px] text-bull">{note ?? 'Setările au fost salvate.'}</p>}
        {/* FD-INDTEMPLATES: the templates and „Aplică pe toate graficele” above the save. */}
        <div className="flex flex-wrap items-center gap-2">
          <TemplateMenu
            names={templates.list.map((t) => t.name)}
            busy={save.isPending}
            onApply={applyTemplate}
            beforeSave={() => checked() !== null}
            onSave={async (name) => {
              const values = checked();
              if (!values) throw new Error('Valorile din formular nu sunt valide.');
              await templates.save({ name, params: values, chart: pending?.chart ?? chart });
              save.reset();
              setNote(templateSaved(name));
            }}
            onDelete={async (name) => {
              await templates.remove(name);
              save.reset();
              setNote(templateDeleted(name));
            }}
          />
          {onApplyAll && (
            <button type="button" className="btn" disabled={save.isPending} onClick={applyAll}>
              Aplică pe toate graficele
            </button>
          )}
        </div>
        <div className="flex gap-2">
          <button className="btn btn-primary" disabled={save.isPending}>
            Salvează
          </button>
          <button type="button" className="btn" onClick={resetToDefaults}>
            Valorile implicite
          </button>
        </div>
      </div>
    </form>
  );
}

/** FD-INDTEMPLATES: one premium indicator's templates as its form uses them. */
interface TemplatesOf<P> {
  list: readonly { name: string; params: P; chart: PremiumChart }[];
  save: (t: { name: string; params: P; chart: PremiumChart }) => Promise<unknown>;
  remove: (name: string) => Promise<unknown>;
}

/** FD-INDTEMPLATES: the account's templates, by indicator, and their saving (from the latest list: two quick saves count). */
interface TemplatesPanel {
  of: (id: TemplateKey) => readonly { name: string }[];
  save: (id: TemplateKey, t: { name: string }) => Promise<unknown>;
  remove: (id: TemplateKey, name: string) => Promise<unknown>;
}

/** FD-INDTEMPLATES: a premium indicator's part of this chart (its eye, the LMA's pane) and the saves of its form. */
interface PremiumPanel {
  chart: (key: PremiumKey) => PremiumChart;
  /** „Salvează”: the common settings and, from a template (null: none), its part of this chart, in one request. */
  save: (key: PremiumKey, values: Record<string, unknown>, chart: PremiumChart | null) => Promise<unknown>;
  /** „Aplică pe toate graficele” (a chart of the Charts screen only). */
  applyAll?: (key: PremiumKey, values: Record<string, unknown>, chart: PremiumChart) => Promise<number>;
}

/** The settings key of a premium indicator's common settings. */
const PREMIUM_SETTINGS_KEY = { slingshot: 'indicator', lma: 'lma', devwap: 'vwapInd' } as const;

/** What the settings panel shows: Slingshot, the LMA, [DE] VWAP, one indicator (by its uid) or one horizontal line (FD-HLINE). */
type DrawerTarget = 'slingshot' | 'lma' | 'devwap' | `study:${string}` | `hline:${string}`;

/** FD-HLINE §4: what the panel needs for a horizontal line. */
interface HLinePanel {
  /** The line as saved; undefined once it is gone from this symbol. */
  line: HLine | undefined;
  precision: number;
  template: HLineStyle | null;
  onDraft: (d: HLine) => void;
  onSave: (next: HLine) => Promise<unknown>;
  onSaveTemplate: (style: HLineStyle) => Promise<unknown>;
  onDelete: (id: string) => Promise<unknown>;
}

/** A new indicator's uid: 12 random characters [a-z0-9]. */
function newStudyUid(): string {
  const b = crypto.getRandomValues(new Uint8Array(12));
  return [...b].map((x) => '0123456789abcdefghijklmnopqrstuvwxyz'[x % 36]).join('');
}

/** Slingshot and LMA, with the PREMIUM tag (FD-INDICATORS §1); a tab of their own, alphabetical with the rest elsewhere (FD-PICKERSORT). */
const PREMIUM: PremiumItem[] = PREMIUM_ITEMS;

function SettingsDrawer({
  target,
  slingshot,
  lma,
  vwapInd,
  studies,
  runtime,
  onSaveStudy,
  onApplyAll,
  templates,
  premium,
  resultOf,
  hline,
  onClose,
}: {
  target: DrawerTarget;
  slingshot: SlingshotParams;
  lma: LmaParams;
  vwapInd: VwapIndParams;
  studies: readonly Study[];
  runtime: StudyRuntime | null;
  onSaveStudy: (next: Study) => Promise<unknown>;
  /** FD-INDTEMPLATES §5: „Aplică pe toate graficele” (a chart of the Charts screen only). */
  onApplyAll?: (next: Study) => Promise<number>;
  templates: TemplatesPanel;
  premium: PremiumPanel;
  /** An indicator's current result, for the fills its Style tab lists (FD-FILLS). */
  resultOf: (uid: string) => IndicatorResult | null;
  hline: HLinePanel;
  onClose: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  // Sentiq.iOS FD-V3-S19: in the app an indicator's settings are its native sheet: the panel stays hidden (its form keeps
  // the draft and the rules); a horizontal line keeps the panel.
  const native = useEmbedded() && !target.startsWith('hline:');
  // FD-SCROLLLOCK: the page behind the panel stays still (the chart beside it still zooms with the wheel).
  useScrollLock(!native);
  // FD-MODALFIT: above the on-screen keyboard while it is up.
  const area = useVisibleArea();
  useEffect(() => {
    // Dialog behaviour: focus moves into the panel, Escape closes it, focus returns to the opener.
    const opener = document.activeElement as HTMLElement | null;
    if (!native) requestAnimationFrame(() => panel.current?.querySelector<HTMLElement>('input, select, button[role="tab"]')?.focus());
    const onKey = (e: KeyboardEvent) => {
      // An Esc already used by something above the drawer (the ⌘K search) does not close it too, nor one meant for a
      // window opened from it (FIX-FSCONFIRM: „Șterge linia”'s question; its own Esc comes after this one).
      if (e.key === 'Escape' && !e.defaultPrevented && !modalOpen()) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      opener?.focus?.();
    };
  }, [onClose, native]);
  const study = target.startsWith('study:') ? studies.find((x) => x.uid === target.slice(6)) : undefined;
  const meta = study ? studyMeta(study.id) : undefined;
  const isLine = target.startsWith('hline:');
  // FD-INDTEMPLATES: a premium form's templates, its part of this chart and its saves.
  const premiumProps = <P,>(id: PremiumKey) => ({
    templates: {
      list: templates.of(id) as readonly { name: string; params: P; chart: PremiumChart }[],
      save: (t: { name: string; params: P; chart: PremiumChart }) => templates.save(id, t),
      remove: (name: string) => templates.remove(id, name),
    } satisfies TemplatesOf<P>,
    chart: premium.chart(id),
    onSave: (values: P, chart: PremiumChart | null) => premium.save(id, values as Record<string, unknown>, chart),
    ...(premium.applyAll ? { onApplyAll: (values: P, chart: PremiumChart) => premium.applyAll!(id, values as Record<string, unknown>, chart) } : {}),
  });
  const title = isLine ? 'Linie orizontală' : target === 'slingshot' ? SLINGSHOT_TITLE : target === 'lma' ? LMA_SHORT_TITLE : target === 'devwap' ? VWAP_IND_TITLE : (meta?.name ?? 'Indicator');
  return (
    // FD-CHARTAUDIT §2: top to bottom of the visible window (100vh is Safari's "large" screen on iOS: the buttons at the
    // bottom fell under it); the whole width on a phone.
    <aside
      ref={panel}
      role="dialog"
      aria-modal="false"
      className="panel fixed top-0 right-0 bottom-0 z-40 flex w-[400px] max-w-full flex-col rounded-none border-y-0 border-r-0 max-[440px]:w-full"
      style={native ? { ...area, display: 'none' } : area}
      aria-label={`Setările ${title}`}
    >
      <header className="flex items-center justify-between gap-3 border-b border-line px-5 py-4">
        <h2 className="flex min-w-0 items-center gap-2 text-[16px] font-semibold">
          <span className="truncate">{title}</span>
          {(target === 'slingshot' || target === 'lma' || target === 'devwap') && <PremiumBadge />}
        </h2>
        <button className="btn w-[38px] shrink-0 px-0" onClick={onClose} aria-label="Închide setările">
          <X size={16} aria-hidden />
        </button>
      </header>
      {isLine ? (
        hline.line ? (
          <HLineSettings
            key={hline.line.id}
            line={hline.line}
            precision={hline.precision}
            template={hline.template}
            onDraft={hline.onDraft}
            onSave={hline.onSave}
            onSaveTemplate={hline.onSaveTemplate}
            onDelete={() => hline.onDelete((hline.line as HLine).id)}
            onCancel={onClose}
          />
        ) : (
          <p className="px-5 py-4 text-[13.5px] text-faint">Linia nu mai e pe grafic.</p>
        )
      ) : target === 'slingshot' ? (
        <IndicatorForm
          key="slingshot"
          title={title}
          settingsKey="indicator"
          params={slingshot}
          defaults={DEFAULT_SLINGSHOT_PARAMS}
          groups={SLINGSHOT_GROUPS}
          schema={slingshotParamsSchema}
          {...premiumProps<SlingshotParams>('slingshot')}
        />
      ) : target === 'lma' ? (
        <IndicatorForm
          key="lma"
          title={title}
          settingsKey="lma"
          params={lma}
          defaults={DEFAULT_LMA_PARAMS}
          groups={LMA_GROUPS}
          schema={lmaParamsSchema}
          locked={lmaLocked}
          {...premiumProps<LmaParams>('lma')}
        />
      ) : target === 'devwap' ? (
        <IndicatorForm
          key="devwap"
          title={title}
          settingsKey="vwapInd"
          params={vwapInd}
          defaults={DEFAULT_VWAP_IND_PARAMS}
          groups={VWAP_IND_GROUPS}
          schema={vwapIndParamsSchema}
          intro={VWAP_IND_INTRO}
          {...premiumProps<VwapIndParams>('devwap')}
        />
      ) : !study || !meta ? (
        <>
          <p className="px-5 py-4 text-[13.5px] text-faint">Indicatorul nu mai e pe grafic.</p>
          {native && <HostFormNote target={target} title={title} text="Indicatorul nu mai e pe grafic." />}
        </>
      ) : !runtime ? (
        <div className="px-5">
          <Loading label="Se încarcă indicatorul…" />
          {native && <HostFormNote target={target} title={title} text="Se încarcă indicatorul…" />}
        </div>
      ) : (
        <StudySettings
          key={study.uid}
          name={meta.name}
          mod={runtime.STUDY_MODULES[study.id]}
          runtime={runtime}
          study={study}
          result={resultOf(study.uid)}
          onSave={onSaveStudy}
          templates={templates.of(study.id) as readonly StudyTemplate[]}
          onSaveTemplate={(t) => templates.save(study.id, t)}
          onDeleteTemplate={(name) => templates.remove(study.id, name)}
          onApplyAll={onApplyAll}
        />
      )}
    </aside>
  );
}

/** Sentiq.iOS FD-V3-S19: an indicator's sheet in the app that has no form to show (the indicator removed, still loading). */
function HostFormNote({ target, title, text }: { target: string; title: string; text: string }) {
  useHostForm(true, { target, title, premium: false, empty: text, groups: [] }, new HostSetters(), { save: () => undefined, defaults: () => undefined });
  return null;
}

/**
 * `shortColor`: the chart's SHORT label colour, so a SHORT row reads like its label (FD-SLINGSHOT34). A LONG uses the
 * theme's green: the indicator's neon one would vanish on the light theme (FD-THEME §1).
 */
/**
 * FD-TVLAYOUT §6: Slingshot's signals in the right panel (they were a table under the chart): the counts, then a row
 * per signal, newest first, with its side, time, entry, SL, TP and outcome.
 */
function SignalsList({
  signals,
  precision,
  tz,
  shortColor,
  forming,
}: {
  signals: SlingshotSignal[];
  precision: number;
  tz: string;
  shortColor: string;
  /** FD-SS34LIVE: a new signal of that side is forming, so its active one shows as invalidated, as on the chart. */
  forming: Record<SlingshotSignal['side'], boolean>;
}) {
  if (!signals.length) return <p className="text-[13px] text-faint">Niciun semnal în istoricul încărcat.</p>;
  const shown = (s: SlingshotSignal) => (s.outcome === 'active' && forming[s.side] ? 'invalidated' : s.outcome);
  const counts = signals.reduce<Record<string, number>>((a, s) => ((a[shown(s)] = (a[shown(s)] ?? 0) + 1), a), {});
  const pill = 'inline-flex h-[24px] items-center gap-1.5 rounded-full px-2.5 text-[12px]';
  return (
    <>
      <p className="flex flex-wrap gap-1.5 pb-2.5">
        <span className={clsx(pill, 'bg-panel-2')}>
          <span className="num font-[650]">{signals.length}</span> <span className="text-muted">{countRo(signals.length, 'semnal', 'semnale').replace(/^\d+ /, '')}</span>
        </span>
        <span className={clsx(pill, 'bg-bull/10 text-bull')}>
          <span className="num font-[650]">{counts.tp ?? 0}</span> TP atins
        </span>
        <span className={clsx(pill, 'bg-bear/10 text-bear')}>
          <span className="num font-[650]">{counts.sl ?? 0}</span> SL atins
        </span>
        {(counts.invalidated ?? 0) > 0 && (
          <span className={clsx(pill, 'bg-bear/10 text-bear')}>
            <span className="num font-[650]">{counts.invalidated}</span> invalidate
          </span>
        )}
        {(counts.active ?? 0) > 0 && (
          <span className={clsx(pill, 'bg-panel-2 text-text')}>
            <span className="num font-[650]">{counts.active}</span> active
          </span>
        )}
      </p>
      <ul className="-mx-3 divide-y divide-line-soft text-[13px]">
        {[...signals].reverse().map((s) => (
          <li key={`${s.side}-${s.bar}`} className="px-3 py-2">
            <div className="flex items-baseline justify-between gap-2">
              <span className="num min-w-0">
                <span className={clsx('mr-2 font-semibold', s.side === 'long' && 'text-bull')} style={s.side === 'short' ? { color: shortColor } : undefined}>
                  {s.side === 'long' ? 'LONG' : 'SHORT'}
                </span>
                {fmtDateTime(s.time, tz)}
                {s.provisional && <span className="ml-1 text-[11px] text-warn">neconfirmat</span>}
              </span>
              <span className={clsx('inline-flex shrink-0 items-center gap-1 text-[12.5px] font-semibold', shown(s) === 'tp' ? 'text-bull' : shown(s) === 'active' ? 'text-text' : 'text-bear')}>
                <OutcomeIcon outcome={shown(s)} />
                {OUTCOME_RO[shown(s)]}
              </span>
            </div>
            <div className="num mt-0.5 flex flex-wrap gap-x-3 text-[12.5px] text-muted">
              <span title={s.side === 'long' ? 'Minimul V2' : 'Maximul V2'}>Intrare {fmtPrice(s.entry, precision)}</span>
              <span className="text-bear">SL {fmtPrice(s.sl, precision)}</span>
              <span className="text-bull">TP {fmtPrice(s.tp, precision)}</span>
            </div>
            {(s.outcomeReason || shown(s) !== s.outcome || s.closedTime) && (
              <div className="mt-0.5 text-[12px] text-faint">
                {s.outcomeReason ? reasonRo(s) : shown(s) !== s.outcome ? 'semnal nou în formare' : ''}
                {s.closedTime && (
                  <span className="num">
                    {s.outcomeReason || shown(s) !== s.outcome ? ' · ' : ''}
                    {fmtDateTime(s.closedTime, tz)}
                  </span>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

/**
 * The trades on this chart's asset across the accounts that can hold it (FD-PNL): entries, liquidations, SL / TP with
 * their PnL, the PnL now, the other open orders (FD-ORDEREDIT: with their attached TP / SL), each with its account.
 */
function useTradeLines(symbol: string, show: boolean, lastPrice: number | null, stock: boolean): { lines: AccountLine[]; portfolios: Map<number, Portfolio> } {
  const accounts = useQuery({ queryKey: ['accounts'], queryFn: () => api.get<AccountView[]>('/api/accounts'), staleTime: 60_000, enabled: show });
  // Only the accounts that can hold this chart's asset: brokers for a share, exchanges for a coin (their APIs have limits);
  // FD-ETOROCRYPTO: on a coin, a broker that trades coins too (eToro).
  const relevant = (accounts.data ?? []).filter((a) => holdsOnChart(a, stock));
  const portfolios = useQueries({
    queries: (show ? relevant : []).map((a) => ({
      queryKey: ['portfolio', a.id],
      queryFn: () => api.get<Portfolio>(`/api/portfolio/${a.id}`),
      // FIX-SLTPDUP: every few seconds while the account settles after a trading action; FIX-BOT5S: every 5 s.
      refetchInterval: () => portfolioInterval(a.id, 5_000),
    })),
  });
  // FIX-BOTLEVELS: the levels the real bots keep (no orders at the platform), read as often as the bots run. A server
  // from before answers 4xx: asking again does not help, and the chart shows what it did.
  const botLevels = useQuery({
    queryKey: ['bot-levels'],
    queryFn: () => api.get<BotLevel[]>('/api/bots/levels'),
    enabled: show && relevant.length > 0,
    // FIX-BOT5S: as often as the bots look.
    refetchInterval: 5_000,
    retry: (n, err) => !(err instanceof ApiError && err.status < 500) && n < 1,
  });
  // The lines' colours follow the theme (FD-THEME §1).
  const theme = useTheme();
  return useMemo(() => {
    const byAccount = new Map<number, Portfolio>();
    if (!show) return { lines: [], portfolios: byAccount };
    const colors = theme === 'light' ? PNL_COLORS_LIGHT : PNL_COLORS;
    const [base = '', quote = 'USDT'] = stock ? [symbol, 'USD'] : symbol.split('/');
    const lines: AccountLine[] = [];
    const several = relevant.length > 1;
    for (const p of portfolios) {
      const all = p.data;
      // Stocks come from brokers, coins from exchanges: a ticker can be both (COIN), the account kind decides.
      // FD-ETOROCRYPTO: a broker's coins (eToro) on a coin's chart only, in USD.
      const account = all ? accounts.data?.find((a) => a.id === all.accountId) : undefined;
      if (!all || !account || !holdsOnChart(account, stock)) continue;
      const d = chartPortfolio(all, stock);
      byAccount.set(account.id, d);
      const r = tradeLinesOf(
        {
          base,
          quote: chartQuote(d, stock, quote),
          lastPrice,
          positions: d.positions,
          balances: d.balances,
          orders: d.orders,
          account: several ? account.label : undefined,
          accountId: account.id,
          stock,
        },
        colors,
      );
      // FD-TRADEUI: the PnL now is in the entry's box (no line of its own).
      for (const l of r.lines) if (l.role !== 'pnl') lines.push({ ...l, account });
    }
    // FIX-BOTLEVELS: each shown account's bot levels on this asset (a level that is an order there already is drawn once).
    // FIX-BOTLEVELGONE: only while the account still holds the bot's position (a close shows at once).
    const levels = (botLevels.data ?? []).filter((l) => onChart(l, { base, quote, stock }) && relevant.some((a) => a.id === l.accountId) && stillHeld(l, byAccount.get(l.accountId)));
    const named = new Set(levels.map((l) => l.bot.id)).size > 1;
    const botLines: AccountLine[] = [];
    for (const account of relevant) {
      for (const l of botLinesOf(levels, { base, quote, stock, accountId: account.id, account: several ? account.label : undefined }, colors, named)) botLines.push({ ...l, account });
    }
    lines.push(...withoutDuplicates(botLines, lines));
    return { lines, portfolios: byAccount };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `relevant` derives from accounts.data
  }, [portfolios, accounts.data, botLevels.data, symbol, show, lastPrice, stock, theme]);
}

/** FIX-CHARTFAST, FIX-BOT5S: how often an open chart reads its candles (the user: „o dată la 5 secunde”). */
const CHART_REFRESH_MS = 5_000;

export default function ChartsPage() {
  const embedded = useEmbedded();
  const params = useParams();
  const navigate = useNavigate();
  const settings = useSettings();
  const watchlist = useWatchlist();
  const stock = params.ticker ? params.ticker.toUpperCase() : null;
  // FD-INDICES: /charts/i/SPX; an index not in the list gets null here.
  const index = params.index ? indexId(params.index) : undefined;
  const hasPair = Boolean(stock || params.index || (params.base && params.quote));
  // `?.` on charts too: a server started before this version sends no `charts` group (FD-CHARTUX).
  const remembered = settings.data ? (settings.data.charts?.symbol ?? '') : undefined;
  // "Grafice" without a pair opens the last pair shown (FD-CHARTUX §2), else the first favourite. FD-LAYOUTPROFILES:
  // this tab's active chart first (the one remembered on the server may be another tab's).
  const wide = useMediaQuery('(min-width: 768px)');
  useEffect(() => {
    if (hasPair || remembered === undefined || watchlist.isPending) return;
    const mine = tabLayouts().read(wide ? 'wide' : 'phone')?.layout;
    const tabKey = mine?.cells[mine.active]?.symbol;
    const first = watchlist.data?.[0];
    navigate(tabKey ? rememberedPath(tabKey) : remembered ? rememberedPath(remembered) : first ? chartPathOf(first) : '/charts/BTC/USDT', { replace: true });
  }, [hasPair, remembered, watchlist.isPending, watchlist.data, navigate, wide]);
  if (!hasPair) {
    return settings.isError ? <ErrorNote error={settings.error} onRetry={() => settings.refetch()} /> : <Loading label="Se deschide ultimul grafic…" />;
  }
  if (index === null) return <ErrorNote error={new Error(`Indice necunoscut: ${params.index}. Indicii disponibili: ${INDICES.map((i) => i.symbol).join(', ')}.`)} />;
  const target = index
    ? { symbol: index, stock: true, index: true }
    : stock
      ? { symbol: stock, stock: true, index: false }
      : { symbol: `${params.base?.toUpperCase()}/${params.quote?.toUpperCase()}`, stock: false, index: false };
  // FD-IOSCHART: inside the iOS app the page is one chart, as before (the app draws its own screen).
  if (embedded) return <ChartView stock={target.stock} index={target.index} symbol={target.symbol} />;
  // FD-TVLAYOUT: the screen of charts as TradingView's; each chart of its grid is a ChartView.
  return <ChartScreen urlKey={keyOf(target)} renderCell={(t, ctl) => <ChartView stock={t.stock} index={t.index} symbol={t.symbol} cell={ctl} />} />;
}

const DEFAULT_CHART_PREFS: Settings['charts'] = {
  symbol: '',
  showPositions: true,
  showLma: true,
  showSlingshot: true,
  slingshotHidden: false,
  lmaHidden: false,
  showVwap: false,
  vwapHidden: false,
  legendCollapsed: false,
  lmaPane: 0.25,
  paneOrder: [],
  logScale: false,
  listId: null,
};

/**
 * `symbol`: "BTC/USDT", the ticker ("AAPL") of a stock or the id ("^SPX") of an index. `stock`: a share or an index, both
 * served by the stock data; `index`: an index (FD-INDICES: 1d and 1w only, no positions).
 */
function ChartView({ symbol, stock, index = false, cell }: { symbol: string; stock: boolean; index?: boolean; cell?: CellCtl }) {
  // FD-IOSCHART: inside the iOS app the page is only the chart; the app draws the bar, the list and the tables.
  const embedded = useEmbedded();
  // The Twelve Data key is each user's own (FD-TDKEYS).
  const keyWhere = 'Setări → Ale mele → Date pentru acțiuni';
  const navigate = useNavigate();
  const qc = useQueryClient();
  const tz = useTz();
  const settings = useSettings();
  const s = settings.data;
  // FD-CHARTSETTINGS: the chart's settings; while their window is open, its draft, shown on the chart at once.
  const savedLook = s?.chartStyle ?? DEFAULT_CHART_STYLE;
  const [lookOpen, setLookOpen] = useState(false);
  const [lookDraft, setLookDraft] = useState<ChartStyle | null>(null);
  const look = lookOpen && lookDraft ? lookDraft : savedLook;
  const closeLook = useCallback(() => {
    setLookOpen(false);
    setLookDraft(null);
  }, []);
  // The chart's own time zone (axis, signals, alerts), else the account's.
  const chartTz = chartTimeZone(look, tz);
  // FD-TRADESOUND: the coin sound when a trade ends, while this chart is open and seen.
  // FIX-COINSOUND2: the trades of this chart only (an index has none).
  // FD-TVLAYOUT: in a grid, the first chart of the symbol alone (two charts of it would ring twice).
  useTradeEndSound(savedLook.alerts.tradeSound && !index && (cell?.soundOwner ?? true), stock ? symbol : (symbol.split('/')[0] ?? symbol), stock);
  // FD-CHARTOWN: a chart of the grid reads (and saves) its own indicators and „Pozițiile mele” through the screen.
  const cellRef = useRef(cell);
  cellRef.current = cell;
  // Defaults fill in what an older server does not send yet; FD-CHARTOWN: a chart of the grid has its own keys over them.
  const prefs: Settings['charts'] = { ...DEFAULT_CHART_PREFS, ...s?.charts, ...cell?.own?.charts };
  // FD-PREMIUMHIDE: Slingshot and LMA off the chart, drawn, or on it but hidden with the legend's eye.
  const prem = premiumState(prefs);
  const slingshotDrawn = prem.slingshot === 'shown';
  const lmaDrawn = prem.lma === 'shown';
  const vwapDrawn = prem.devwap === 'shown';
  // FD-TVLAYOUT §2: a chart of the grid has its own timeframe (the active one's is also `market.defaultTf`).
  const savedTf: Timeframe = cell ? cell.tf : (s?.market.defaultTf ?? '1h');
  const activeRef = useRef(cell?.active ?? true);
  activeRef.current = cell?.active ?? true;
  // A stock source has fewer timeframes (FD-SENTIQ §4.3): the closest one is shown, the saved one is kept for coins.
  const info = useStocksInfo(stock);
  // Without an answer from the server, the stock chart still opens on the timeframes that need no key.
  const stockTfs: Timeframe[] | null = index ? [...INDEX_TIMEFRAMES] : (info.data?.timeframes ?? (info.isError ? ['1d', '1w'] : null));
  // A coin's prices come from the user's exchange, or the default one when theirs lacks the pair (FD-MARKETSRC).
  const src = useMarketSource(stock ? undefined : symbol);
  const exchange = index ? 'index' : stock ? 'stock' : (src.data?.exchange ?? '');
  const exchangeName = EXCHANGE_NAME[exchange] ?? exchange;
  // An exchange has fewer timeframes too (8h on Bybit / OKX / Bitget): the same rule as for stocks. No answer: all.
  const cryptoTfs: Timeframe[] | null = src.data?.timeframes ?? (src.isError ? [...TIMEFRAMES] : null);
  const tfs = stock ? stockTfs : cryptoTfs;
  const activeTf: Timeframe = tfs ? nearestTimeframe(savedTf, tfs) : savedTf;
  // FD-MOBILESYM §1: the chosen timeframe in view in the phone's scrolling row.
  const tfRow = useRef<HTMLDivElement>(null);
  // FD-TVLAYOUT §1: in the screen's top row the symbol stays first in view on a phone (the legend names the timeframe).
  useRevealInRow(tfRow, activeTf);
  const p = s?.indicator ?? DEFAULT_SLINGSHOT_PARAMS;
  const lmaParams = useMemo(() => ({ ...DEFAULT_LMA_PARAMS, ...s?.lma }), [s?.lma]);
  // FD-VWAPIND: [DE] VWAP's inputs (an older server's settings have none: the defaults).
  const vwapParams = s?.vwapInd ?? DEFAULT_VWAP_IND_PARAMS;
  const limit = src.data?.candles ?? s?.marketData?.candles ?? 1500;
  const chartSec = tfSeconds(activeTf);
  const msSec = p.msTf ? tfSeconds(p.msTf) : chartSec;
  const htfAvailable = !p.msTf || (tfs?.includes(p.msTf) ?? !stock);
  const needHtf = msSec > chartSec && p.msTf !== '' && htfAvailable;
  const [drawer, setDrawer] = useState<DrawerTarget | null>(null);
  /** FD-HLINE §4: the line being edited, as the panel's form has it (previewed on the chart). */
  const [hlineDraft, setHlineDraft] = useState<HLine | null>(null);
  // Closing the panel (✕, Esc, "Anulează") drops the preview: the line is back as saved.
  const closeDrawer = useCallback(() => {
    setDrawer(null);
    setHlineDraft(null);
  }, []);
  const [picker, setPicker] = useState(false);
  const closePicker = useCallback(() => setPicker(false), []);
  /** Sentiq.iOS FD-V3-S19: the candle the chart was asked to show (a signal tapped in the app's list). */
  const [focusAt, setFocusAt] = useState<{ time: number; tick: number } | null>(null);
  /**
   * Chart toggles are saved at once (optimistic) and kept on the server. FD-CHARTOWN: in the grid, the chart's own part
   * (its indicators, „Pozițiile mele”) goes to its place in the layout, the rest to the common settings.
   */
  const remember = useCallback(
    (patch: SettingsPatch) => {
      const c = cellRef.current;
      if (!c) return void saveSettingsPatch(qc, patch).catch(() => undefined);
      const { own, rest } = splitOwn(patch);
      if (own) void c.onOwn(own).catch(() => undefined);
      if (rest) void saveSettingsPatch(qc, rest).catch(() => undefined);
    },
    [qc],
  );

  // Stocks: the server keeps candles a minute at least (Twelve Data's free plan has 8 requests a minute).
  // The coin's exchange named explicitly: the timeframes and the name shown are that exchange's.
  const source = stock ? { asset: index ? 'index' : 'stock' } : { exchange: exchange || undefined };
  // FD-KEYIDLE: a share's candles may cost the user's Twelve Data credits: not refreshed while the tab is not in use.
  const inUse = useInUse();
  const candles = useQuery({
    queryKey: ['candles', exchange, symbol, activeTf, limit],
    queryFn: () => api.get<CandlesResult>(`/api/market/candles${qs({ ...source, symbol, tf: activeTf, limit })}`),
    // FIX-CHARTFAST, FIX-BOT5S (the user: „graficul trebuie să se actualizeze o dată la 5 secunde”): every 5 s while in use (a share's live price is CNBC's, free;
    // its Twelve Data candles read again only when a new one is due); crypto's longer candles every 30 s.
    refetchInterval: inUse ? (stock || chartSec <= 900 ? CHART_REFRESH_MS : 30_000) : stock ? false : chartSec <= 900 ? 10_000 : 30_000,
    enabled: settings.isSuccess && tfs !== null,
  });
  const htfLimit = htfCandleCount(limit, chartSec, msSec, p.msSwing);
  const htf = useQuery({
    queryKey: ['candles', exchange, symbol, p.msTf, htfLimit],
    queryFn: () => api.get<CandlesResult>(`/api/market/candles${qs({ ...source, symbol, tf: p.msTf, limit: htfLimit })}`),
    refetchInterval: stock ? (inUse ? 5 * 60_000 : false) : 60_000,
    // After the source is known: its timeframes decide whether the higher one exists at all.
    enabled: settings.isSuccess && needHtf && tfs !== null,
  });
  // FD-YAHOOLIVE (the user: „implementează yahoo cu actualizare la secundă”): a share's intraday chart asks every second
  // for its last candles (the one forming moves with Yahoo's price stream), over the full read of every 5 s.
  // FD-TVLAYOUT §9: in a grid, only the active chart's.
  const liveOn = stock && !index && chartSec < 86_400 && inUse && Boolean(candles.data) && (cell?.active ?? true);
  const liveQ = useQuery({
    queryKey: ['candles-live', symbol, activeTf],
    queryFn: () => api.get<CandlesResult>(`/api/market/live${qs({ symbol, tf: activeTf })}`),
    refetchInterval: LIVE_EVERY_MS,
    retry: false,
    enabled: settings.isSuccess && tfs !== null && liveOn,
  });
  const chartData = useMemo(() => (liveOn ? withLiveTail(candles.data, liveQ.data) : candles.data), [liveOn, candles.data, liveQ.data]);
  const quoteQ = useQuery({
    queryKey: ['stocks', 'quotes', symbol],
    queryFn: () => api.get<StockQuoteRow[]>(`/api/stocks/quotes${qs({ symbols: symbol })}`),
    refetchInterval: 60_000,
    enabled: stock,
  });
  const stockQuote: StockQuoteRow | undefined = quoteQ.data?.[0];
  const watch = useWatchlist();
  const companyName = stock ? (watch.data?.find((w) => w.kind !== 'crypto' && w.coin === symbol)?.name ?? indexById(symbol)?.name ?? stockQuote?.name ?? null) : null;

  // The pair is remembered once its chart has loaded (a mistyped address does not replace the last good pair).
  const loadedSymbol = chartData?.symbol;
  const savedSymbol = index ? `index:${plainSymbol(symbol)}` : stock ? `stock:${symbol}` : symbol;
  useEffect(() => {
    if (!s || loadedSymbol !== symbol || s.charts?.symbol === savedSymbol || !CHART_SYMBOL_RE.test(savedSymbol) || !activeRef.current) return;
    remember({ charts: { symbol: savedSymbol } });
  }, [s, loadedSymbol, symbol, savedSymbol, remember, cell?.active]);

  const result = useMemo(() => {
    if (!chartData) return null;
    return runSlingshot({
      candles: chartData.candles,
      htfCandles: needHtf ? (htf.data?.candles ?? null) : null,
      chartTfSec: chartSec,
      msTfSec: msSec,
      params: p,
      nowMs: Date.now(),
    });
  }, [chartData, htf.data, needHtf, chartSec, msSec, p]);
  const lma = useMemo(() => (lmaDrawn && chartData ? runLma(chartData.candles, lmaParams) : null), [lmaDrawn, chartData, lmaParams]);
  // FD-VWAPIND: [DE] VWAP (a share's 23/5 day from 20:00 New York the evening before, FD-VWAP235; the rest from 00:00 UTC).
  const vwapRes = useMemo(
    () =>
      vwapDrawn && chartData
        ? runVwapIndicator({ candles: chartData.candles, zone: stock && !index ? SHARE_VWAP_ZONE : UTC_ZONE, params: vwapParams, tfMs: chartSec * 1000, nowMs: Date.now() })
        : null,
    [vwapDrawn, chartData, stock, index, vwapParams, chartSec],
  );

  // FD-INDICATORS: the other indicators; FD-CHARTOWN: in the grid, this chart's own.
  // FD-COLORUNIFY: in the linked form everywhere (drawing, legend, settings); written so at the next save of its settings.
  const ownStudies = cell?.own?.studies;
  const studies = useMemo(() => (ownStudies ?? s?.studies ?? []).map(linkStyle), [ownStudies, s?.studies]);
  // FD-CHARTAUDIT §3: how many times each indicator is on the chart (the picker says "Pe grafic").
  const studiesOn = useMemo(() => {
    const n: Record<string, number> = {};
    for (const st of studies) n[st.id] = (n[st.id] ?? 0) + 1;
    return n;
  }, [studies]);
  const [studyError, setStudyError] = useState<unknown>(null);
  const studyRuntime = useStudyRuntime(studies.some((x) => x.visible) || picker || (drawer?.startsWith('study:') ?? false));
  const runtime = studyRuntime.runtime;
  const precisionNow = chartData?.pricePrecision ?? 2;
  const chartInfo: ChartInfo | null = useMemo(
    () => (chartData ? { kind: index ? 'index' : stock ? 'stock' : 'crypto', exchange: chartData.exchange, symbol, tf: activeTf, precision: precisionNow } : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [Boolean(chartData), chartData?.exchange, index, stock, symbol, activeTf, precisionNow],
  );
  const readsVisible = studies.some((x) => x.visible && x.id === 'visible-average-price');
  const [visibleRange, setVisibleRange] = useState<{ from: number; to: number } | null>(null);
  const studyStates = useStudies({
    runtime,
    studies,
    info: chartInfo,
    candles: chartData?.candles ?? null,
    env: { chartLimit: limit, chartTfs: tfs, stockTfs: stock && !index ? stockTfs : null },
    visibleRange: readsVisible ? visibleRange : null,
  });
  /**
   * Saves the list (FD §4) and, with it, the memory of the last settings (FD-STUDYMEMORY): both from the latest ones in
   * the cache, so two quick clicks both count, in one patch, so neither is saved without the other.
   */
  const saveStudies = useCallback(
    (change: (list: Study[], memory: readonly StudyMemoryEntry[]) => { studies: Study[]; memory?: StudyMemoryEntry[] }, optimistic = true): Promise<unknown> => {
      const now = qc.getQueryData<SettingsView>(['settings']);
      // FD-CHARTOWN: in the grid, this chart's list (the memory stays common, saved in the same request).
      const c = cellRef.current;
      const next = change([...(c ? c.ownNow().studies : (now?.studies ?? []))], now?.studyMemory ?? []);
      setStudyError(null);
      const memory = next.memory ? { studyMemory: next.memory } : {};
      const saved: Promise<unknown> = c ? c.onOwn({ studies: next.studies }, { optimistic, extra: memory }) : saveSettingsPatch(qc, { studies: next.studies, ...memory }, { optimistic });
      return saved.catch((err: unknown) => {
        setStudyError(err);
        throw err;
      });
    },
    [qc],
  );
  // Added with its last settings, if it has any.
  const addStudy = useCallback(
    (id: StudyId) => void saveStudies((list, memory) => ({ studies: list.length >= STUDY_MAX ? list : [...list, fromMemory(id, memory, newStudyUid())] })).catch(() => undefined),
    [saveStudies],
  );
  const patchStudy = useCallback(
    (uid: string, patch: Partial<Study>) => void saveStudies((list) => ({ studies: list.map((x) => (x.uid === uid ? { ...x, ...patch } : x)) })).catch(() => undefined),
    [saveStudies],
  );
  // A form's save reaches the cache only with the server's answer: a removal waits for it, or it would remember the
  // settings from before the save.
  const formSave = useRef<Promise<unknown>>(Promise.resolve());
  // Removed as it was: the memory keeps its settings, the pane height dragged included.
  const removeStudy = useCallback(
    (uid: string) => {
      setDrawer((d) => (d === `study:${uid}` ? null : d));
      void formSave.current
        .then(() =>
          saveStudies((list, memory) => {
            const gone = list.find((x) => x.uid === uid);
            return { studies: list.filter((x) => x.uid !== uid), ...(gone ? { memory: rememberStudy(memory, memoryOf(gone)) } : {}) };
          }),
        )
        .catch(() => undefined);
    },
    [saveStudies],
  );
  // FD-HLINE: the horizontal lines of this symbol (from the latest cache: two quick changes both count).
  const hlinesSaved = useMemo(() => s?.chartLines?.[savedSymbol] ?? [], [s?.chartLines, savedSymbol]);
  const hlineTarget = drawer?.startsWith('hline:') ? drawer.slice(6) : null;
  const shownHlines = useMemo(
    () => hlinesSaved.map((l) => (hlineDraft && hlineTarget === l.id && hlineDraft.id === l.id ? hlineDraft : l)).filter((l) => hlineVisibleOn(l, activeTf)),
    [hlinesSaved, hlineDraft, hlineTarget, activeTf],
  );
  const linesNow = useCallback((): HLine[] => qc.getQueryData<SettingsView>(['settings'])?.chartLines?.[savedSymbol] ?? [], [qc, savedSymbol]);
  const saveHlines = useCallback((next: HLine[]) => saveSettingsPatch(qc, { chartLines: { [savedSymbol]: next } }), [qc, savedSymbol]);
  const addHLine = useCallback(
    (price: number) => {
      const now = linesNow();
      if (now.length >= HLINE_MAX) return;
      const style = qc.getQueryData<SettingsView>(['settings'])?.hlineTemplate ?? HLINE_DEFAULT_STYLE;
      void saveHlines([...now, { ...styleOf(style), id: newStudyUid(), price, text: '' }]).catch(() => undefined);
    },
    [qc, linesNow, saveHlines],
  );
  const moveHLine = useCallback(
    (id: string, price: number) => {
      // Its panel open: the previewed draft moves too, in the same render (no jump back to the draft's old price).
      setHlineDraft((d) => (d && d.id === id ? { ...d, price } : d));
      void saveHlines(linesNow().map((l) => (l.id === id ? { ...l, price } : l))).catch(() => undefined);
    },
    [linesNow, saveHlines],
  );
  const drawerRef = useRef(drawer);
  drawerRef.current = drawer;
  // A click on the line whose panel is open changes nothing (its draft stays previewed).
  const openHLine = useCallback((id: string) => {
    if (drawerRef.current === `hline:${id}`) return;
    setHlineDraft(null);
    setDrawer(`hline:${id}`);
  }, []);
  // The panel of a line closes when the line is no longer on this symbol (another symbol, deleted elsewhere).
  useEffect(() => {
    if (hlineTarget && s && !hlinesSaved.some((l) => l.id === hlineTarget)) closeDrawer();
  }, [hlineTarget, hlinesSaved, s, closeDrawer]);
  const hlineBlocked = hlinesSaved.length >= HLINE_MAX ? `Ai deja ${HLINE_MAX} de linii pe acest simbol: șterge una ca să adaugi alta.` : null;
  // FD-TVLAYOUT §3: the symbol's drawings (the grid's charts; the iOS app's chart has none until its own phase).
  const drawNote = useCallback((text: string) => setTradeNote({ text, bad: true, at: Date.now() }), []);
  const drawingsQ = useDrawings(savedSymbol, drawNote, Boolean(cell));
  const drawingsShown = drawingsQ.drawings;
  // FD-TVLAYOUT §2: the cursor and the time shared with the grid's other charts.
  const syncProps = useMemo(
    () => (cell ? { bus: cell.bus, id: cell.place, key: savedSymbol, crosshair: cell.syncCrosshair, time: cell.syncTime } : undefined),
    [cell?.bus, cell?.place, savedSymbol, cell?.syncCrosshair, cell?.syncTime],
  );

  const saveStudy = useCallback(
    (next: Study) => {
      const saved = saveStudies((list, memory) => ({ studies: list.map((x) => (x.uid === next.uid ? next : x)), memory: rememberStudy(memory, memoryOf(next)) }), false);
      formSave.current = saved.catch(() => undefined);
      return saved;
    },
    [saveStudies],
  );
  // FD-INDTEMPLATES §5: „Aplică pe toate graficele”: every copy on every chart, this one included, with the memory.
  const applyStudyAll = useCallback(
    (next: Study): Promise<number> => {
      const c = cellRef.current;
      if (!c) return Promise.reject(new Error('Graficele nu sunt încă încărcate.'));
      const memory = rememberStudy(qc.getQueryData<SettingsView>(['settings'])?.studyMemory ?? [], memoryOf(next));
      const saved = c.onAll({ kind: 'study', id: next.id, look: lookOf(next) }, { studyMemory: memory });
      formSave.current = saved.catch(() => undefined);
      return saved;
    },
    [qc],
  );
  // FD-INDTEMPLATES: a premium form's saves: its common settings and, from a template, its eye and pane on this chart
  // (one request); „Aplică pe toate graficele” gives them to every chart that has it.
  const premiumPanel = useMemo(
    (): PremiumPanel => ({
      chart: (key) => premiumChartOf(key, prefs),
      // A template's eye and pane on this chart go with the settings, in one request (both saved, or neither).
      save: (key, values, chart) => {
        const common = { [PREMIUM_SETTINGS_KEY[key]]: values };
        if (!chart) return saveSettingsPatch(qc, common, { optimistic: false });
        const charts = premiumChartPrefs(key, chart);
        const c = cellRef.current;
        return c ? c.onOwn({ charts }, { optimistic: false, extra: common }) : saveSettingsPatch(qc, { ...common, charts }, { optimistic: false });
      },
      ...(cell
        ? {
            applyAll: (key: PremiumKey, values: Record<string, unknown>, chart: PremiumChart) =>
              cellRef.current ? cellRef.current.onAll({ kind: 'premium', key, chart }, { [PREMIUM_SETTINGS_KEY[key]]: values }) : Promise.reject(new Error('Graficele nu sunt încă încărcate.')),
          }
        : {}),
    }),
    [qc, prefs, cell],
  );
  // FD-INDTEMPLATES: the account's templates; each save from the latest list in the cache, waiting for the server.
  const templatesPanel = useMemo((): TemplatesPanel => {
    const listNow = (id: TemplateKey): { name: string }[] => (qc.getQueryData<SettingsView>(['settings'])?.indicatorTemplates?.[id] ?? []) as { name: string }[];
    const send = (id: TemplateKey, list: { name: string }[]) => saveSettingsPatch(qc, { indicatorTemplates: { [id]: list } }, { optimistic: false });
    return {
      of: (id) => (s?.indicatorTemplates?.[id] ?? []) as { name: string }[],
      save: (id, t) => {
        const r = withTemplate(listNow(id), t);
        return r.full ? Promise.reject(new Error(TEMPLATES_FULL)) : send(id, r.list);
      },
      remove: (id, name) => send(id, withoutTemplate(listNow(id), name)),
    };
  }, [qc, s?.indicatorTemplates]);
  // FD-STUDYUX §1: the starred indicators, from the latest list in the cache (two quick clicks both count).
  const favorites = useMemo(() => s?.studyFavorites ?? [], [s?.studyFavorites]);
  const [favoriteError, setFavoriteError] = useState<string | null>(null);
  const toggleFavorite = useCallback(
    (id: FavoriteId) => {
      const now = qc.getQueryData<SettingsView>(['settings'])?.studyFavorites ?? [];
      setFavoriteError(null);
      void saveSettingsPatch(qc, { studyFavorites: now.includes(id) ? now.filter((x) => x !== id) : [...now, id] }).catch((err: unknown) => setFavoriteError(errorMessage(err)));
    },
    [qc],
  );
  // The panes below the price (FD §2): the LMA, then each shown indicator that has a pane of its own, in the order set
  // with the legend's ↑ / ↓ (FD-PANEORDER).
  const paneStudies = useMemo(() => studies.filter((x) => x.visible && studyMeta(x.id)?.overlay === false), [studies]);
  const paneKeys = useMemo(() => ['lma', ...studies.filter((x) => studyMeta(x.id)?.overlay === false).map((x) => x.uid)], [studies]);
  const savedPanes = prefs.paneOrder;
  const paneOrder = useMemo(() => arrangePanes(paneKeys, savedPanes, [...(lma ? ['lma'] : []), ...paneStudies.map((x) => x.uid)]), [paneKeys, savedPanes, lma, paneStudies]);
  // ↑ / ↓ in a pane's legend: none with a single pane, each greyed at its end.
  const paneMoves = (key: string): PaneMoves | undefined => {
    const i = paneOrder.indexOf(key);
    if (i < 0 || paneOrder.length < 2) return undefined;
    const move = (dir: -1 | 1) => {
      const next = movePane(paneKeys, savedPanes, paneOrder, key, dir);
      if (next) remember({ charts: { paneOrder: next } });
    };
    return { up: i > 0 ? () => move(-1) : null, down: i < paneOrder.length - 1 ? () => move(1) : null };
  };
  // FD-INDICATORS §2: 120 px more for each pane below the price. FD-CHARTAUDIT §6: from what is switched on (the LMA's
  // values come with the candles), so the panel keeps the same height while another timeframe or symbol loads.
  const chartHeight = 560 + 120 * ((lmaDrawn ? 1 : 0) + paneStudies.length);
  const paneFactors = useMemo(() => {
    const f: Record<string, number> = { lma: prefs.lmaPane / (1 - prefs.lmaPane) };
    for (const x of paneStudies) f[x.uid] = x.height ?? DEFAULT_PANE_FACTOR;
    return f;
  }, [prefs.lmaPane, paneStudies]);
  const onPaneFactors = useCallback(
    (changed: Record<string, number>) => {
      const { lma: fl, ...rest } = changed;
      if (fl !== undefined) remember({ charts: { lmaPane: Math.round(Math.min(0.7, Math.max(0.1, fl / (1 + fl))) * 1000) / 1000 } });
      if (Object.keys(rest).length) {
        void saveStudies((list) => ({
          studies: list.map((x) => (rest[x.uid] !== undefined ? { ...x, height: Math.round(Math.min(3, Math.max(0.05, rest[x.uid] as number)) * 1000) / 1000 } : x)),
        })).catch(() => undefined);
      }
    },
    [remember, saveStudies],
  );
  // FD-CHARTOPEN: only the results calculated for the chart on screen (they come after its candles): the chart left's
  // would be drawn on the first frame of the new one, and fitted by its price scale.
  const shownChart = chartOf(chartInfo);
  const draws = useMemo((): StudyDraw[] => {
    if (!runtime) return [];
    const out: StudyDraw[] = [];
    for (const st of studies) {
      const state = studyStates.get(st.uid);
      if (!st.visible || !state?.result || state.chart !== shownChart) continue;
      const mod = runtime.STUDY_MODULES[st.id];
      const styled = styledEntry(mod, st, state.inputs, state.result);
      out.push({ uid: st.uid, paneKey: mod.overlay ? null : st.uid, ...styled });
    }
    return out;
  }, [runtime, studies, studyStates, shownChart]);

  // Nobody holds an index: no position lines on its chart.
  const lastClose = chartData?.candles.at(-1)?.c ?? null;
  const { lines: tradeLines, portfolios: tradePortfolios } = useTradeLines(symbol, prefs.showPositions && !index, lastClose, stock);
  // FD-ORDEREDIT: the lines dragged and not yet sent (none on another symbol); a line gone takes its draft along.
  const [drafts, setDrafts] = useState<Drafts>({});
  useEffect(() => setDrafts({}), [symbol]);
  const live = useMemo(() => liveDrafts(tradeLines, drafts), [tradeLines, drafts]);
  useEffect(() => {
    if (live !== drafts) setDrafts(live);
  }, [live, drafts]);
  // FIX-SLTPDUP: the levels just confirmed stay at their new price until the platform lists them (it does a few seconds
  // late); an old order it still lists meanwhile is hidden. Each waits at most a minute.
  const [sent, setSent] = useState<SentLevel[]>([]);
  const [sentTick, setSentTick] = useState(0);
  useEffect(() => setSent([]), [symbol]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `sentTick` re-reads the clock when a level expires
  const settled = useMemo(() => withSent(tradeLines, sent, Date.now()), [tradeLines, sent, sentTick]);
  useEffect(() => {
    if (settled.waiting.length !== sent.length) setSent(settled.waiting);
  }, [settled.waiting, sent.length]);
  useEffect(() => {
    if (!sent.length) return;
    const t = setTimeout(() => setSentTick((x) => x + 1), Math.max(0, Math.min(...sent.map((x) => x.until)) - Date.now()) + 50);
    return () => clearTimeout(t);
  }, [sent, sentTick]);
  const shownLines = useMemo(() => withDrafts(settled.lines, live), [settled.lines, live]);
  // FD-TRADEUI: each line with its box (quantity | PnL | ×), in TradingView's colours.
  const theme = useTheme();
  const tradePalette = theme === 'light' ? TRADE_COLORS_LIGHT : TRADE_COLORS;
  const severalAccounts = new Set(tradeLines.map((l) => l.account.id)).size > 1;
  const rawLines: PriceLineSpec[] = shownLines.map((l) =>
    chartLineOf(l, {
      last: lastClose,
      drafted: live[l.id] !== undefined,
      entryDraft: l.role === 'order-sl' || l.role === 'order-tp' ? live[`${l.group}|line`] : undefined,
      several: severalAccounts,
      palette: tradePalette,
      close: lineCloses(l, tradePortfolios.get(l.account.id)),
      draggable: isDraggable(l, l.account),
    }),
  );
  const linesKey = JSON.stringify(rawLines);
  // Keep the array identity stable while the content is unchanged (avoids redrawing price lines every render).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const priceLines = useMemo(() => rawLines, [linesKey]);
  // The pair's decimals (what a drag or a new line is rounded to), and the ones shown (FD-CHARTSETTINGS' precision).
  const pairPrecision = chartData?.pricePrecision ?? 2;
  const precision = chartPrecision(look, pairPrecision);
  // FD-ORDEREDIT: a drop is a draft (back on its own level: none); the title follows the drag with the PnL there.
  const lineById = useMemo(() => new Map(tradeLines.map((l) => [l.id, l])), [tradeLines]);
  const onDragLine = useCallback(
    (id: string, price: number) => {
      const l = lineById.get(id);
      if (!l) return;
      setDrafts((d) => {
        const next = { ...d };
        if (price === l.price) delete next[id];
        else next[id] = price;
        return next;
      });
    },
    [lineById],
  );
  const dragText = useCallback(
    (id: string, price: number) => {
      const l = lineById.get(id);
      if (!l) return '';
      const { text } = labelText(l, price, lastClose, l.role === 'order-sl' || l.role === 'order-tp' ? live[`${l.group}|line`] : undefined);
      // As its box (chartLineOf): a bot's level says whose it is.
      const shown = l.bot ? `${text} · ${l.bot.tag}` : text;
      return severalAccounts ? `${shown} · ${l.account.label}` : shown;
    },
    [lineById, live, lastClose, severalAccounts],
  );
  // FD-TRADEUI: the × of a box: close the position (its order form), remove a SL / TP, cancel an order.
  const [lineAction, setLineAction] = useState<LineAction | null>(null);
  const closeLineAction = useCallback(() => setLineAction(null), []);
  const onLineAction = useCallback(
    (id: string) => {
      const l = lineById.get(id);
      if (!l) return;
      const act = lineActionOf(l, tradePortfolios.get(l.account.id));
      if (!act) return;
      if (act.kind === 'ticket') setTicket(act.seed);
      else setLineAction(act.action);
    },
    [lineById, tradePortfolios],
  );
  const [tradeNote, setTradeNote] = useState<ToastMessage | null>(null);
  const quietTrade = useCallback(() => setTradeNote(null), []);
  // On the entry (or order) line, before its box (TradingView): ⇅ for a futures position that can be turned, then
  // Discard / Confirm for its lines dragged and not yet sent.
  const [reverseOf, setReverseOf] = useState<{ account: AccountView; symbol: string; side: 'long' | 'short' } | null>(null);
  const closeReverse = useCallback(() => setReverseOf(null), []);
  const reversible = shownLines.filter((l) => l.role === 'entry' && l.position?.market === 'futures' && canReverse(l.account, l.position.symbol));
  const overlayGroups = [...new Set([...reversible.map((l) => l.group), ...draftGroups(tradeLines, live)])];
  const lineOverlays = overlayGroups.flatMap((group) => {
    const anchor = anchorOf(group, shownLines, live);
    const ticket = draftTicket(tradeLines, live, group);
    const botDraft = botDraftOf(tradeLines, live, group);
    if (!anchor) return [];
    const account = anchor.account;
    const pos = anchor.role === 'entry' ? anchor.position : undefined;
    const reverse =
      pos && reversible.includes(anchor) ? (
        <button
          type="button"
          className={clsx(BOX, 'w-[26px] bg-chart px-0 pointer-coarse:w-8')}
          style={{ borderColor: lineColor(anchor, tradePalette), color: lineColor(anchor, tradePalette) }}
          onClick={() => setReverseOf({ account, symbol: pos.symbol, side: pos.side })}
          aria-label={`Întoarce poziția ${pos.side} ${pos.symbol.split(':')[0]}`}
          title="Întoarce poziția (închide-o și deschide-o în sens opus)"
        >
          <ArrowDownUp size={13} aria-hidden />
        </button>
      ) : null;
    // FIX-BOTDRAG: a bot's levels go to the bot (no order at the platform).
    if (botDraft) {
      const discardBot = () =>
        setDrafts((d) => {
          const next = { ...d };
          for (const l of tradeLines) if (l.group === group) delete next[l.id];
          return next;
        });
      return [
        {
          key: group,
          price: anchor.price,
          node: (
            <BotDraftBar
              botId={botDraft.botId}
              move={botDraft.move}
              onDiscard={discardBot}
              onSent={(message) => {
                discardBot();
                setTradeNote({ text: message, bad: false, at: Date.now() });
              }}
            />
          ),
        },
      ];
    }
    if (!ticket) return reverse ? [{ key: group, price: anchor.price, clamp: false, node: reverse }] : [];
    const order = tradeLines.find((l) => l.group === group && l.order)?.order;
    const quote = (order?.symbol.split('/')[1] ?? '').split(':')[0] || (stock ? 'USD' : 'USDT');
    const impact = (st: ModifyStepPlan) =>
      stepImpact(
        st,
        anchor.role === 'entry'
          ? { kind: 'protection', basisOf: (orderId, what) => tradeLines.find((l) => l.group === group && l.role === what && l.order?.id === orderId)?.basis ?? anchor.basis ?? null }
          : { kind: 'order', basis: order ? entryBasisOf(order, quote) : null, closes: false, amount: order?.amount ?? null },
      );
    const discard = () =>
      setDrafts((d) => {
        const next = { ...d };
        for (const l of tradeLines) if (l.group === group) delete next[l.id];
        return next;
      });
    return [
      {
        key: group,
        price: anchor.price,
        node: (
          <div className="flex items-center gap-1.5">
            {reverse}
            <TradeDraftBar
              account={account}
              ticket={ticket}
              impact={impact}
              onDiscard={discard}
              onSent={(r, message) => {
                if (r) setSent((x) => [...x, ...sentLevels(tradeLines, live, group, ticket, r, Date.now())]);
                discard();
                setTradeNote({ text: message, bad: r?.status !== 'done', at: Date.now() });
              }}
            />
          </div>
        ),
      },
    ];
  });
  const hlinePanel = useMemo<HLinePanel>(
    () => ({
      line: hlinesSaved.find((l) => l.id === hlineTarget),
      precision: pairPrecision,
      template: s?.hlineTemplate ?? null,
      onDraft: setHlineDraft,
      // Optimistic, as the drags and additions: the form checks the same schema as the server, and a change made while
      // a save is on its way builds on it (a refusal brings the server's lines back).
      onSave: (next) => saveHlines(linesNow().map((l) => (l.id === next.id ? next : l))),
      onSaveTemplate: (style) => saveSettingsPatch(qc, { hlineTemplate: style }, { optimistic: false }),
      onDelete: (id) => saveHlines(linesNow().filter((l) => l.id !== id)),
    }),
    [hlinesSaved, hlineTarget, pairPrecision, s?.hlineTemplate, saveHlines, linesNow, qc],
  );
  const alerts = useMemo(() => (result ? collapseAlerts(result.alerts).reverse().slice(0, 40) : []), [result]);

  // FD-CHARTSETTINGS: the chart's menu (a right click on its panes), "Resetează vizualizarea" (⌥R / Alt+R too) and the
  // removals, each with "Anulează" in its message.
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const closeMenu = useCallback(() => setMenuAt(null), []);
  const [resetTick, setResetTick] = useState(0);
  const resetView = useCallback(() => setResetTick((t) => t + 1), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.code !== 'KeyR' || e.defaultPrevented || !activeRef.current) return;
      // Not while typing, nor under an open window.
      if ((e.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable="true"]') || modalOpen()) return;
      e.preventDefault();
      resetView();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [resetView]);
  // Another symbol: its settings window closes as with "Renunță", its menu too.
  useEffect(() => {
    closeLook();
    closeMenu();
  }, [symbol, closeLook, closeMenu]);
  const saveLook = useCallback((next: ChartStyle) => saveSettingsPatch(qc, { chartStyle: next }), [qc]);
  const indicatorCount = studies.length + (prem.slingshot !== 'off' ? 1 : 0) + (prem.lma !== 'off' ? 1 : 0) + (prem.devwap !== 'off' ? 1 : 0);
  // FD-TVLAYOUT §3: the horizontal lines and the drawings of the symbol together (the menu's item, the left bar's bin).
  const drawCount = hlinesSaved.length + drawingsShown.length;
  const removeDrawings = () => {
    const before = linesNow();
    const drawn: Drawing[] = drawingsShown;
    const n = before.length + drawn.length;
    if (!n) return;
    if (drawerRef.current?.startsWith('hline:')) closeDrawer();
    if (before.length) void saveHlines([]).catch(() => undefined);
    if (drawn.length) drawingsQ.save([]);
    const text = n === 1 ? 'Desenul a fost șters.' : `${countRo(n, 'desen', 'desene')} au fost șterse.`;
    const undo = () => {
      // Back as they were, with any drawn since.
      const ids = new Set(before.map((l) => l.id));
      if (before.length) void saveHlines([...before, ...linesNow().filter((l) => !ids.has(l.id))].slice(0, HLINE_MAX)).catch(() => undefined);
      if (drawn.length) {
        const dids = new Set(drawn.map((d) => d.id));
        drawingsQ.save([...drawn, ...drawingsQ.latest().filter((d) => !dids.has(d.id))]);
      }
    };
    setTradeNote({ text, at: Date.now(), action: { label: 'Anulează', run: undo } });
  };
  const removeIndicators = () => {
    const n = indicatorCount;
    if (!n) return;
    const before = {
      studies: cellRef.current ? cellRef.current.ownNow().studies : (qc.getQueryData<SettingsView>(['settings'])?.studies ?? studies),
      charts: {
        showSlingshot: prefs.showSlingshot,
        slingshotHidden: prefs.slingshotHidden,
        showLma: prefs.showLma,
        lmaHidden: prefs.lmaHidden,
        showVwap: prefs.showVwap,
        vwapHidden: prefs.vwapHidden,
      },
    };
    setDrawer((d) => (d && (d === 'slingshot' || d === 'lma' || d === 'devwap' || d.startsWith('study:')) ? null : d));
    // Removed as one by one would: the memory keeps each one's settings. After a form's save on its way, so the list
    // put back by "Anulează" is the one removed (with that save in it).
    void formSave.current
      .then(() =>
        saveStudies((list, memory) => {
          before.studies = list;
          return { studies: [], memory: list.reduce((m, x) => rememberStudy(m, memoryOf(x)), [...memory]) };
        }),
      )
      .catch(() => undefined);
    remember({ charts: { showSlingshot: false, slingshotHidden: false, showLma: false, lmaHidden: false, showVwap: false, vwapHidden: false } });
    const text = n === 1 ? 'Indicatorul a fost scos de pe grafic.' : `${countRo(n, 'indicator', 'indicatori')} au fost scoși de pe grafic.`;
    const undo = () => {
      const uids = new Set(before.studies.map((x) => x.uid));
      void saveStudies((list) => ({ studies: [...before.studies, ...list.filter((x) => !uids.has(x.uid))].slice(0, STUDY_MAX) })).catch(() => undefined);
      remember({ charts: before.charts });
    };
    setTradeNote({ text, at: Date.now(), action: { label: 'Anulează', run: undo } });
  };
  const menuItems: ChartMenuItem[] = [
    { id: 'reset', label: 'Resetează vizualizarea', icon: RotateCcw, shortcut: isMac() ? '⌥R' : 'Alt+R', onSelect: resetView },
    ...(drawCount ? [{ id: 'drawings', label: `Șterge ${countRo(drawCount, 'desen', 'desene')}`, icon: Trash2, separated: true, onSelect: removeDrawings }] : []),
    ...(indicatorCount ? [{ id: 'indicators', label: `Șterge ${countRo(indicatorCount, 'indicator', 'indicatori')}`, icon: Trash2, separated: !drawCount, onSelect: removeIndicators }] : []),
    { id: 'settings', label: 'Setări…', icon: Cog, separated: true, onSelect: () => setLookOpen(true) },
  ];
  const last = chartData?.candles.at(-1);
  // 24 h change from the loaded candles (only meaningful when a candle is at most a day long).
  const change24h = useMemo(() => {
    const cs = chartData?.candles;
    const end = cs?.at(-1);
    if (stock || !cs || !end || chartSec > 86_400) return null;
    const ref = [...cs].reverse().find((c) => c.t <= end.t - 86_400_000);
    return ref ? ((end.c - ref.c) / ref.c) * 100 : null;
  }, [chartData, chartSec, stock]);
  const [base, quote] = stock ? [symbol, null] : symbol.split('/');
  const market = stock ? info.data?.market : null;
  // FD-CHARTSTEADY §1: the header's values, and the previous symbol's, which hold their place while this one loads.
  const loadingCandles = !chartData && !candles.isError;
  // FD-EXTHOURS: a share's live price outside the session (pre-market, after-hours), also on 1d / 1w.
  const shownPrice = stock ? stockHeaderPrice(stockQuote, last?.c ?? null) : (last?.c ?? null);
  const priceText = shownPrice !== null ? fmtPrice(shownPrice, precision) : null;
  const changeText = change24h !== null ? `${fmtPct(change24h)} 24h` : null;
  const sessionLabel = stockChangeLabel(stockQuote, market);
  const stockChangeText = stockQuote?.changePct != null ? `${fmtPct(stockQuote.changePct)} ${sessionLabel}` : null;
  const sourceText = `${chartData ? (EXCHANGE_NAME[chartData.exchange] ?? chartData.exchange) : stock ? '' : exchangeName}${market ? ` · ${MARKET_RO[market.state] ?? market.label}` : ''}${index && stockQuote?.delayed ? ' · până la 15 min întârziere' : ''}`;
  const priceGhost = useLatched(priceText);
  // One slot for the change, a coin's or a share's: moving from a coin to a share keeps the coin's width while loading.
  const changeGhost = useLatched(stock ? stockChangeText : changeText);
  const sourceGhost = useLatched(chartData ? sourceText || null : null);
  // FD-TRADING §5: "Tranzacționează" with an account of the chart's kind where trading is on (never for an index).
  const tradingCaps = useTradingCaps(!index);
  // FD-ETOROCRYPTO: on a coin, a broker that trades coins too (eToro) can trade it.
  const canTrade = !index && (tradingCaps.data?.accounts ?? []).some((a) => a.enabled && a.markets.length > 0 && holdsOnChart(a, stock));
  const [ticket, setTicket] = useState<TicketSeed | null>(null);
  const closeTicket = useCallback(() => setTicket(null), []);
  // FD-AIADVICE: the AI's view of a trade on this symbol and timeframe (closed when either changes).
  const [adviceOpen, setAdviceOpen] = useState(false);
  const closeAdvice = useCallback(() => setAdviceOpen(false), []);
  useEffect(() => setAdviceOpen(false), [symbol, activeTf]);
  // FD-BOT §1: the bots' window, from the chart's symbol, timeframe, price and the range of its last 100 candles.
  const [botSeed, setBotSeed] = useState<BotSeed | null>(null);
  const closeBots = useCallback(() => setBotSeed(null), []);
  const openBots = () => {
    const recent = chartData?.candles.slice(-100) ?? [];
    setBotSeed({
      kind: stock ? 'stocks' : 'crypto',
      symbol: stock ? (base ?? symbol) : symbol,
      tf: activeTf,
      price: last?.c ?? null,
      low: recent.length ? Math.min(...recent.map((c) => c.l)) : null,
      high: recent.length ? Math.max(...recent.map((c) => c.h)) : null,
    });
  };

  // FD-VWAPCARD (the user: „scoate tabelul complet”, then „da, îl scoți și pentru Slingshot”): no TP/SL table on the chart.

  const lmaText = (e: LmaParams) => `${e.preset !== 'Default' && e.preset !== 'Custom' ? `${e.preset} ` : ''}${e.period} ${e.steepness} ${e.maType} ${e.smooth}`;
  const lmaButtons = (hidden: boolean, moves?: PaneMoves) => (
    <LegendButtons
      name={LMA_SHORT_TITLE}
      hidden={hidden}
      moves={moves}
      onToggle={() => remember({ charts: { lmaHidden: !hidden } })}
      onSettings={() => setDrawer('lma')}
      onRemove={() => remember({ charts: { showLma: false, lmaHidden: false } })}
    />
  );
  const lmaLegend = (bar: number | null) => {
    if (!lma) return null;
    const i = bar ?? lma.signal.length - 1;
    const v = lma.signal[i] as number;
    const c = lma.color[i];
    const e = lma.effective;
    const col = c ? rgbaCss(c) : undefined;
    return (
      <div className="px-1.5 pt-1.5">
        <LegendRow>
          <span className={clsx('font-medium text-muted', LEGEND_TITLE)}>{LMA_SHORT_TITLE}</span>
          <span className={clsx('contents', LEGEND_INPUTS)}>
            <span className="num hidden text-faint sm:inline">{lmaText(e)}</span>
          </span>
          {/* FD-CHARTSTEADY §2: the buttons before the values, so the cursor's values never move them. */}
          {lmaButtons(false, paneMoves('lma'))}
          <span className={clsx('contents', LEGEND_VALUES)}>
            <span className="num font-semibold" style={{ color: col }}>
              {Number.isFinite(v) ? v.toFixed(2) : '—'}
            </span>
            {Number.isFinite(v) && (
              <span className="text-[11.5px] font-semibold" style={{ color: col }}>
                {lma.state[i]}
              </span>
            )}
          </span>
        </LegendRow>
      </div>
    );
  };

  // FD-INDICATORS §2: the legend of each indicator; the same one twice with the same inputs is numbered.
  const legendInfo = useMemo(() => {
    const items = studies.map((st) => {
      const mod = runtime?.STUDY_MODULES[st.id] ?? null;
      const inputs = studyStates.get(st.uid)?.inputs ?? (mod ? sanitizeInputs(mod, st.inputs) : st.inputs);
      return { uid: st.uid, id: st.id, params: mod ? legendParams(mod, inputs) : '', mod };
    });
    return { items: new Map(items.map((x) => [x.uid, x])), numbers: legendNumbers(items) };
  }, [studies, runtime, studyStates]);
  const studyLegend = (st: Study, bar: number | null, moves?: PaneMoves) => {
    const li = legendInfo.items.get(st.uid);
    const cs = chartData?.candles ?? [];
    const c = bar !== null ? cs[bar] : cs.at(-1);
    return (
      <StudyLegendRow
        key={st.uid}
        shortName={studyMeta(st.id)?.shortName ?? st.id}
        params={li?.params ?? ''}
        number={legendInfo.numbers.get(st.uid)}
        study={st}
        mod={li?.mod ?? null}
        state={studyStates.get(st.uid)}
        time={c ? Math.floor(c.t / 1000) : null}
        precision={precision}
        loading={!runtime && !studyRuntime.error}
        onToggle={() => patchStudy(st.uid, { visible: !st.visible })}
        onSettings={() => setDrawer(`study:${st.uid}`)}
        onRemove={() => removeStudy(st.uid)}
        moves={moves}
      />
    );
  };
  // FD-CHARTSETTINGS: the status line, first in the price pane: the symbol as shown in the header, its name (a share's
  // company, a coin's own name from the watchlist), where the prices come from, whether the market is open.
  const symbolLabel = base ? `${plainSymbol(base)}${quote ? `/${quote}` : ''}` : symbol;
  const coinAlias = !stock
    ? watch.data
        ?.find((w) => w.kind === 'crypto' && w.coin === base)
        ?.aliases.map((a) => a.replace(/^=/, ''))
        .find((a) => a.toUpperCase() !== base?.toUpperCase())
    : undefined;
  const instrumentName = companyName ?? coinAlias ?? null;
  const statusMarket = stock ? (market ? { open: market.state === 'open', text: MARKET_RO[market.state] ?? market.label } : null) : { open: true, text: 'piața e deschisă non-stop' };
  const statusSource = chartData ? (EXCHANGE_NAME[chartData.exchange] ?? chartData.exchange) : '';
  // The change since the day before: for candles shorter than a day (a day's or a week's own change is the candle's).
  const wantDay = look.status.dayChange && chartSec < 86_400;
  const prevDay = useMemo(() => (wantDay && chartData ? prevDayCloses(chartData.candles, chartTz) : null), [wantDay, chartData, chartTz]);
  const hasVolume = useMemo(() => chartData?.candles.some((k) => k.v > 0) ?? false, [chartData]);
  const statusOn = statusLineOn(look.status);
  const statusLine = (bar: number | null) =>
    chartData ? (
      <ChartStatusLine
        look={look}
        logo={base ? <CoinLogo coin={base} size={16} badge={stock} square={stock} /> : null}
        symbol={symbolLabel}
        name={instrumentName}
        tf={activeTf}
        source={statusSource}
        market={statusMarket}
        candles={chartData.candles}
        bar={bar}
        precision={precision}
        prevDay={prevDay}
        hasVolume={hasVolume}
      />
    ) : null;
  // The price pane: the status line, Slingshot, a hidden LMA, the indicators over the candles, and the hidden ones that
  // have a pane of their own.
  const mainStudies = studies.filter((st) => studyMeta(st.id)?.overlay !== false || !st.visible);
  const legends: Record<string, (bar: number | null) => React.ReactNode> = {};
  // FD-LEGENDCOLLAPSE: the rows under the status line fold away with the button under them; the chart is not touched.
  const legendRows = prem.slingshot !== 'off' || prem.lma === 'hidden' || prem.devwap !== 'off' || mainStudies.length > 0;
  const legendCollapsed = legendRows && prefs.legendCollapsed;
  if (statusOn || legendRows) {
    const slingshotHidden = prem.slingshot === 'hidden';
    const vwapHidden = prem.devwap === 'hidden';
    legends.main = (bar) => (
      <div className="flex flex-col items-start gap-0.5 px-1.5 pt-1.5">
        {statusOn && statusLine(bar)}
        {!legendCollapsed && prem.slingshot !== 'off' && (
          <LegendRow dim={slingshotHidden}>
            <span className={clsx('font-medium text-muted', LEGEND_TITLE)}>{SLINGSHOT_SHORT_TITLE}</span>
            <span className={clsx('contents', LEGEND_INPUTS)}>
              <span className="num hidden text-faint sm:inline">
                {p.lenFastEma} {p.lenSlowEma}
              </span>
            </span>
            <LegendButtons
              name={SLINGSHOT_SHORT_TITLE}
              hidden={slingshotHidden}
              onToggle={() => remember({ charts: { slingshotHidden: !slingshotHidden } })}
              onSettings={() => setDrawer('slingshot')}
              onRemove={() => remember({ charts: { showSlingshot: false, slingshotHidden: false } })}
            />
          </LegendRow>
        )}
        {!legendCollapsed && prem.devwap !== 'off' && (
          // FD-VWAPIND: [DE] VWAP's row, as Slingshot's: its inputs as TradingView's VWAP writes them (anchor, source, bands).
          <LegendRow dim={vwapHidden}>
            <span className={clsx('font-medium text-muted', LEGEND_TITLE)}>{VWAP_IND_SHORT_TITLE}</span>
            <span className={clsx('contents', LEGEND_INPUTS)}>
              <span className="num hidden text-faint sm:inline">Session hlc3 {vwapParams.bandMult}</span>
            </span>
            <LegendButtons
              name={VWAP_IND_SHORT_TITLE}
              hidden={vwapHidden}
              onToggle={() => remember({ charts: premiumPrefs('devwap', { hidden: !vwapHidden }) })}
              onSettings={() => setDrawer('devwap')}
              onRemove={() => remember({ charts: premiumPrefs('devwap', { on: false }) })}
            />
          </LegendRow>
        )}
        {!legendCollapsed && prem.lma === 'hidden' && (
          <LegendRow dim>
            <span className={clsx('font-medium text-muted', LEGEND_TITLE)}>{LMA_SHORT_TITLE}</span>
            <span className={clsx('contents', LEGEND_INPUTS)}>
              <span className="num hidden text-faint sm:inline">{lmaText(effectiveLmaParams(lmaParams))}</span>
            </span>
            {lmaButtons(true)}
          </LegendRow>
        )}
        {!legendCollapsed && mainStudies.map((st) => studyLegend(st, bar))}
        {legendRows && <LegendCollapse collapsed={legendCollapsed} onToggle={() => remember({ charts: { legendCollapsed: !legendCollapsed } })} />}
      </div>
    );
  }
  if (lma) legends.lma = lmaLegend;
  for (const st of paneStudies) legends[st.uid] = (bar) => <div className="px-1.5 pt-1.5">{studyLegend(st, bar, paneMoves(st.uid))}</div>;

  // FD-IOSCHART: what the app's bar and tables show, and the app's commands (its bar's buttons).
  useHostReport(embedded, 'chart', {
    symbol,
    kind: index ? 'index' : stock ? 'stock' : 'crypto',
    base: base ?? symbol,
    quote: quote ?? null,
    label: symbolLabel,
    name: instrumentName,
    price: priceText,
    change: stock ? stockChangeText : changeText,
    changeUp: stock ? (stockQuote?.changePct ?? null) !== null && (stockQuote?.changePct ?? 0) >= 0 : change24h !== null && change24h >= 0,
    hasChange: stock ? stockQuote?.changePct != null : change24h !== null,
    source: sourceText,
    tf: activeTf,
    savedTf,
    tfs: TIMEFRAMES.map((t) => ({ tf: t, off: tfs !== null && !tfs.includes(t) })),
    canTrade,
    showPositions: prefs.showPositions,
    loading: loadingCandles,
  });
  // The tables' rows written as the site's tables write them (SignalsTable, the alerts' list).
  const forming = { long: result?.last?.liveSignal ?? false, short: result?.last?.liveShortSignal ?? false };
  const shownOutcome = (x: SlingshotSignal) => (x.outcome === 'active' && forming[x.side] ? 'invalidated' : x.outcome);
  useHostReport(embedded, 'signals', {
    title: `Semnale Slingshot ${SLINGSHOT_VERSION} pe ${activeTf}`,
    state: result ? 'ready' : candles.isError ? 'error' : 'loading',
    shortColor: p.shortColor,
    count: result?.signals.length ?? 0,
    counts: (result?.signals ?? []).reduce<Record<string, number>>((acc, x) => ((acc[shownOutcome(x)] = (acc[shownOutcome(x)] ?? 0) + 1), acc), {}),
    rows: [...(result?.signals ?? [])]
      .reverse()
      .slice(0, 100)
      .map((x) => ({
        id: `${x.side}-${x.bar}`,
        side: x.side,
        // Sentiq.iOS FD-V3-S19: the candle a tap on the row moves the chart to.
        at: x.time,
        time: fmtDateTime(x.time, chartTz),
        provisional: x.provisional ?? false,
        entry: fmtPrice(x.entry, precision),
        sl: fmtPrice(x.sl, precision),
        tp: fmtPrice(x.tp, precision),
        outcome: shownOutcome(x),
        outcomeText: OUTCOME_RO[shownOutcome(x)],
        note: x.outcomeReason ? reasonRo(x) : shownOutcome(x) !== x.outcome ? 'semnal nou în formare' : '',
        closed: x.closedTime ? fmtDateTime(x.closedTime, chartTz) : '',
      })),
    alerts: alerts.map((a) => ({ id: `${a.bar}-${a.type}`, type: a.type, label: ALERT_RO[a.type], count: a.count, provisional: a.provisional ?? false, time: fmtDateTime(a.time, chartTz) })),
  });
  useEmbedCommands(embedded, (c) => {
    if (c.type === 'tf') {
      if (c.tf !== activeTf && (TIMEFRAMES as readonly string[]).includes(c.tf)) remember({ market: { defaultTf: c.tf as Timeframe } });
    } else if (c.type === 'picker') setPicker(true);
    else if (c.type === 'look') setLookOpen(true);
    else if (c.type === 'reset') resetView();
    else if (c.type === 'menu') setMenuAt({ x: Math.round(window.innerWidth / 2), y: Math.round(window.innerHeight / 3) });
    else if (c.type === 'ticket') {
      if (canTrade) setTicket(stock ? { kind: 'stocks', symbol: base ?? symbol, price: last?.c } : { kind: 'crypto', symbol, price: last?.c });
    } else if (c.type === 'bots') {
      if (!index) openBots();
    } else if (c.type === 'positions') remember({ charts: { showPositions: c.on } });
    else if (c.type === 'refresh') void qc.invalidateQueries();
    // Sentiq.iOS FD-V3-S19: the native „Indicatori” sheet (the rules of the site's window), an indicator's sheet closed,
    // a signal's candle.
    else if (c.type === 'addStudy') {
      if (STUDY_META.some((m) => m.id === c.id)) addStudy(c.id as StudyId);
    } else if (c.type === 'addPremium') {
      if (prem[c.key] === 'off') remember({ charts: premiumPrefs(c.key, { on: true }) });
    } else if (c.type === 'favorite') {
      if (PREMIUM.some((x) => x.key === c.id) || STUDY_META.some((m) => m.id === c.id)) toggleFavorite(c.id as FavoriteId);
    } else if (c.type === 'formClose') closeDrawer();
    else if (c.type === 'goto') setFocusAt({ time: c.time, tick: Date.now() });
  });
  // The „Indicatori” sheet's list (once: it does not change) and what is on the chart now.
  useEffect(() => {
    if (!embedded) return;
    sendToHost('catalog', {
      premium: PREMIUM,
      studies: STUDY_META.map((m) => ({ id: m.id, name: m.name, shortName: m.shortName, overlay: m.overlay, description: m.description, category: m.category })),
      categories: STUDY_CATEGORIES.map((x) => ({ id: x.id, label: x.label })),
    });
  }, [embedded]);
  useHostReport(embedded, 'indicators', { premium: prem, studyCount: studies.length, max: STUDY_MAX, studiesOn, favorites, favoriteError });

  // FD-TVLAYOUT §1: the timeframe of this chart (in a grid, its own; the active one's is also the saved one).
  const setTf = (t: Timeframe) => {
    if (t === activeTf) return;
    if (cell) cell.onTf(t);
    else remember({ market: { defaultTf: t } });
  };
  const tfWhy = (t: Timeframe, off: boolean) =>
    !off
      ? undefined
      : index
        ? `Indicii nu au ${t}`
        : !stock
          ? `${exchangeName} nu are ${t}`
          : info.data?.hasKey
            ? `Twelve Data nu are ${t}`
            : `${t} are nevoie de cheia ta Twelve Data (${keyWhere}; planul gratuit ajunge); fără ea sunt 1d și 1w`;
  // FD-TVLAYOUT §1: the active chart's buttons in the screen's top row, after the symbol: the timeframes, Indicatori,
  // AI, Tranzacționează, Pozițiile mele, Bot and the chart's settings.
  const toolbar = (
    <>
      <div ref={tfRow} className="flex shrink-0 items-center" role="group" aria-label="Interval">
        {TIMEFRAMES.map((t) => {
          const off = tfs !== null && !tfs.includes(t);
          return (
            <button
              key={t}
              type="button"
              aria-pressed={t === activeTf}
              disabled={off}
              title={tfWhy(t, off)}
              onClick={() => setTf(t)}
              className={clsx(BAR_BTN, 'num min-w-[30px] px-1.5', t === activeTf && BAR_ON)}
            >
              {t}
            </button>
          );
        })}
      </div>
      <span className={BAR_SEP} aria-hidden />
      <button type="button" className={BAR_BTN} onClick={() => setPicker(true)} title="Indicatori">
        <SlidersHorizontal size={16} aria-hidden /> Indicatori
      </button>
      {!index && (
        <button
          type="button"
          className={BAR_BTN}
          onClick={() => setAdviceOpen(true)}
          aria-label={`Părerea AI despre o tranzacție pe ${stock ? (base ?? symbol) : symbol}`}
          title="Părerea AI: long, short sau fără tranzacție"
        >
          <Sparkles size={16} className="text-accent" aria-hidden /> AI
        </button>
      )}
      {canTrade && (
        <button
          type="button"
          className={clsx(BAR_PRIMARY, 'mx-1')}
          onClick={() => setTicket(stock ? { kind: 'stocks', symbol: base ?? symbol, price: last?.c } : { kind: 'crypto', symbol, price: last?.c })}
        >
          <ArrowRightLeft size={15} aria-hidden /> Tranzacționează
        </button>
      )}
      <label className={clsx(BAR_BTN, 'cursor-pointer')}>
        <input type="checkbox" checked={prefs.showPositions} onChange={(e) => remember({ charts: { showPositions: e.target.checked } })} /> Pozițiile mele
      </label>
      {!index && (
        <button type="button" className={BAR_BTN} onClick={openBots}>
          <Bot size={16} aria-hidden /> Bot
        </button>
      )}
      <span className={BAR_SEP} aria-hidden />
      <button type="button" className={clsx(BAR_BTN, BAR_ICON)} onClick={() => setLookOpen(true)} aria-label="Setările graficului" title="Setările graficului">
        <Cog size={16} aria-hidden />
      </button>
    </>
  );
  // The chart's warnings: on the screen's band above the grid (the active chart's), or above the iOS app's chart.
  const warnings = (
    <>
      {!stock && cryptoTfs && activeTf !== savedTf && (
        <p className="text-[12.5px] text-faint">
          {exchangeName} nu are {savedTf}; graficul arată {activeTf}.
        </p>
      )}
      {index && activeTf !== savedTf && (
        <p className="text-[12.5px] text-faint">
          Indicii nu au {savedTf}; graficul arată {activeTf}.
        </p>
      )}
      {stock && !index && stockTfs && activeTf !== savedTf && (
        <p className="text-[12.5px] text-faint">
          {info.data?.hasKey ? `Twelve Data nu are ${savedTf}; graficul arată ${activeTf}.` : `Fără cheia ta Twelve Data, acțiunile au doar 1d și 1w; graficul arată ${activeTf}.`}{' '}
          {!info.data?.hasKey && <Link to="/settings#stock-data">Adaugă cheia ta gratuită</Link>}
        </p>
      )}
      {/* About lines that are drawn only with Slingshot on and shown (FD-CHARTFAV §1, FD-PREMIUMHIDE). */}
      {slingshotDrawn && !htfAvailable && p.msTf && msSec > chartSec && (
        <Warning>
          {index ? 'Indicii nu au' : stock ? 'Sursa acțiunilor nu are' : `${exchangeName} nu are`} {p.msTf}; liniile Market Structure sunt ascunse.
        </Warning>
      )}
      {/* FIX-NOHISTWARN: a short history is plain on the chart (few candles, no signals): no warning about it. */}
      {slingshotDrawn && result?.warnings.includes('HTF_UNAVAILABLE') && (htf.isError || htf.data) && (
        <Warning>Nu s-au putut încărca lumânările pe {p.msTf}; liniile Market Structure sunt ascunse.</Warning>
      )}
      {chartData?.notice && (
        <Warning>
          Se afișează lumânările primite {fmtAgo(chartData.fetchedAt)}, pentru că {chartData.notice}.
        </Warning>
      )}
      {/* Outside the regular session a stock's candles do not change until the open: not stale. */}
      {chartData && !chartData.notice && Date.now() - chartData.fetchedAt > 5 * 60_000 && !(stock && market && market.state !== 'open') && (
        <Warning>Date vechi de {fmtAgo(chartData.fetchedAt)}.</Warning>
      )}
      {candles.isError && chartData && <Warning>Actualizarea a eșuat ({errorMessage(candles.error)}); graficul arată ultimele date primite.</Warning>}
      {studyError ? <Warning>Lista indicatorilor nu s-a putut salva ({errorMessage(studyError)}); se arată cea de pe server.</Warning> : null}
      {studyRuntime.error ? <Warning>Codul indicatorilor nu s-a putut încărca ({errorMessage(studyRuntime.error)}). Reîncarcă pagina.</Warning> : null}
    </>
  );
  // The windows this chart opens (in its own place, so the active chart's are the ones shown).
  const dialogs = (
    <>
      {/* FD-ORDEREDIT: what came of the lines' changes. */}
      <Toast message={tradeNote} onDone={quietTrade} autoHide={look.alerts.autoHideToasts} />
      {menuAt && <ChartMenu at={menuAt} items={menuItems} onClose={closeMenu} />}
      {lookOpen && <ChartSettingsDialog saved={savedLook} pairPrecision={pairPrecision} accountTz={tz} onPreview={setLookDraft} onSave={saveLook} onClose={closeLook} />}
      {ticket && <OrderTicket seed={ticket} onClose={closeTicket} />}
      {adviceOpen && (
        <AiAdvice
          symbol={stock ? (base ?? symbol) : symbol}
          asset={stock ? 'stock' : 'crypto'}
          tf={activeTf}
          onClose={closeAdvice}
          onExecute={(seed) => {
            setAdviceOpen(false);
            setTicket(seed);
          }}
        />
      )}
      {botSeed && <BotsDialog seed={botSeed} onClose={closeBots} />}
      {lineAction && <LineActionDialog action={lineAction} onClose={closeLineAction} onDone={(text, bad) => setTradeNote({ text, bad, at: Date.now() })} />}
      {reverseOf && (
        <ReverseDialog account={reverseOf.account} symbol={reverseOf.symbol} side={reverseOf.side} onClose={closeReverse} onDone={(text, bad) => setTradeNote({ text, bad, at: Date.now() })} />
      )}
      {drawer && (
        <SettingsDrawer
          target={drawer}
          slingshot={p}
          lma={lmaParams}
          vwapInd={vwapParams}
          studies={studies}
          runtime={runtime}
          onSaveStudy={saveStudy}
          onApplyAll={cell ? applyStudyAll : undefined}
          templates={templatesPanel}
          premium={premiumPanel}
          resultOf={(uid) => studyStates.get(uid)?.result ?? null}
          hline={hlinePanel}
          onClose={closeDrawer}
        />
      )}
      {picker && (
        <IndicatorPicker
          premium={PREMIUM}
          premiumOn={prem}
          studyCount={studies.length}
          studiesOn={studiesOn}
          favorites={favorites}
          favoriteError={favoriteError}
          onToggleFavorite={toggleFavorite}
          onAddPremium={(key: PremiumKey) => remember({ charts: premiumPrefs(key, { on: true }) })}
          onAddStudy={addStudy}
          onClose={closePicker}
        />
      )}
    </>
  );
  const chartBody =
    !chartData && !candles.isError ? (
      // FD-CHARTSETTINGS: on the chart's own background while loading (no flash of the theme's).
      <div className="grid h-full place-items-center px-6">
        <Loading label="Se încarcă lumânările…" />
      </div>
    ) : !chartData ? (
      <div className="h-full overflow-auto p-6">
        <ErrorNote error={candles.error} onRetry={() => candles.refetch()} />
      </div>
    ) : (
      <CandleChart
        candles={chartData.candles}
        result={slingshotDrawn ? result : null}
        params={p}
        vwap={vwapRes}
        vwapParams={vwapParams}
        precision={pairPrecision}
        displayPrecision={precision}
        tz={chartTz}
        priceLines={priceLines}
        viewKey={`${exchange}|${symbol}|${activeTf}`}
        lma={lma}
        paneOrder={paneOrder}
        paneFactors={paneFactors}
        onPaneFactors={onPaneFactors}
        studies={draws}
        runtime={runtime}
        legends={legends}
        onVisibleRange={readsVisible ? setVisibleRange : undefined}
        className="h-full"
        hlines={shownHlines}
        selectedHLine={hlineTarget}
        onAddHLine={addHLine}
        hlineBlocked={hlineBlocked}
        onMoveHLine={moveHLine}
        onOpenHLine={openHLine}
        tfMs={chartSec * 1000}
        // A share's candle runs only with the market open, and ends by its close at the latest (a weekly one: not today).
        countdown={!stock || (market?.state === 'open' && activeTf !== '1w')}
        closeCap={stock ? (market?.closesAt ?? null) : null}
        logScale={prefs.logScale}
        onLogScale={(on) => remember({ charts: { logScale: on } })}
        onDragLine={onDragLine}
        dragText={dragText}
        onLineAction={onLineAction}
        lineOverlays={lineOverlays}
        look={look}
        watermark={[`${symbolLabel}, ${activeTf}`, ...(instrumentName ? [instrumentName] : [])]}
        resetView={resetTick}
        focusTime={focusAt}
        previewing={lookOpen}
        onSettings={() => setLookOpen(true)}
        onContextMenu={(at) => setMenuAt({ x: at.x, y: at.y })}
        drawTool={cell?.tool}
        drawings={cell ? drawingsShown : undefined}
        onDrawings={cell ? drawingsQ.save : undefined}
        onToolDone={cell?.onToolDone}
        onDrawNote={drawNote}
        activeChart={cell?.active ?? true}
        sync={syncProps}
      />
    );
  const bgStyle = look.canvas.background.top ? ({ '--color-chart': look.canvas.background.top } as React.CSSProperties) : undefined;

  if (cell) {
    const slots = cell.slots;
    const panelHead = (title: string, Icon: typeof Bell) => (
      <div className="flex h-[44px] shrink-0 items-center gap-2 border-b border-line px-3 text-[13px] font-semibold pointer-coarse:h-[52px]">
        <Icon size={16} className="shrink-0 text-muted" aria-hidden />
        <span className="min-w-0 truncate">{title}</span>
      </div>
    );
    return (
      // A press anywhere in the chart makes it the active one (and still does its own thing).
      <div className="relative h-full min-h-0 min-w-0" onPointerDownCapture={cell.onActivate}>
        <div className={clsx('relative h-full overflow-hidden rounded-[3px] border bg-chart', cell.framed ? 'border-accent' : 'border-line')} style={bgStyle}>
          {chartBody}
        </div>
        {dialogs}
        {slots?.toolbar && createPortal(toolbar, slots.toolbar)}
        {slots?.warnings && createPortal(warnings, slots.warnings)}
        {slots?.signals &&
          createPortal(
            <>
              {panelHead(`Semnale Slingshot ${SLINGSHOT_VERSION} pe ${activeTf}`, ListChecks)}
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-2.5">
                {result ? (
                  <SignalsList
                    signals={result.signals}
                    precision={precision}
                    tz={chartTz}
                    shortColor={p.shortColor}
                    forming={{ long: result.last?.liveSignal ?? false, short: result.last?.liveShortSignal ?? false }}
                  />
                ) : candles.isError ? (
                  <p className="text-[13px] text-faint">Fără semnale: lumânările nu s-au putut încărca.</p>
                ) : (
                  <Loading />
                )}
              </div>
            </>,
            slots.signals,
          )}
        {slots?.alerts &&
          createPortal(
            <>
              {panelHead('Alerte', Bell)}
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                {alerts.length === 0 ? (
                  <p className="px-3 py-3 text-[13px] text-faint">Nicio alertă în istoricul încărcat.</p>
                ) : (
                  <ul className="divide-y divide-line-soft text-[13px]">
                    {alerts.map((a) => (
                      <li key={`${a.bar}-${a.type}`} className="flex items-start justify-between gap-3 px-3 py-2">
                        <span className="flex min-w-0 flex-wrap items-center gap-x-2">
                          {/* The icon stays with its name, on the name's first line. */}
                          <span className="flex min-w-0 items-start gap-2">
                            <span className="flex h-[1lh] shrink-0 items-center">
                              <AlertIcon type={a.type} />
                            </span>
                            <span>{ALERT_RO[a.type]}</span>
                          </span>
                          {a.count > 1 && <span className="text-faint">× {a.count} bare</span>}
                          {a.provisional && <span className="text-[12px] text-warn">neconfirmat</span>}
                        </span>
                        <span className="num shrink-0 text-[12px] text-faint">{fmtDateTime(a.time, chartTz)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>,
            slots.alerts,
          )}
        {slots?.trash &&
          createPortal(
            <button
              type="button"
              className={TOOL_BTN}
              disabled={!drawCount}
              onClick={removeDrawings}
              aria-label={drawCount ? `Șterge ${countRo(drawCount, 'desen', 'desene')}` : 'Niciun desen pe acest simbol'}
              title={drawCount ? `Șterge ${countRo(drawCount, 'desen', 'desene')} de pe ${symbolLabel}` : 'Niciun desen pe acest simbol'}
            >
              <Trash2 size={18} aria-hidden />
            </button>,
            slots.trash,
          )}
      </div>
    );
  }

  // FD-IOSCHART: the iOS app's chart, as before (the app draws the bar, the list and the tables).
  return (
    <div className="flex h-dvh flex-col gap-2">
      {dialogs}
      {warnings}
      <div className="flex min-h-[320px] flex-1">
        <div className="panel relative min-w-0 flex-1 overflow-hidden rounded-none border-x-0 border-b-0 bg-chart" style={bgStyle}>
          {chartBody}
        </div>
      </div>
    </div>
  );
}
