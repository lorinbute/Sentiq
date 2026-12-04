// FD-TVLAYOUT §4–5: the order of a watch list's symbols and section titles (pure; shared by the chart's list, the
// Liste de urmărire page and the reorder's optimistic update).
import type { WatchListView } from '../shared/api-types.ts';

export type WatchSection = NonNullable<WatchListView['sections']>[number];
export type ListEntry = { kind: 'item'; coin: string } | { kind: 'section'; section: WatchSection };

export const SECTION_PREFIX = 'section:';
export const SECTION_TITLE_MAX = 40;
export const entryKey = (e: ListEntry): string => (e.kind === 'item' ? e.coin : `${SECTION_PREFIX}${e.section.id}`);
export const isSectionKey = (k: string): boolean => k.startsWith(SECTION_PREFIX);

/** The list's symbols and titles in one order: a title before the symbols after it (`at` symbols before it). */
export function entriesOf(list: Pick<WatchListView, 'coins' | 'sections'>): ListEntry[] {
  const sections = list.sections ?? [];
  const out: ListEntry[] = [];
  let k = 0;
  list.coins.forEach((coin, i) => {
    while (k < sections.length && (sections[k] as WatchSection).at <= i) out.push({ kind: 'section', section: sections[k++] as WatchSection });
    out.push({ kind: 'item', coin });
  });
  while (k < sections.length) out.push({ kind: 'section', section: sections[k++] as WatchSection });
  return out;
}

/** What shows: a folded section's symbols are hidden (up to the next title). */
export function visibleEntries(entries: readonly ListEntry[]): ListEntry[] {
  let folded = false;
  return entries.filter((e) => {
    if (e.kind === 'section') {
      folded = e.section.collapsed;
      return true;
    }
    return !folded;
  });
}

/** A new order of what shows → the whole order: a folded section's hidden symbols follow it. */
export function expandOrder(visibleKeys: readonly string[], entries: readonly ListEntry[]): string[] {
  const hidden = new Map<string, string[]>();
  let folded: string | null = null;
  for (const e of entries) {
    if (e.kind === 'section') {
      folded = e.section.collapsed ? entryKey(e) : null;
      if (folded) hidden.set(folded, []);
    } else if (folded) hidden.get(folded)?.push(e.coin);
  }
  const seen = new Set(visibleKeys);
  const out = visibleKeys.flatMap((k) => [k, ...(hidden.get(k) ?? [])]);
  // Anything left out (it should not be): at the end, in its order.
  for (const e of entries) {
    const k = entryKey(e);
    if (!seen.has(k) && !out.includes(k)) out.push(k);
  }
  return out;
}

/** The list with its symbols and titles in the order of `entries` (each title's `at` counted again). */
export function fromEntries(list: WatchListView, entries: readonly ListEntry[]): WatchListView {
  const coins: string[] = [];
  const sections: WatchSection[] = [];
  for (const e of entries) {
    if (e.kind === 'section') sections.push({ ...e.section, at: coins.length });
    else coins.push(e.coin);
  }
  return { ...list, coins, sections };
}

/** A list in a new whole order (what is shown before the server answers). */
export function withOrder(list: WatchListView, keys: readonly string[]): WatchListView {
  const byKey = new Map(entriesOf(list).map((e) => [entryKey(e), e]));
  return fromEntries(
    list,
    keys.map((k) => byKey.get(k)).filter((e): e is ListEntry => e !== undefined),
  );
}

/** The list without some symbols: the titles stay where they were among the others (as the server keeps them). */
export function dropCoins(list: WatchListView, coins: ReadonlySet<string>): WatchListView {
  return fromEntries(
    list,
    entriesOf(list).filter((e) => e.kind === 'section' || !coins.has(e.coin)),
  );
}

/**
 * A new title right above or below a symbol or a title, as the server puts it (FD-TVLAYOUT §4); `id` is a temporary
 * one (negative) until the server's answer. The list unchanged if the anchor is gone.
 */
export function insertSection(list: WatchListView, section: WatchSection, anchor: SectionAnchor, where: 'above' | 'below'): WatchListView {
  const entries = entriesOf(list);
  const at = entries.findIndex((e) => ('coin' in anchor ? e.kind === 'item' && e.coin === anchor.coin : e.kind === 'section' && e.section.id === anchor.section));
  if (at < 0) return list;
  entries.splice(where === 'above' ? at : at + 1, 0, { kind: 'section', section });
  return fromEntries(list, entries);
}

/** The section a symbol is in (the last title before it), or null. */
export function sectionOf(entries: readonly ListEntry[], coin: string): WatchSection | null {
  let current: WatchSection | null = null;
  for (const e of entries) {
    if (e.kind === 'section') current = e.section;
    else if (e.coin === coin) return current;
  }
  return null;
}

export type SectionAnchor = { coin: string } | { section: number };
