// FD-BOTSPAGE: what the Boți page shows of a bot, as the iOS app's cards (`BotGridCard`): its result, its share of the
// budget, its line, its timeline; the bots' order (FIX-BOTORDER); where its symbol's chart is.
import { sameInstrument, STRATEGY_RO, type BotView } from '../../../shared/bot.ts';
import type { WatchItem } from '../../../shared/api-types.ts';
import { stockChartPath } from '../../chart/paths.ts';
import { fmtDate, fmtDateTime, fmtNum } from '../../format.ts';

/** Running, scheduled, paused, with a problem or ending: everything but ended. */
export const isLive = (b: Pick<BotView, 'status'>): boolean => b.status !== 'ended';

/** The result: realized and, while open, unrealized. */
export const botPnl = (b: Pick<BotView, 'realized' | 'unrealized'>): number => b.realized + (b.unrealized ?? 0);

/** The result as a share of the budget, in percent; null without a budget. */
export const budgetShare = (b: Pick<BotView, 'realized' | 'unrealized' | 'maxAmount'>): number | null => (b.maxAmount > 0 ? (botPnl(b) / b.maxAmount) * 100 : null);

/** The budget in play, 0…1 (the bar). */
export const budgetUsed = (b: Pick<BotView, 'committed' | 'maxAmount'>): number => (b.maxAmount > 0 ? Math.min(1, Math.max(0, b.committed / b.maxAmount)) : 0);

/** The user (20 Nov 2026): the strategy and its interval, nothing else („Slingshot · 1h”). */
export const botLine = (b: Pick<BotView, 'strategy' | 'tf'>): string => `${STRATEGY_RO[b.strategy]} · ${b.tf}`;

/** „7 · 5 / 2” (trades · won / lost) and the success rate („71,4 %”, „—” without trades). */
export const botTrades = (b: Pick<BotView, 'trades' | 'wins'>): string => `${b.trades} · ${b.wins} / ${Math.max(0, b.trades - b.wins)}`;
export const botRate = (b: Pick<BotView, 'trades' | 'wins'>): string => (b.trades > 0 ? `${fmtNum((b.wins / b.trades) * 100, 1)} %` : '—');

/** The card's timeline: „Pornit 17 nov., 18:55 · se termină 30 nov.”, „Pornește …”, an ended bot „08 nov. – 16 nov.”. */
export function botFoot(b: Pick<BotView, 'status' | 'startsAt' | 'endsAt'>, tz: string): string {
  if (b.status === 'ended') return b.endsAt !== null ? `${fmtDate(b.startsAt, tz)} – ${fmtDate(b.endsAt, tz)}` : `Din ${fmtDate(b.startsAt, tz)}`;
  if (b.status === 'scheduled') return `Pornește ${fmtDateTime(b.startsAt, tz)}`;
  return `Pornit ${fmtDateTime(b.startsAt, tz)}${b.endsAt !== null ? ` · se termină ${fmtDate(b.endsAt, tz)}` : ''}`;
}

/** The page's title line: „2 activi · +12,40 USD” (the running ones; the result of those not ended). */
export function botsSubtitle(list: readonly BotView[]): string {
  const running = list.filter((b) => b.status === 'running').length;
  const pnl = list.filter(isLive).reduce((s, b) => s + botPnl(b), 0);
  const sign = pnl > 0 ? '+' : pnl < 0 ? '−' : '';
  return `${running === 1 ? '1 activ' : `${running} activi`} · ${sign}${fmtNum(Math.abs(pnl), 2, 2)} USD`;
}

/** FIX-BOTORDER: the bots in an order of ids: those named first, in its order; the others after, as listed. */
export function applyBotOrder<T extends { id: number }>(list: readonly T[], order: readonly number[]): T[] {
  const at = new Map(order.map((id, i) => [id, i]));
  return list
    .map((b, i) => ({ b, i }))
    .sort((x, y) => (at.get(x.b.id) ?? order.length + x.i) - (at.get(y.b.id) ?? order.length + y.i))
    .map((x) => x.b);
}

/** A section reordered (the running, or the ended): the whole order saved, the running first. */
export function sectionOrder(all: readonly BotView[], section: readonly number[], live: boolean): number[] {
  const other = all.filter((b) => isLive(b) !== live).map((b) => b.id);
  return live ? [...section, ...other] : [...other, ...section];
}

/** A bot's symbol's chart: a share's (a stocks bot), a coin's pair. */
export function botChartPath(symbol: string, area: string): string {
  const [base = symbol, quote = 'USDT'] = symbol.split(':')[0]?.split('/') ?? [symbol];
  return area === 'stocks' ? stockChartPath(base) : `/charts/${base}/${quote}`;
}

/** A new bot without a chart (as the app): the first coin of the user's lists, else BTC/USDT. */
export function firstCryptoPair(items: readonly WatchItem[] | undefined): string {
  const w = items?.find((i) => i.kind === 'crypto');
  return w ? `${w.coin}/${w.quote}` : 'BTC/USDT';
}

/**
 * FD-BOTSPAGE (the app's `BotPositionScreen`): the account's row of a bot's open position, by its pair (a share by its
 * ticker; a pair at eToro also compact, EURUSD) and side; of several, the one whose size is closest to the bot's.
 */
/**
 * FIX-ETOROOPENORDERS: the account's order a bot's opening waits as (eToro, until the market opens): a market order on
 * the instrument, buying for a long and selling for a short, one that can be cancelled; of several, the closest size.
 */
export function waitingOrderOf<T extends { symbol: string; side: string; type: string; amount: number | null; cancellable?: boolean }>(orders: readonly T[], bp: { symbol: string; side: string; qty: number }, area: string): T | null {
  const want = bp.side === 'long' ? 'buy' : 'sell';
  const found = orders.filter((o) => o.type === 'market' && o.cancellable !== false && o.side === want && sameInstrument(bp.symbol, o.symbol, area));
  const off = (o: T) => (o.amount === null ? Number.MAX_VALUE : Math.abs(o.amount - bp.qty));
  return [...found].sort((a, b) => off(a) - off(b))[0] ?? null;
}

export function accountRowOf<T extends { symbol: string; side: string; size: number | null; contracts: number }>(rows: readonly T[], bp: { symbol: string; side: string; qty: number }, area: string): T | null {
  const found = rows.filter((r) => sameInstrument(bp.symbol, r.symbol, area) && r.side === bp.side);
  const off = (r: T) => Math.abs(Math.abs(r.size ?? r.contracts) - bp.qty);
  return [...found].sort((a, b) => off(a) - off(b))[0] ?? null;
}
