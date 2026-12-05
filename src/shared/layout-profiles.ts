// FD-LAYOUTPROFILES: the account's named profiles of the Charts screen (TradingView's named layouts): a layout of 1–9
// charts with each shown chart's symbol, interval and own indicators (the user: „1. A”), saved only with „Salvează”
// („2. A”), one list for every screen (a phone loads those of up to 4 charts, „3. A”). And the single chart a new tab
// (the site) or a start of the app (iOS) begins with („4. A”, „5. A”).
import { z } from 'zod';
import { DEFAULT_LAYOUT_ID, layoutById, layoutCellSchema, LAYOUT_MAX, PHONE_LAYOUT_MAX, type LayoutCell, type LayoutSync } from './layouts.ts';
import { chartOwnSchema, sameOwn, type ChartOwn } from './chart-own.ts';
import type { Timeframe } from './time.ts';

export const PROFILE_MAX = 20;
export const PROFILE_NAME_MAX = 50;
export const PROFILES_FULL = `Ai deja ${PROFILE_MAX} de profiluri: șterge unul ca să salvezi altul.`;
export const PROFILE_GONE = 'Profilul nu mai există.';
export const profileTaken = (name: string): string => `Există deja profilul „${name}”.`;

/** A profile's name as typed: the spaces at the ends do not count. */
export const profileName = (raw: string): string => raw.trim();
/** Two names are the same profile's without regard to case (asked before replacing it). */
export const sameProfileName = (a: string, b: string): boolean => profileName(a).toLocaleLowerCase('ro') === profileName(b).toLocaleLowerCase('ro');

export const profileNameSchema = z
  .string()
  .max(PROFILE_NAME_MAX * 4)
  .transform(profileName)
  .pipe(z.string().min(1, 'Scrie un nume.').max(PROFILE_NAME_MAX, `Numele are cel mult ${PROFILE_NAME_MAX} de caractere.`));

/** A chart of a profile: its symbol, interval and own indicators (always there: a profile stands alone). */
const profileCellSchema = layoutCellSchema.extend({ own: chartOwnSchema });
export type ProfileCell = z.infer<typeof profileCellSchema>;

/** A profile's layout: a known one, exactly its shown charts (none it hides), the active one among them. */
export const profileLayoutSchema = z
  .object({
    id: z.string(),
    cells: z.array(profileCellSchema).min(1).max(LAYOUT_MAX),
    active: z.number().int().min(0),
  })
  .strict()
  .superRefine((l, ctx) => {
    const def = layoutById(l.id);
    if (!def) ctx.addIssue({ code: 'custom', path: ['id'], message: 'aranjare necunoscută' });
    else if (l.cells.length !== def.count) ctx.addIssue({ code: 'custom', path: ['cells'], message: `aranjarea are ${def.count} grafice` });
    if (l.active >= l.cells.length) ctx.addIssue({ code: 'custom', path: ['active'], message: 'graficul activ nu e în aranjare' });
  });
export type ProfileLayout = z.infer<typeof profileLayoutSchema>;

/** A profile as the server sends it; `layout` null: saved by a newer Sentiq, it can only be renamed or deleted. */
export interface ProfileView {
  id: number;
  name: string;
  layout: ProfileLayout | null;
  updatedAt: number;
}
export interface ProfilesView {
  profiles: ProfileView[];
}

export const sortedProfiles = <T extends { name: string }>(list: readonly T[]): T[] => [...list].sort((a, b) => a.name.localeCompare(b.name, 'ro', { sensitivity: 'base' }));

/** A layout as a screen holds it: its charts in order (those a smaller layout hides after the shown ones). */
export interface ScreenLike {
  id: string;
  cells: LayoutCell[];
  active: number;
}

const normalOwn = (own: ChartOwn): ChartOwn => {
  const r = chartOwnSchema.safeParse(own);
  return r.success ? r.data : own;
};

/** The screen as a profile: its shown charts, each with its own indicators (the common ones where it has none). */
export function profileFromScreen(screen: ScreenLike, common: ChartOwn): ProfileLayout {
  const def = layoutById(screen.id) ?? layoutById(DEFAULT_LAYOUT_ID)!;
  const shown = screen.cells.slice(0, def.count);
  const cells = shown.map((c) => ({ symbol: c.symbol, tf: c.tf, own: normalOwn(c.own ?? common) }));
  return { id: def.id, cells, active: screen.active >= 0 && screen.active < cells.length ? screen.active : 0 };
}

/** A profile loaded: its charts, then the screen's remembered ones after them (FIX-LAYOUTKEEP), its active one. */
export function withProfile<T extends ScreenLike>(screen: T | null, p: ProfileLayout): ScreenLike {
  const rest = screen ? screen.cells.slice(p.cells.length) : [];
  return { id: p.id, cells: [...p.cells.map((c) => ({ ...c })), ...rest], active: p.active };
}

/** The screen still shows the profile: its layout, and each shown chart's symbol, interval and indicators (not which is active). */
export function sameAsProfile(screen: ScreenLike, p: ProfileLayout, common: ChartOwn): boolean {
  if (screen.id !== p.id) return false;
  return p.cells.every((c, i) => {
    const s = screen.cells[i];
    return !!s && s.symbol === c.symbol && s.tf === c.tf && sameOwn(normalOwn(s.own ?? common), c.own);
  });
}

/** A phone (the site under 768 px, the iPhone) loads profiles of up to 4 charts. */
export const fitsPhone = (p: ProfileLayout): boolean => p.cells.length <= PHONE_LAYOUT_MAX;

/**
 * FD-LAYOUTPROFILES §1: a new tab's (an app start's) screen, one chart: `urlKey` with `tf` and the common indicators;
 * the charts remembered from the saved layout after it (the saved active one left out: it is the single chart), so a
 * larger layout brings them back (at most `max`: 4 on a phone). With the symbol synced, all of them show `urlKey` (as
 * `cellsFor`).
 */
export function firstChart(saved: ScreenLike | undefined, urlKey: string, tf: Timeframe, sync: Pick<LayoutSync, 'symbol'>, common: ChartOwn, max: number = LAYOUT_MAX): ScreenLike {
  const kept = saved ? saved.cells.filter((_, i) => i !== saved.active).map((c) => (c.own ? c : { ...c, own: common })) : [];
  const cells = [{ symbol: urlKey, tf, own: common }, ...kept].slice(0, max).map((c) => (sync.symbol ? { ...c, symbol: urlKey } : c));
  return { id: DEFAULT_LAYOUT_ID, cells, active: 0 };
}
