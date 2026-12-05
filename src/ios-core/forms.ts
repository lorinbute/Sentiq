// Sentiq.iOS TD-V4-S2 §2: the settings forms of the chart's indicators (Slingshot, LMA, a standard indicator), as the
// chart page's drawer has them: a draft, the same fields, values, rules and messages (study-form.ts, premium-form.ts),
// described for the app's native sheet. The app sends the edits (`set`), the tab, „Valorile implicite” and „Salvează”;
// a save gives back the settings patch the app sends to the server, then the app says how that went (`saved`).
// FD-INDTEMPLATES: the indicator's templates (one put in the form, waiting for „Salvează”; the form saved as one; one
// deleted) and „Aplică pe toate graficele” (`applyAll`, then the grid's `applyEverywhere` over both layouts).
import { isInputActive } from 'oakscriptjs';
import { DEFAULT_SLINGSHOT_PARAMS, slingshotParamsSchema, SLINGSHOT_TITLE, type SlingshotParams } from '../shared/indicator/params.ts';
import { DEFAULT_LMA_PARAMS, LMA_TITLE, lmaParamsSchema, type LmaParams } from '../shared/indicator/lma-params.ts';
import type { Study, StudyMemoryEntry } from '../shared/studies.ts';
import type { HostValue } from '../web/embed.ts';
import type { HostForm } from '../web/host-form-model.ts';
import { LMA_GROUPS, lmaLocked, premiumCheck, premiumHostField, SLINGSHOT_GROUPS, VWAP_IND_GROUPS, VWAP_IND_INTRO, type GroupDef } from '../web/chart/premium-form.ts';
import { DEFAULT_VWAP_IND_PARAMS, VWAP_IND_TITLE, vwapIndParamsSchema } from '../shared/indicator/vwap-params.ts';
import { STUDY_MODULES } from '../web/indicators/catalog.ts';
import { STUDY_META } from '../web/indicators/catalog-meta.ts';
import { memoryOf, rememberStudy } from '../web/indicators/memory.ts';
import { activeIn, checkStudyDraft, describeStudy, studyDefaults, studyDraftOf, studyHostForm, studyToSave, type DraftSetter, type StudyDraft } from '../web/indicators/study-form.ts';
import { lastResults } from './chart.ts';
import { appliedNote, lookOf, onLayout, premiumChartOf, premiumChartPrefs, type Everywhere } from '../web/chart/apply-all.ts';
import {
  salvageIndicatorTemplates,
  sameTemplateName,
  sortedTemplates,
  templateDeleted,
  templateName,
  templateSaved,
  templateWaiting,
  TEMPLATE_NAME_MAX,
  TEMPLATES_FULL,
  withoutTemplate,
  withTemplate,
  type PremiumChart,
  type TemplateKey,
} from '../shared/indicator-templates.ts';
import { chartOwnSchema, type ChartOwn, type ChartOwnPrefs } from '../shared/chart-own.ts';
import type { SavedLayout } from '../shared/layouts.ts';
import type { PremiumKey } from '../shared/studies.ts';

type Status = 'idle' | 'saving' | 'saved' | { error: string };

interface PremiumSession {
  kind: 'premium';
  settingsKey: 'indicator' | 'lma' | 'vwapInd';
  title: string;
  draft: Record<string, unknown>;
  defaults: Record<string, unknown>;
  groups: GroupDef<Record<string, unknown>>[];
  locked: ((d: Record<string, unknown>) => Record<string, unknown> | null) | null;
}

interface StudySession {
  kind: 'study';
  study: Study;
  name: string;
  draft: StudyDraft;
  tab: 'inputs' | 'style';
}

type Template = { name: string } & Record<string, unknown>;

type Session = (PremiumSession | StudySession) & {
  id: number;
  invalid: string | null;
  status: Status;
  setters: Map<string, (d: never, v: HostValue) => unknown>;
  /** FD-INDTEMPLATES: the indicator's templates, as saved. */
  key: TemplateKey;
  templates: Template[];
  /** A template in the form, waiting for „Salvează”: its name and what the form has no field for. */
  pending: { name: string; visible?: boolean; height?: number; chart?: PremiumChart } | null;
  /** A premium indicator's part of this chart (its eye, the LMA's pane), as it is. */
  chart: PremiumChart;
  /** The request on its way: the templates' list it sends, or the indicator as it saves it (kept when it is saved). */
  sending: { templates: Template[]; note: string } | { study?: Study; chart?: PremiumChart } | null;
  /** What the last request did, in place of „Setările au fost salvate.”. */
  note: string | null;
};

const sessions = new Map<number, Session>();
let nextId = 1;

export type FormArgs =
  | { op: 'open'; target: string; settings: { indicator?: unknown; lma?: unknown; vwapInd?: unknown; studies?: Study[]; indicatorTemplates?: unknown; charts?: Partial<ChartOwnPrefs> } }
  | { op: 'set'; id: number; key: string; value: HostValue }
  | { op: 'tab'; id: number; tab: 'inputs' | 'style' }
  | { op: 'defaults'; id: number }
  | { op: 'save'; id: number; settings?: { studies?: Study[]; studyMemory?: StudyMemoryEntry[] } }
  | { op: 'saved'; id: number; error?: string | null; count?: number }
  | { op: 'close'; id: number }
  | { op: 'template'; id: number; name: string }
  | { op: 'saveTemplate'; id: number; name: string; replace?: boolean }
  | { op: 'deleteTemplate'; id: number; name: string }
  | { op: 'applyAll'; id: number; settings?: { studyMemory?: StudyMemoryEntry[] } };

/** The form, and what the app does next: a patch to send, a name to ask about replacing, a problem to show, „Aplică pe toate graficele” to run. */
export interface FormAnswer {
  id: number;
  form: HostForm | null;
  patch?: Record<string, unknown>;
  /** „Salvează ca șablon”: a template of that name exists (its name as saved): replace it? */
  ask?: string;
  /** „Salvează ca șablon” refused: why. */
  problem?: string;
  /** „Aplică pe toate graficele”: what to give every chart that has the indicator, and the other settings to save with it. */
  all?: { what: Everywhere; extra: Record<string, unknown> };
}

const PREMIUM_KEY = { indicator: 'slingshot', lma: 'lma', vwapInd: 'devwap' } as const;

/**
 * The template parts of the form's state: its names, a template waiting (still said after a template saved or deleted:
 * only a save of the settings applies it, and empties `pending`), the last request's note.
 */
function templateParts(s: Session): Pick<HostForm, 'templates' | 'hint' | 'note'> {
  const quiet = s.status === 'saving' || s.invalid !== null;
  return { templates: sortedTemplates(s.templates).map((t) => t.name), hint: s.pending && !quiet ? templateWaiting(s.pending.name) : null, note: s.status === 'saved' ? s.note : null };
}

/** The form's values as they would be saved (the problem shown, on its tab); null when they cannot be. */
function checked(s: Session): { premium: Record<string, unknown> } | { study: Study } | null {
  if (s.kind === 'premium') {
    const schema = s.settingsKey === 'indicator' ? slingshotParamsSchema : s.settingsKey === 'lma' ? lmaParamsSchema : vwapIndParamsSchema;
    const r = premiumCheck(schema as never, s.draft as SlingshotParams & LmaParams, s.groups as never);
    if (!r.ok) {
      s.invalid = r.invalid;
      return null;
    }
    s.invalid = null;
    return { premium: r.data as unknown as Record<string, unknown> };
  }
  const mod = STUDY_MODULES[s.study.id];
  if (!mod) return null;
  const problem = checkStudyDraft(mod, s.draft, activeIn(isInputActive as never, mod, s.draft));
  if (problem) {
    s.invalid = problem.invalid;
    s.tab = problem.tab;
    return null;
  }
  s.invalid = null;
  const next = studyToSave(s.study, mod, s.draft);
  if (!s.pending) return { study: next };
  // A template's eye and pane height (the user: „2. b”); none: the default height.
  const { height: _height, ...rest } = next;
  return { study: { ...rest, visible: s.pending.visible ?? next.visible, ...(s.pending.height !== undefined ? { height: s.pending.height } : {}) } };
}

/**
 * FD-INDTEMPLATES §5 (the app's grid): `what` on every chart of both layouts that has the indicator, this screen's
 * (`here`, its hidden charts included) and the other device size's (`there`, as saved); `common`: what a chart without
 * its own shows. `there` is null when none of its charts has it (nothing to save there).
 */
export function applyEverywhere(args: { what: Everywhere; here: SavedLayout; there?: SavedLayout | null; common: unknown }): { here: SavedLayout; there: SavedLayout | null; count: number } {
  const common = chartOwnSchema.parse(args.common ?? {});
  const norm = (l: SavedLayout): SavedLayout => ({ ...l, cells: l.cells.map((c) => (c.own ? { ...c, own: chartOwnSchema.safeParse(c.own).data ?? c.own } : c)) });
  const here = onLayout(norm(args.here), common, args.what);
  const there = args.there && Array.isArray(args.there.cells) ? onLayout(norm(args.there), common, args.what) : null;
  return { here: here.layout, there: there?.count ? there.layout : null, count: here.count + (there?.count ?? 0) };
}

/** The form as the sheet draws it, with the setters of its fields registered on the session. */
function describe(s: Session): HostForm | null {
  if (s.kind === 'premium') {
    const setters = new Map<string, (d: never, v: HostValue) => unknown>();
    const forced = s.locked?.(s.draft) ?? null;
    const add = (key: string, fn: (d: Record<string, unknown>, v: HostValue) => Record<string, unknown>) => {
      setters.set(`p:${key}`, fn as never);
      return `p:${key}`;
    };
    const form: HostForm = {
      target: PREMIUM_KEY[s.settingsKey],
      title: s.title,
      premium: true,
      intro: s.settingsKey === 'vwapInd' ? VWAP_IND_INTRO : 'Aceleași nume, limite și valori implicite ca în TradingView.',
      groups: s.groups.map((g) => ({ title: g.title, fields: g.fields.map((f) => premiumHostField(f, s.draft, forced, add)) })),
      invalid: s.invalid,
      error: typeof s.status === 'object' ? s.status.error : null,
      saving: s.status === 'saving',
      saved: s.status === 'saved' && !s.invalid,
      ...templateParts(s),
    };
    s.setters = setters;
    return form;
  }
  const mod = STUDY_MODULES[s.study.id];
  if (!mod) return null;
  const active = activeIn(isInputActive as never, mod, s.draft);
  const parts = describeStudy({ mod, study: s.study, draft: s.draft, result: lastResults.get(s.study.uid) ?? null, active });
  s.setters = parts.setters as unknown as Session['setters'];
  return {
    ...studyHostForm({
      uid: s.study.uid,
      name: s.name,
      mod,
      tab: s.tab,
      parts,
      invalid: s.invalid,
      error: typeof s.status === 'object' ? s.status.error : null,
      saving: s.status === 'saving',
      saved: s.status === 'saved',
    }),
    ...templateParts(s),
  };
}

/** A premium indicator's form: its saved settings (the LMA's merged over its defaults, as the page does). */
function premiumSession(settingsKey: PremiumSession['settingsKey'], settings: Extract<FormArgs, { op: 'open' }>['settings']): PremiumSession {
  if (settingsKey === 'vwapInd') {
    // FD-VWAPIND: [DE] VWAP's form, as Slingshot's.
    const parsed = vwapIndParamsSchema.safeParse(settings.vwapInd ?? {});
    const defaults = DEFAULT_VWAP_IND_PARAMS as unknown as Record<string, unknown>;
    return {
      kind: 'premium',
      settingsKey,
      title: VWAP_IND_TITLE,
      draft: parsed.success ? (parsed.data as unknown as Record<string, unknown>) : defaults,
      defaults,
      groups: VWAP_IND_GROUPS as unknown as GroupDef<Record<string, unknown>>[],
      locked: null,
    };
  }
  const isS = settingsKey === 'indicator';
  const parsed = isS ? slingshotParamsSchema.safeParse(settings.indicator ?? {}) : lmaParamsSchema.safeParse(settings.lma ?? {});
  const defaults = (isS ? DEFAULT_SLINGSHOT_PARAMS : DEFAULT_LMA_PARAMS) as unknown as Record<string, unknown>;
  return {
    kind: 'premium',
    settingsKey,
    title: isS ? SLINGSHOT_TITLE : LMA_TITLE,
    draft: isS ? (parsed.success ? (parsed.data as unknown as Record<string, unknown>) : defaults) : { ...defaults, ...(parsed.success ? (parsed.data as unknown as Record<string, unknown>) : {}) },
    defaults,
    groups: (isS ? SLINGSHOT_GROUPS : LMA_GROUPS) as unknown as GroupDef<Record<string, unknown>>[],
    locked: isS ? null : (lmaLocked as unknown as PremiumSession['locked']),
  };
}

export function formCall(args: FormArgs): FormAnswer {
  if (args.op === 'open') {
    const id = nextId++;
    const templatesOf = (key: TemplateKey) => (salvageIndicatorTemplates(args.settings.indicatorTemplates)[key] ?? []) as unknown as Template[];
    const common = { id, invalid: null, status: 'idle' as Status, setters: new Map(), pending: null, sending: null, note: null };
    let s: Session;
    const premiumKey = args.target === 'slingshot' ? 'indicator' : args.target === 'lma' ? 'lma' : args.target === 'devwap' ? 'vwapInd' : null;
    if (premiumKey) {
      const key = PREMIUM_KEY[premiumKey];
      s = { ...premiumSession(premiumKey, args.settings), ...common, key, templates: templatesOf(key), chart: premiumChartOf(key, args.settings.charts) };
    } else if (args.target.startsWith('study:')) {
      const uid = args.target.slice(6);
      const study = (args.settings.studies ?? []).find((x) => x.uid === uid);
      const mod = study ? STUDY_MODULES[study.id] : undefined;
      const meta = study ? STUDY_META.find((m) => m.id === study.id) : undefined;
      if (!study || !mod || !meta) return { id: 0, form: null };
      s = { kind: 'study', study, name: meta.name, draft: studyDraftOf(mod, study), tab: 'inputs', ...common, key: study.id, templates: templatesOf(study.id), chart: { hidden: false } };
    } else return { id: 0, form: null };
    sessions.set(id, s);
    return { id, form: describe(s) };
  }
  const s = sessions.get(args.id);
  if (!s) return { id: args.id, form: null };
  const answer = (more: Omit<FormAnswer, 'id' | 'form'> = {}): FormAnswer => ({ id: s.id, form: describe(s), ...more });
  switch (args.op) {
    case 'set': {
      const fn = s.setters.get(args.key);
      if (fn) {
        (s as { draft: unknown }).draft = fn(s.draft as never, args.value);
        // An edit after a save: the "saved" note goes, as in the drawer (its status stays until the next save).
      }
      return answer();
    }
    case 'tab':
      if (s.kind === 'study') s.tab = args.tab;
      return answer();
    case 'defaults': {
      s.invalid = null;
      s.pending = null;
      if (s.kind === 'premium') s.draft = { ...s.defaults };
      else {
        const mod = STUDY_MODULES[s.study.id];
        if (mod) s.draft = studyDefaults(mod);
      }
      return answer();
    }
    case 'save': {
      const v = checked(s);
      if (!v) return answer();
      s.status = 'saving';
      if ('premium' in v && s.kind === 'premium') {
        // A template's eye and pane on this chart go in the same request (the app splits them to the chart's own part).
        const chart = s.pending?.chart;
        s.sending = chart ? { chart } : {};
        return answer({ patch: { [s.settingsKey]: v.premium, ...(chart ? { charts: premiumChartPrefs(s.key as PremiumKey, chart) } : {}) } });
      }
      if (!('study' in v)) return answer();
      const next = v.study;
      s.sending = { study: next };
      // As the page's saveStudy: the list with this one replaced, its settings remembered (FD-STUDYMEMORY).
      const list = args.settings?.studies ?? [];
      const memory = args.settings?.studyMemory ?? [];
      return answer({ patch: { studies: list.map((x) => (x.uid === next.uid ? next : x)), studyMemory: rememberStudy(memory, memoryOf(next)) } });
    }
    case 'applyAll': {
      const v = checked(s);
      if (!v) return answer();
      s.status = 'saving';
      if ('premium' in v && s.kind === 'premium') {
        const chart = s.pending?.chart ?? s.chart;
        s.sending = { chart };
        return answer({ all: { what: { kind: 'premium', key: s.key as PremiumKey, chart }, extra: { [s.settingsKey]: v.premium } } });
      }
      if (!('study' in v)) return answer();
      s.sending = { study: v.study };
      const memory = args.settings?.studyMemory ?? [];
      return answer({ all: { what: { kind: 'study', id: v.study.id, look: lookOf(v.study) }, extra: { studyMemory: rememberStudy(memory, memoryOf(v.study)) } } });
    }
    case 'template': {
      const t = s.templates.find((x) => x.name === args.name);
      if (!t) return answer();
      if (s.kind === 'premium') {
        s.draft = { ...(t.params as Record<string, unknown>) };
        s.pending = { name: t.name, chart: t.chart as PremiumChart };
      } else {
        const mod = STUDY_MODULES[s.study.id];
        if (!mod) return answer();
        const look = t as unknown as Pick<Study, 'inputs' | 'plots' | 'hlines' | 'fills' | 'visible' | 'height'>;
        s.draft = studyDraftOf(mod, { ...s.study, inputs: look.inputs, plots: look.plots, hlines: look.hlines, fills: look.fills });
        s.pending = { name: t.name, visible: look.visible, ...(look.height !== undefined ? { height: look.height } : {}) };
      }
      s.invalid = null;
      s.status = 'idle';
      s.note = null;
      return answer();
    }
    case 'saveTemplate': {
      const name = templateName(args.name);
      if (!name) return answer();
      if (name.length > TEMPLATE_NAME_MAX) return answer({ problem: `Numele are cel mult ${TEMPLATE_NAME_MAX} de caractere.` });
      const v = checked(s);
      if (!v) return answer({ problem: s.invalid ?? 'Valorile din formular nu sunt valide.' });
      const existing = s.templates.find((t) => sameTemplateName(t.name, name));
      if (existing && !args.replace) return answer({ ask: existing.name });
      const item: Template = 'premium' in v ? { name, params: v.premium, chart: s.pending?.chart ?? s.chart } : { name, ...lookOf(v.study) };
      const r = withTemplate(s.templates, item);
      if (r.full) return answer({ problem: TEMPLATES_FULL });
      s.status = 'saving';
      s.sending = { templates: r.list, note: templateSaved(name) };
      return answer({ patch: { indicatorTemplates: { [s.key]: r.list } } });
    }
    case 'deleteTemplate': {
      const list = withoutTemplate(s.templates, args.name);
      s.status = 'saving';
      s.sending = { templates: list, note: templateDeleted(args.name) };
      return answer({ patch: { indicatorTemplates: { [s.key]: list } } });
    }
    case 'saved': {
      const sent = s.sending;
      s.sending = null;
      if (args.error) {
        s.status = { error: args.error };
        s.note = null;
        return answer();
      }
      s.status = 'saved';
      if (sent && 'templates' in sent) {
        s.templates = sent.templates;
        s.note = sent.note;
        return answer();
      }
      // The settings saved: the form's copy is now the saved one (its eye, its height), a template no longer waits.
      if (sent?.study && s.kind === 'study') s.study = sent.study;
      if (sent?.chart) s.chart = sent.chart;
      s.pending = null;
      s.note = args.count !== undefined ? appliedNote(args.count) : null;
      return answer();
    }
    case 'close':
      sessions.delete(s.id);
      return { id: s.id, form: null };
  }
}

// Kept for the types (the LMA params' type is used through the schema).
export type { LmaParams, DraftSetter };
