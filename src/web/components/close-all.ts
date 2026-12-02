// FD-CLOSEALL: „Închide tot” in words (as the iOS app's `CloseAllText`): what is sent, the confirmation, what did not close.
import type { PositionRow } from '../../shared/api-types.ts';
import type { CloseAllInput, CloseAllResult } from '../../shared/trading.ts';

/** A row as the confirmation names it: a share's ticker, a coin's pair (without its settlement), and its side. */
export function closeAllRow(symbol: string, side: string, stock: boolean): string {
  const pair = symbol.split(':')[0] ?? symbol;
  const s = side.toLowerCase();
  return `${stock ? (pair.split('/')[0] ?? pair) : pair} ${s === 'buy' ? 'long' : s === 'sell' ? 'short' : s}`;
}

/** The rows the confirmation names (eToro's positions with them). */
export function closeAllPositions(positions: readonly PositionRow[]): CloseAllInput['positions'] {
  return positions.map((p) => ({ symbol: p.symbol, side: p.side, ...(p.ref?.positionIds?.length ? { ids: p.ref.positionIds } : {}) }));
}

/** „Închizi toate pozițiile?” and what closes: „Se închid la prețul pieței cele 2 poziții de pe KuCoin: BTC/USDT long, ETH/USDT short.” */
export function closeAllConfirm(label: string, positions: readonly PositionRow[], stock: boolean): string {
  const names = positions.map((p) => closeAllRow(p.symbol, p.side, stock));
  const shown = names.slice(0, 6).join(', ');
  const more = names.length > 6 ? ` și încă ${names.length - 6}` : '';
  const what = names.length === 1 ? `Se închide la prețul pieței poziția ${shown} de pe ${label}.` : `Se închid la prețul pieței cele ${names.length} poziții de pe ${label}: ${shown}${more}.`;
  return `Închizi toate pozițiile?\n\n${what}`;
}

const STATUS_RO: Record<string, string> = { rejected: 'respins', error: 'eșuat', skipped: 'nu se poate închide din Sentiq' };

/** What did not close, a line each („ETH/USDT short: …”); empty when every position closed or was closed already. */
export function closeAllProblems(r: CloseAllResult, stock: boolean): string[] {
  return r.results.filter((x) => x.status !== 'sent' && x.status !== 'gone').map((x) => `${closeAllRow(x.symbol, x.side, stock)}: ${x.message ?? STATUS_RO[x.status] ?? x.status}`);
}
