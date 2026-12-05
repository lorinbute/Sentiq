// FD-INDTEMPLATES: the account's named templates of each indicator's settings (TradingView's „Template ▾” of drawings,
// in an indicator's settings): a list per indicator, at most TEMPLATE_MAX, names unique without regard to case. A
// standard indicator's template keeps what its „Intrări” and „Stil” tabs save (the inputs changed from TradingView's,
// the lines, the horizontal lines, the fills) and, the user's answer „2. b”, its eye and its pane's height;
// Slingshot's, the LMA's and [DE] VWAP's keep their whole settings, their eye and (the LMA) its pane's height.
import { z } from 'zod';
import { slingshotParamsSchema } from './indicator/params.ts';
import { lmaParamsSchema } from './indicator/lma-params.ts';
import { vwapIndParamsSchema } from './indicator/vwap-params.ts';
import { PREMIUM_KEYS, STUDY_IDS, studySchema, type PremiumKey, type StudyId } from './studies.ts';

/** Templates of one indicator (the user: „pot să fac mai multe template-uri”). */
export const TEMPLATE_MAX = 20;
export const TEMPLATE_NAME_MAX = 50;

/** A template's name as typed: the spaces at the ends do not count. */
export const templateName = (raw: string): string => raw.trim();
/** Two names are the same template's without regard to case (TradingView asks before replacing it). */
export const sameTemplateName = (a: string, b: string): boolean => templateName(a).toLocaleLowerCase('ro') === templateName(b).toLocaleLowerCase('ro');

const nameSchema = z
  .string()
  .max(TEMPLATE_NAME_MAX * 4)
  .transform(templateName)
  .pipe(z.string().min(1, 'numele șablonului e gol').max(TEMPLATE_NAME_MAX, `numele șablonului are cel mult ${TEMPLATE_NAME_MAX} de caractere`));

/** A standard indicator's template: what its two tabs save, its eye and its pane's height (none: the default one). */
export const studyTemplateSchema = studySchema.pick({ inputs: true, plots: true, hlines: true, fills: true, visible: true, height: true }).extend({ name: nameSchema }).strict();
export type StudyTemplate = z.infer<typeof studyTemplateSchema>;

const PREMIUM_SCHEMAS = {
  slingshot: slingshotParamsSchema,
  lma: lmaParamsSchema,
  devwap: vwapIndParamsSchema,
} as const;
/** A premium indicator's part of a chart: its eye and (the LMA) its pane's share of the chart's height. */
export const premiumChartSchema = z.object({ hidden: z.boolean().default(false), pane: z.number().min(0.1).max(0.7).optional() }).strict();
export type PremiumChart = z.infer<typeof premiumChartSchema>;
const premiumTemplateSchema = <S extends z.ZodType>(params: S) => z.object({ name: nameSchema, params, chart: premiumChartSchema.prefault({}) }).strict();
export type PremiumTemplate<K extends PremiumKey = PremiumKey> = {
  name: string;
  params: z.infer<(typeof PREMIUM_SCHEMAS)[K]>;
  chart: PremiumChart;
};

/** One indicator's list: within the limit, each name once. */
const listOf = <T extends z.ZodType<{ name: string }>>(item: T) =>
  z
    .array(item)
    .max(TEMPLATE_MAX, `cel mult ${TEMPLATE_MAX} de șabloane pentru un indicator`)
    .refine((list) => new Set(list.map((t) => t.name.toLocaleLowerCase('ro'))).size === list.length, 'fiecare nume de șablon o singură dată');

const templateSchemaOf = (id: TemplateKey): z.ZodType => (isPremiumKey(id) ? premiumTemplateSchema(PREMIUM_SCHEMAS[id]) : studyTemplateSchema);
const isPremiumKey = (id: string): id is PremiumKey => (PREMIUM_KEYS as readonly string[]).includes(id);

/** Whose templates: Sentiq's own indicators (`slingshot`, `lma`, `devwap`) and the standard ones, by their ids. */
export type TemplateKey = PremiumKey | StudyId;
export const TEMPLATE_KEYS = [...PREMIUM_KEYS, ...STUDY_IDS] as const;

const shape = Object.fromEntries(TEMPLATE_KEYS.map((id) => [id, listOf(templateSchemaOf(id) as z.ZodType<{ name: string }>).optional()])) as unknown as {
  [K in TemplateKey]: z.ZodOptional<z.ZodType<K extends PremiumKey ? PremiumTemplate<K>[] : StudyTemplate[]>>;
};

/**
 * The settings' `indicatorTemplates`: a list per indicator. A patch of one indicator replaces its list (the settings merge
 * objects key by key); an empty list is dropped. An indicator no longer known is dropped too (not refused): a template of
 * an indicator a later version removed must not block every other save.
 */
export const indicatorTemplatesSchema = z.object(shape).transform((r) => Object.fromEntries(Object.entries(r).filter(([, list]) => Array.isArray(list) && list.length > 0)) as IndicatorTemplates);
export type IndicatorTemplates = {
  [K in TemplateKey]?: K extends PremiumKey ? PremiumTemplate<K>[] : StudyTemplate[];
};

/** What stored templates keep when they no longer parse whole: each one that does, of the indicators still known. */
export function salvageIndicatorTemplates(stored: unknown): IndicatorTemplates {
  const out: Record<string, unknown[]> = {};
  if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return {};
  for (const [id, list] of Object.entries(stored)) {
    if (!(TEMPLATE_KEYS as readonly string[]).includes(id) || !Array.isArray(list)) continue;
    const schema = templateSchemaOf(id as TemplateKey);
    const kept: { name: string }[] = [];
    for (const item of list) {
      if (kept.length >= TEMPLATE_MAX) break;
      const r = schema.safeParse(item);
      if (r.success && !kept.some((t) => sameTemplateName(t.name, (r.data as { name: string }).name))) kept.push(r.data as { name: string });
    }
    if (kept.length) out[id] = kept;
  }
  return out as IndicatorTemplates;
}

/** The menu's order: alphabetical, as Romanian sorts (ă after a, ș after s). */
export function sortedTemplates<T extends { name: string }>(list: readonly T[] | undefined): T[] {
  return [...(list ?? [])].sort((a, b) => a.name.localeCompare(b.name, 'ro', { sensitivity: 'base' }) || a.name.localeCompare(b.name, 'ro'));
}

/** Saving `next` into `list`: a template of the same name replaced in place (TradingView's „replace”), else added. */
export function withTemplate<T extends { name: string }>(list: readonly T[] | undefined, next: T): { list: T[]; replaced: boolean; full: boolean } {
  const now = [...(list ?? [])];
  const at = now.findIndex((t) => sameTemplateName(t.name, next.name));
  if (at >= 0) {
    now[at] = next;
    return { list: now, replaced: true, full: false };
  }
  if (now.length >= TEMPLATE_MAX) return { list: now, replaced: false, full: true };
  return { list: [...now, next], replaced: false, full: false };
}

/** `list` without the template named `name`. */
export const withoutTemplate = <T extends { name: string }>(list: readonly T[] | undefined, name: string): T[] => (list ?? []).filter((t) => !sameTemplateName(t.name, name));

/** The message when a list is full (FD-INDTEMPLATES §2). */
export const TEMPLATES_FULL = `Ai deja ${TEMPLATE_MAX} de șabloane pentru acest indicator: șterge unul ca să salvezi altul.`;

/** What the form says while a template waits in it (FD-INDTEMPLATES §3, the user: „1. la salvează”). */
export const templateWaiting = (name: string): string => `Șablonul „${name}” e în formular: apasă Salvează ca să-l aplici.`;
export const templateSaved = (name: string): string => `Șablonul „${name}” a fost salvat.`;
export const templateDeleted = (name: string): string => `Șablonul „${name}” a fost șters.`;
