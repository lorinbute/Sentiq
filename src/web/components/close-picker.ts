// The eToro positions of a holding, one row each with its own "Vinde" (FD-ETOROROWS): their order, their P/L %, and
// what a row's "De vândut" field may hold.
import type { ClosablePosition, OrderResult, OrderTicket } from '../../shared/trading.ts';

/** The holding's positions, oldest first (those without a date keep eToro's order, after the dated ones). */
export function closeRows(positions: readonly ClosablePosition[], ids: readonly string[]): ClosablePosition[] {
  const want = new Set(ids);
  const rows = positions.filter((p) => want.has(p.id));
  return rows
    .map((p, i) => ({ p, i }))
    .sort((a, b) => (a.p.openedAt ?? Infinity) - (b.p.openedAt ?? Infinity) || a.i - b.i)
    .map((x) => x.p);
}

/** Its P/L against what was put in, %. */
export const pnlPct = (p: ClosablePosition) => (p.pnl !== null && p.invested !== null && p.invested > 0 ? (p.pnl / p.invested) * 100 : null);

/** Why a row's "De vândut" cannot be sent, or null: empty (the whole position) or a positive number within its units. */
export function rowUnitsProblem(text: string, units: number): string | null {
  const t = text.replace(',', '.').trim();
  if (t === '') return null;
  const v = Number(t);
  if (!Number.isFinite(v) || v <= 0) return 'un număr pozitiv';
  if (v > units + 1e-9) return `cel mult ${units}`;
  return null;
}

/**
 * FIX-CLOSEDONE (1 dec. 2026, the user: „dacă vând tot … ar trebui să închizi sheetul pentru că altceva nu mai pot
 * face”, „și pe site, evident”): after a close the platform accepted, nothing of the position is left to sell, so the
 * form closes instead of showing its result (and „Înapoi la poziții”, an empty list):
 * - eToro: a row sold whole (no units, or all of them) and no other row left; the list not read: its one position sold
 *   whole (several closed by one order may close only in part, which the answer says, so the result stays);
 * - a position's own close (futures, a share): its whole size or more, in units.
 * `rows`: the holding's rows as shown before the sale; `size`: the position's size (a position's close form only).
 */
export function nothingLeft(
  status: OrderResult['status'],
  ticket: { close?: OrderTicket['close']; amount: number; amountIn?: OrderTicket['amountIn'] },
  rows: readonly ClosablePosition[] | null,
  closeIds: readonly string[] | null,
  size: number | null,
): boolean {
  if (status === 'rejected' || status === 'unknown' || status === 'cancelled') return false;
  const close = ticket.close;
  if (close) {
    const sold = rows?.filter((r) => close.positionIds.includes(r.id)) ?? [];
    const whole = close.units === undefined || (sold.length > 0 && close.units >= sold.reduce((t, r) => t + r.units, 0) - 1e-9);
    if (!whole) return false;
    if (rows) return rows.every((r) => close.positionIds.includes(r.id));
    return closeIds !== null && closeIds.length === 1 && close.positionIds.includes(closeIds[0] as string);
  }
  if (size === null || !(size > 0) || (ticket.amountIn ?? 'base') !== 'base') return false;
  return ticket.amount >= size - 1e-9;
}
