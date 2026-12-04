// The symbol list's width and whether it is hidden (FD-CHARTTV §3): kept in this browser, as each screen wants its own.
// FD-TVLAYOUT §1: the right panel shows the list, Slingshot's signals or the alerts (TradingView's right bar).

export const WATCHLIST_MIN = 200;
export const WATCHLIST_MAX = 560;
export const WATCHLIST_DEFAULT = 300;
const KEY = 'sentiq:watchlist';

export const SIDE_PANELS = ['list', 'signals', 'alerts'] as const;
export type SidePanel = (typeof SIDE_PANELS)[number];

export interface WatchlistPrefs {
  width: number;
  hidden: boolean;
  /** The panel shown (FD-TVLAYOUT §1); the list until another is chosen. */
  panel: SidePanel;
}

/** A width within the limits (and at most half the row, when its width is known). */
export function clampWidth(width: number, rowWidth?: number): number {
  const max = rowWidth && rowWidth > 0 ? Math.min(WATCHLIST_MAX, Math.floor(rowWidth / 2)) : WATCHLIST_MAX;
  const w = Number.isFinite(width) ? Math.round(width) : WATCHLIST_DEFAULT;
  return Math.max(WATCHLIST_MIN, Math.min(Math.max(WATCHLIST_MIN, max), w));
}

/** What a stored value says; anything unreadable is the default (shown, 300 px). */
export function parsePrefs(raw: string | null): WatchlistPrefs {
  try {
    const v = raw ? (JSON.parse(raw) as Partial<WatchlistPrefs>) : {};
    const panel = (SIDE_PANELS as readonly unknown[]).includes(v.panel) ? (v.panel as SidePanel) : 'list';
    return { width: clampWidth(typeof v.width === 'number' ? v.width : WATCHLIST_DEFAULT), hidden: v.hidden === true, panel };
  } catch {
    return { width: WATCHLIST_DEFAULT, hidden: false, panel: 'list' };
  }
}

export function readPrefs(): WatchlistPrefs {
  try {
    return parsePrefs(localStorage.getItem(KEY));
  } catch {
    return parsePrefs(null);
  }
}

export function writePrefs(p: WatchlistPrefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    // A private window: the choice lasts this visit.
  }
}
