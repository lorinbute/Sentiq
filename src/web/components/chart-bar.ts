// FD-TVLAYOUT §1: the Charts screen's bars, as TradingView's: flat buttons on the bar's background, lit on hover, the
// chosen one lit in the accent; thin separators between the groups.

/** A button of the top row: text, an icon and text, or an icon. */
export const BAR_BTN =
  'inline-flex h-[32px] shrink-0 items-center justify-center gap-1.5 rounded-md px-2 text-[13px] font-medium whitespace-nowrap text-text transition-colors hover:bg-hover disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent pointer-coarse:h-10';
/** Lit: the chosen timeframe, an open panel. */
export const BAR_ON = 'bg-hover text-accent';
/** An icon only (square). */
export const BAR_ICON = 'w-[32px] px-0 pointer-coarse:w-10';
/** „Tranzacționează”: the one strong button. */
export const BAR_PRIMARY =
  'inline-flex h-[30px] shrink-0 items-center justify-center gap-1.5 rounded-md bg-accent px-3 text-[13px] font-semibold whitespace-nowrap text-on-accent transition-colors hover:bg-accent-hover pointer-coarse:h-10';
/** A separator between groups. */
export const BAR_SEP = 'mx-1 h-5 w-px shrink-0 bg-line-strong';
/** A tool of the left bar (and of the phone's tools row). */
export const TOOL_BTN =
  'grid h-9 w-9 shrink-0 place-items-center rounded-md text-muted transition-colors hover:bg-hover hover:text-text disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent pointer-coarse:h-10 pointer-coarse:w-10';
export const TOOL_ON = 'bg-hover text-accent hover:text-accent';
