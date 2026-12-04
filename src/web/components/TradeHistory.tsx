// FD-TRADES: „Istoric tranzacții”: a row per trade of the account (a position from its entry to its exit), the bots'
// with their SL / TP, the platform's not made by a bot; the trades closed in the page's period, and the bots' open ones.
// FD-TRADEDETAIL: a row opens the trade: its result before and after the fees, the fees, the funding, its details.
import { useState, type KeyboardEvent } from 'react';
import { clsx } from 'clsx';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { History } from 'lucide-react';
import type { AccountView, AllHistoryRow, DaySums, HistoryMarket, StatsPeriod, TradeHistory, TradeHistoryRow } from '../../shared/api-types.ts';
import { providerById } from '../../shared/providers.ts';
import { tradeBreakdown } from '../../shared/trade-detail.ts';
import { api, ApiError, qs } from '../api.ts';
import { isFxRate } from '../../shared/fx.ts';
import { amountIn, autoDigits, fmtDateTime, fmtNum, fmtPrice, fmtWeekday } from '../format.ts';
import { useTz } from '../hooks.ts';
import { codeRo, SHOW_RAW, tradesRo } from './account-text.ts';
import { Pnl } from './bots/bot-ui.tsx';
import { CoinLogo } from './icons.tsx';
import { ErrorNote, Loading, Panel, Warning } from './ui.tsx';
import { Modal } from './Modal.tsx';
import { ProviderLogo } from './ProviderLogo.tsx';
import { DailyPnlPanel, DailyPnlPlaceholder, DayHead } from './TradeDays.tsx';
import { dayGroups, showsChart, type RowGroup } from '../trade-days.ts';

export const historyKey = (id: number, period: StatsPeriod) => ['portfolio-history', id, period] as const;
export const historyUrl = (id: number, period: StatsPeriod, force = false) => `/api/portfolio/${id}/history${qs({ period, force: force ? '1' : undefined })}`;

/** Rows shown at first, and added by „Arată încă”. */
export const HISTORY_PAGE = 50;

const MARKET_RO: Record<HistoryMarket, string> = { spot: 'Spot', futures: 'Futures', stock: 'Acțiuni', cfd: 'CFD', crypto: 'Crypto', other: 'Derivat' };

/** „Futures 3×”, „CFD 5×”, „Spot”: the leverage where it counts (futures always, a CFD above 1×). */
export function marketText(r: Pick<TradeHistoryRow, 'market' | 'leverage'>): string {
  const lev = r.leverage;
  const show = lev !== null && lev > 0 && (r.market === 'futures' || ((r.market === 'cfd' || r.market === 'other') && lev > 1));
  return show ? `${MARKET_RO[r.market]} ${fmtNum(lev, 1)}×` : MARKET_RO[r.market];
}

const PERIOD_RO: Record<StatsPeriod, string> = { today: 'ziua de azi', '7d': 'ultimele 7 zile', '30d': 'ultimele 30 de zile', '90d': 'ultimele 90 de zile' };
/** FD-TRADEDAYS: the chart's total („Total pe 30 de zile”). */
const PERIOD_TOTAL: Record<StatsPeriod, string> = { today: 'azi', '7d': 'pe 7 zile', '30d': 'pe 30 de zile', '90d': 'pe 90 de zile' };

/**
 * FD-TRADEDAYS §4: „Câștig zilnic” over the history, for a period of several days with a closed trade; its place kept
 * while the history loads (`loading`).
 */
function DailyPnl({ h, loading, period, tz }: { h: Pick<TradeHistory, 'days' | 'sumsCurrency'> | undefined; loading: boolean; period: StatsPeriod; tz: string }) {
  if (period === 'today') return null;
  if (!h) return loading ? <DailyPnlPlaceholder periodLabel={PERIOD_TOTAL[period]} /> : null;
  if (!showsChart(h.days)) return null;
  return <DailyPnlPanel days={h.days} currency={h.sumsCurrency} periodLabel={PERIOD_TOTAL[period]} tz={tz} />;
}

/** A percent with the PnL's signs (+ and the minus sign, as `Pnl` writes the amount next to it). */
const signedPct = (v: number): string => `${v > 0 ? '+' : v < 0 ? '−' : ''}${fmtNum(Math.abs(v), 2, 2)}%`;

/** IBKR's reports follow the New York trading day. */
const ET = 'America/New_York';

/** The panel's notes (FD-TRADES §5): what is missing from the list, and why. */
export function historyNotes(h: TradeHistory, account: Pick<AccountView, 'exchange' | 'kind'>): string[] {
  const name = providerById(account.exchange)?.name ?? account.exchange;
  const who = account.kind === 'stocks' ? 'brokerul' : 'exchange-ul';
  const out: string[] = [];
  if (!h.supported) out.push(`${name} nu dă prin API istoricul pozițiilor închise: aici apar doar tranzacțiile boților Sentiq.`);
  if (h.error) out.push(`Istoricul contului nu s-a putut citi (${codeRo(h.error.code, who)}${SHOW_RAW.has(h.error.code) ? `: ${h.error.message}` : ''}): se văd doar tranzacțiile boților.`);
  if (h.asOf !== null && !h.error) {
    out.push(
      h.asOf < h.from
        ? `${name} trimite tranzacțiile unei zile după închiderea ei: cele de azi apar după raportul de mâine.`
        : `Datele contului: până la închiderea bursei de ${fmtWeekday(h.asOf, ET)}.`,
    );
  }
  if (h.limited && !h.error) out.push('Istoricul contului e prea lung: Sentiq a citit doar o parte din el.');
  if (h.truncated) out.push('Sunt mai multe tranzacții decât se pot afișa: se văd cele mai recente.');
  return out;
}

/** Where the trade's symbol opens on the chart (a share, a coin's USDT pair, a crypto pair); none for an unknown one. */
function chartOf(r: TradeHistoryRow, share: boolean): string | null {
  const [base, quote] = r.symbol.split('/');
  if (!base || !/^[A-Z0-9][A-Z0-9.-]{0,19}$/.test(base)) return null;
  if (share) return `/charts/s/${encodeURIComponent(base)}`;
  return `/charts/${base}/${quote ?? 'USDT'}`;
}

/** FIX-TRADESOLD: where a level taken from the orders sent from Sentiq comes from. */
export const FROM_JOURNAL = 'Din ordinele trimise din Sentiq: o schimbare făcută direct pe platformă nu se vede aici.';

/** The SL / TP cell: the level (with where it comes from, when not the platform's), or a dash that says why. */
function Level({ value, digits, tone, missing, title }: { value: number | null; digits: number; tone: string; missing: string; title?: string }) {
  if (value === null) {
    return (
      <span className="text-faint" title={missing}>
        —
      </span>
    );
  }
  return (
    <span className={tone} title={title}>
      {fmtPrice(value, digits)}
    </span>
  );
}

/** What a row shows the same way in the table and on a phone's card. */
function rowView(r: TradeHistoryRow, stocks: boolean) {
  // Shares in cents (as on their chart); coins with the finer steps they need.
  const share = stocks && r.market !== 'crypto';
  const ref = r.entry ?? r.exit ?? r.sl ?? r.tp ?? 1;
  const d = isFxRate(r.symbol) ? autoDigits(ref, true) : share ? (Math.abs(ref) < 1 ? 4 : 2) : autoDigits(ref);
  const base = r.symbol.split('/')[0] ?? r.symbol;
  const to = chartOf(r, share);
  const name = (
    <>
      <CoinLogo coin={base} size={18} badge={share} square={share} />
      {r.symbol}
    </>
  );
  const symbol = to ? (
    <Link to={to} className="flex w-fit items-center gap-2 font-semibold whitespace-nowrap text-text" onClick={(e) => e.stopPropagation()}>
      {name}
    </Link>
  ) : (
    <span className="flex items-center gap-2 font-semibold whitespace-nowrap">{name}</span>
  );
  const unknown = r.source === 'bot' ? 'Nu a avut, sau nu se știe (o tranzacție mai veche).' : stocks ? 'Brokerul nu îl dă în istoric.' : 'Exchange-ul nu păstrează SL / TP în istoricul pozițiilor.';
  const source = r.bot ? `Bot ${r.bot.name}` : 'din cont';
  const sourceTitle = r.bot ? `Făcută de botul „${r.bot.name}”` : 'Din istoricul contului: făcută de mână, din Sentiq sau de altă aplicație';
  const sideTone = r.side === 'long' ? 'text-bull' : r.side === 'short' ? 'text-bear' : 'text-faint';
  const sideText = r.side === 'long' ? 'Long' : r.side === 'short' ? 'Short' : '—';
  const pnlNote =
    r.pnlPct !== null || r.open ? (
      <div className="text-[11.5px] text-faint">
        {r.pnlPct !== null && <span className="num">{signedPct(r.pnlPct)}</span>}
        {r.pnlPct !== null && r.open && ' · '}
        {r.open && 'nerealizat'}
      </div>
    ) : null;
  const exit = (
    <>
      {r.open ? <span className="text-muted">deschisă</span> : <span className="num">{fmtPrice(r.exit, d)}</span>}
      {!r.open && r.reason && <div className="text-[11.5px] text-faint">{r.reason}</div>}
    </>
  );
  const journal = (k: 'leverage' | 'sl' | 'tp') => (r.fromJournal?.includes(k) ? FROM_JOURNAL : undefined);
  return { d, symbol, unknown, source, sourceTitle, sideTone, sideText, pnlNote, exit, journal };
}

/**
 * FIX-HISTAMOUNT: a crypto account's trades show what they took from the account, without leverage („Sumă”, as the
 * open futures positions do); a broker's keep the number of shares („Mărime”).
 */
const AMOUNT_TITLE = 'Banii luați din disponibil de tranzacție: marja, fără levier.';
function SizeOrAmount({ r, stocks }: { r: TradeHistoryRow; stocks: boolean }) {
  return stocks ? (
    <span className="num">{fmtNum(r.qty, 6)}</span>
  ) : (
    <span className="num" title={AMOUNT_TITLE}>
      {amountIn(r.margin, r.currency)}
    </span>
  );
}

/** FD-TRADESALL: „Toate”'s rows each have their account (its kind decides the row's amount, its name shows). */
export type AccountOf = (r: TradeHistoryRow) => AccountView | undefined;

/** FD-TRADESALL: a row's account: its platform's small logo and its name. */
function RowAccount({ account }: { account: AccountView | undefined }) {
  if (!account) return <span className="text-muted">—</span>;
  return (
    <span className="inline-flex max-w-[20ch] items-center gap-1.5 text-muted" title={account.label}>
      <ProviderLogo id={account.exchange} size={14} />
      <span className="truncate">{account.label}</span>
    </span>
  );
}

/** The amount column's name: a share's „Mărime”, a coin's „Sumă”; both when „Toate” lists both. */
function amountHead(rows: TradeHistoryRow[], isStock: (r: TradeHistoryRow) => boolean, single: boolean | null): string {
  if (single !== null) return single ? 'Mărime' : 'Sumă';
  const shares = rows.filter(isStock).length;
  return shares === 0 ? 'Sumă' : shares === rows.length ? 'Mărime' : 'Sumă / mărime';
}

/** FD-TRADEDETAIL: a row that opens its trade on a click, Enter or Space (the symbol's link still opens the chart). */
const opener = (r: TradeHistoryRow, onOpen?: (r: TradeHistoryRow) => void) =>
  onOpen
    ? {
        onClick: () => onOpen(r),
        onKeyDown: (e: KeyboardEvent) => {
          if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
          e.preventDefault();
          onOpen(r);
        },
        tabIndex: 0,
        // A table row keeps its cells for a screen reader (no button role); it says what it opens.
        'aria-haspopup': 'dialog' as const,
        title: 'Detaliile tranzacției',
        className: 'cursor-pointer hover:bg-white/[0.03] focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent',
      }
    : {};

/**
 * FD-TRADEDAYS: the history's sums by group (the server's days, and the open trades') and their currency; absent from a
 * server from before (the rows then stay in one list).
 */
export interface HistoryDays {
  sums: (group: string) => DaySums | undefined;
  currency: string;
}

/** The groups' sums of a history (null: a server from before, without days). */
export function historyDays(h: Pick<TradeHistory, 'days' | 'open' | 'sumsCurrency'>): HistoryDays | null {
  if (!Array.isArray(h.days)) return null;
  const byDay = new Map(h.days.map((d) => [d.day, d]));
  return { sums: (g) => (g === 'open' ? (h.open ?? undefined) : byDay.get(g)), currency: h.sumsCurrency };
}

/** The rows by group (FD-TRADEDAYS §2), or one group of them all without the days. */
const groupsOf = (rows: TradeHistoryRow[], days: HistoryDays | null | undefined, tz: string): RowGroup<TradeHistoryRow>[] => (days ? dayGroups(rows, tz) : [{ key: '', rows }]);

export function HistoryTable({
  rows,
  account,
  tz,
  accountOf,
  onOpen,
  days,
}: {
  rows: TradeHistoryRow[];
  account?: Pick<AccountView, 'kind'>;
  tz: string;
  accountOf?: AccountOf;
  onOpen?: (r: TradeHistoryRow) => void;
  days?: HistoryDays | null;
}) {
  const isStock = (r: TradeHistoryRow) => (accountOf ? accountOf(r)?.kind : account?.kind) === 'stocks';
  const cols = accountOf ? 12 : 11;
  return (
    <table className="table">
      <thead>
        <tr>
          <th>Simbol</th>
          {accountOf && <th>Cont</th>}
          <th>Piață</th>
          <th>Direcție</th>
          <th className="text-right">{amountHead(rows, isStock, accountOf ? null : account?.kind === 'stocks')}</th>
          <th className="text-right">Intrare</th>
          <th className="text-right">SL</th>
          <th className="text-right">TP</th>
          <th className="text-right">Ieșire</th>
          <th className="text-right">PnL</th>
          <th>Intrat</th>
          <th>Ieșit</th>
        </tr>
      </thead>
      {groupsOf(rows, days, tz).map((g) => (
        // FD-TRADEDAYS: a body per day (its stripes start again), its heading first.
        <tbody key={g.key || 'all'}>
          {days && (
            <tr className="table-detail">
              <th colSpan={cols} scope="rowgroup" className="border-t border-line-strong bg-panel-2 py-3 font-normal whitespace-normal">
                {/* A table wider than the panel scrolls sideways: the heading stays in view, as wide as the panel
                    (its wrapper is the width container), its sums wrapping under the day when they must. */}
                <div className="sticky left-5 max-w-[calc(100cqw-2.5rem)]">
                  <DayHead group={g.key} sums={days.sums(g.key)} currency={days.currency} tz={tz} />
                </div>
              </th>
            </tr>
          )}
          {g.rows.map((r) => {
            const stocks = isStock(r);
            const v = rowView(r, stocks);
            return (
              <tr key={r.key} {...opener(r, onOpen)}>
                <td>
                  {v.symbol}
                  <div className="mt-0.5 max-w-[24ch] truncate text-[11.5px] text-faint" title={v.sourceTitle}>
                    {v.source}
                  </div>
                </td>
                {accountOf && (
                  <td className="text-[12.5px] whitespace-nowrap">
                    <RowAccount account={accountOf(r)} />
                  </td>
                )}
                <td className="whitespace-nowrap text-muted" title={v.journal('leverage')}>
                  {marketText(r)}
                </td>
                <td className={v.sideTone}>{v.sideText}</td>
                <td className="text-right">
                  <SizeOrAmount r={r} stocks={stocks} />
                </td>
                <td className="num text-right">{fmtPrice(r.entry, v.d)}</td>
                <td className="num text-right">
                  <Level value={r.sl} digits={v.d} tone="text-bear" missing={v.unknown} title={v.journal('sl')} />
                </td>
                <td className="num text-right">
                  <Level value={r.tp} digits={v.d} tone="text-bull" missing={v.unknown} title={v.journal('tp')} />
                </td>
                <td className="text-right whitespace-nowrap">{v.exit}</td>
                <td className="text-right whitespace-nowrap">
                  <Pnl value={r.pnl} currency={r.currency} />
                  {v.pnlNote}
                </td>
                <td className="num text-[12px] whitespace-nowrap text-muted">{r.openedAt ? fmtDateTime(r.openedAt, tz) : '—'}</td>
                <td className="num text-[12px] whitespace-nowrap text-muted">{r.closedAt ? fmtDateTime(r.closedAt, tz) : '—'}</td>
              </tr>
            );
          })}
        </tbody>
      ))}
    </table>
  );
}

/** One value of a phone's card: its name above it; `end`: the right column, aligned to the right (FD-TRADESMOBILE). */
function Cell({ label, children, end }: { label: string; children: React.ReactNode; end?: boolean }) {
  return (
    <div className={clsx('min-w-0', end && 'text-right')}>
      <dt className="text-[11.5px] text-faint">{label}</dt>
      <dd className="text-[13px]">{children}</dd>
    </div>
  );
}

/**
 * On a phone (under 640 px), a card per trade instead of the table's eleven columns: the same values, none of them off
 * to the side.
 */
export function HistoryCards({
  rows,
  account,
  tz,
  accountOf,
  onOpen,
  days,
}: {
  rows: TradeHistoryRow[];
  account?: Pick<AccountView, 'kind'>;
  tz: string;
  accountOf?: AccountOf;
  onOpen?: (r: TradeHistoryRow) => void;
  days?: HistoryDays | null;
}) {
  return (
    // With the days, each heading draws its own lines.
    <div className={clsx(!days && 'border-t border-line')}>
      {groupsOf(rows, days, tz).map((g) => (
        <section key={g.key || 'all'} aria-label={g.key === 'open' ? 'Deschise' : undefined}>
          {/* FD-TRADEDAYS: the day's heading over its cards (outside the list: its stripes count only the trades). */}
          {days && <DayHead group={g.key} sums={days.sums(g.key)} currency={days.currency} tz={tz} compact />}
          <ul className="rows">
            {g.rows.map((r) => {
              const stocks = (accountOf ? accountOf(r)?.kind : account?.kind) === 'stocks';
              const v = rowView(r, stocks);
              return (
                <li key={r.key} {...opener(r, onOpen)} className={clsx('px-5 py-3', opener(r, onOpen).className)}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      {v.symbol}
                      <div className="mt-0.5 text-[12px]">
                        <span className={v.sideTone}>{v.sideText}</span>
                        <span className="text-muted" title={v.journal('leverage')}>
                          {' '}
                          · {marketText(r)}
                        </span>
                      </div>
                      {/* FD-TRADESALL: the row's account under its line. */}
                      {accountOf && (
                        <div className="mt-1 text-[12px]">
                          <RowAccount account={accountOf(r)} />
                        </div>
                      )}
                    </div>
                    <div className="shrink-0 text-right">
                      <Pnl value={r.pnl} currency={r.currency} />
                      {v.pnlNote}
                    </div>
                  </div>
                  <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2">
                    <Cell label="Intrare">
                      <span className="num">{fmtPrice(r.entry, v.d)}</span>
                    </Cell>
                    <Cell label="Ieșire" end>
                      {v.exit}
                    </Cell>
                    <Cell label="SL">
                      <Level value={r.sl} digits={v.d} tone="num text-bear" missing={v.unknown} title={v.journal('sl')} />
                    </Cell>
                    <Cell label="TP" end>
                      <Level value={r.tp} digits={v.d} tone="num text-bull" missing={v.unknown} title={v.journal('tp')} />
                    </Cell>
                    <Cell label="Intrat">
                      <span className="num text-[12px] text-muted">{r.openedAt ? fmtDateTime(r.openedAt, tz) : '—'}</span>
                    </Cell>
                    <Cell label="Ieșit" end>
                      <span className="num text-[12px] text-muted">{r.closedAt ? fmtDateTime(r.closedAt, tz) : '—'}</span>
                    </Cell>
                    <Cell label={stocks ? 'Mărime' : 'Sumă'}>
                      <SizeOrAmount r={r} stocks={stocks} />
                    </Cell>
                    <Cell label="Făcută de" end>
                      <span className="block truncate text-muted" title={v.sourceTitle}>
                        {v.source}
                      </span>
                    </Cell>
                  </dl>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** FD-TRADES: the panel, after „Ordine deschise”. */
export function TradeHistoryPanel({ account, period }: { account: AccountView; period: StatsPeriod }) {
  const tz = useTz();
  const q = useQuery({
    queryKey: historyKey(account.id, period),
    queryFn: () => api.get<TradeHistory>(historyUrl(account.id, period)),
    staleTime: 60_000,
    refetchInterval: 60_000,
    // A server from before FD-TRADES answers 404: asking again does not help.
    retry: (n, err) => !(err instanceof ApiError && err.status === 404) && n < 1,
  });
  const h = q.data;
  const count = h ? <span className="text-[12.5px] text-faint">{tradesRo(h.rows.length)}</span> : null;
  return (
    <>
      <DailyPnl h={h} loading={q.isPending} period={period} tz={tz} />
      <Panel title="Istoric tranzacții" icon={History} actions={count} flush>
        {!h ? (
          q.isError ? (
            q.error instanceof ApiError && q.error.status === 404 ? (
              <div className="py-4 text-[13.5px] text-muted">Serverul Sentiq nu are încă istoricul tranzacțiilor.</div>
            ) : (
              <div className="py-3">
                <ErrorNote error={q.error} onRetry={() => q.refetch()} />
              </div>
            )
          ) : (
            <div>
              <Loading label="Se citește istoricul tranzacțiilor…" />
            </div>
          )
        ) : (
          // A new period or account starts again from the first rows.
          <HistoryBody key={`${account.id}|${period}`} h={h} account={account} period={period} tz={tz} />
        )}
      </Panel>
    </>
  );
}

function HistoryBody({ h, account, period, tz }: { h: TradeHistory; account: AccountView; period: StatsPeriod; tz: string }) {
  const [shown, setShown] = useState(HISTORY_PAGE);
  const [open, setOpen] = useState<TradeHistoryRow | null>(null);
  const notes = historyNotes(h, account);
  const more = h.rows.length - shown;
  const days = historyDays(h);
  return (
    <>
      {notes.length > 0 && (
        <div className="flex flex-col gap-1 pb-2.5 text-[12.5px] text-muted">
          {notes.map((n) => (
            <p key={n}>{n}</p>
          ))}
        </div>
      )}
      {h.rows.length === 0 ? (
        <div className="py-4 text-[14px] text-muted">Nicio tranzacție închisă în {PERIOD_RO[period]}.</div>
      ) : (
        <>
          <div className="table-wrap @container hidden sm:block">
            <HistoryTable rows={h.rows.slice(0, shown)} account={account} tz={tz} onOpen={setOpen} days={days} />
          </div>
          <div className="table-wrap sm:hidden">
            <HistoryCards rows={h.rows.slice(0, shown)} account={account} tz={tz} onOpen={setOpen} days={days} />
          </div>
        </>
      )}
      {more > 0 && (
        <div className="pt-2.5">
          <button type="button" className="btn" onClick={() => setShown((n) => n + HISTORY_PAGE)}>
            Arată încă {Math.min(more, HISTORY_PAGE)}
          </button>
        </div>
      )}
      {/* FD-PAPER: a Paper Trading profile keeps its spot sales too. */}
      {account.kind !== 'stocks' && account.exchange !== 'paper' && <p className="pt-2.5 text-[12px] text-faint">Pe spot apar doar tranzacțiile boților: exchange-ul ține execuțiile, nu pozițiile.</p>}
      {open && <TradeDetail row={open} account={account} tz={tz} onClose={() => setOpen(null)} />}
    </>
  );
}

// ---------------- FD-TRADESALL: „Toate”'s history (every account counted, each row with its account) ----------------

export const allHistoryKey = (period: StatsPeriod) => ['portfolio-all-history', period] as const;
export const allHistoryUrl = (period: StatsPeriod, force = false) => `/api/portfolio/all/history${qs({ period, force: force ? '1' : undefined })}`;

/** The combined history of the period, the newest first; the accounts that could not be read said above it. */
export function AllTradeHistoryPanel({ accounts, period }: { accounts: AccountView[]; period: StatsPeriod }) {
  const tz = useTz();
  const q = useQuery({
    queryKey: allHistoryKey(period),
    queryFn: () => api.get<Omit<TradeHistory, 'rows'> & { rows: AllHistoryRow[] }>(allHistoryUrl(period)),
    staleTime: 60_000,
    refetchInterval: 60_000,
    retry: 1,
  });
  const h = q.data;
  const count = h ? <span className="text-[12.5px] text-faint">{tradesRo(h.rows.length)}</span> : null;
  return (
    <>
      <DailyPnl h={h} loading={q.isPending} period={period} tz={tz} />
      <Panel title="Istoric tranzacții" icon={History} actions={count} flush>
        {!h ? (
          q.isError ? (
            <div className="py-3">
              <ErrorNote error={q.error} onRetry={() => q.refetch()} />
            </div>
          ) : (
            <div>
              <Loading label="Se citește istoricul tranzacțiilor…" />
            </div>
          )
        ) : (
          <AllHistoryBody key={period} h={h} accounts={accounts} period={period} tz={tz} />
        )}
      </Panel>
    </>
  );
}

function AllHistoryBody({ h, accounts, period, tz }: { h: Omit<TradeHistory, 'rows'> & { rows: AllHistoryRow[] }; accounts: AccountView[]; period: StatsPeriod; tz: string }) {
  const [shown, setShown] = useState(HISTORY_PAGE);
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const accountOf: AccountOf = (r) => byId.get((r as AllHistoryRow).accountId);
  const more = h.rows.length - shown;
  const [open, setOpen] = useState<TradeHistoryRow | null>(null);
  const days = historyDays(h);
  return (
    <>
      {h.error && (
        <div className="pb-2.5">
          <Warning>
            {h.error.message.split('\n').map((line) => (
              <div key={line}>{line}</div>
            ))}
          </Warning>
        </div>
      )}
      {h.truncated && <p className="pb-2.5 text-[12.5px] text-muted">Sunt mai multe tranzacții decât se pot afișa: se văd cele mai recente.</p>}
      {h.rows.length === 0 ? (
        <div className="py-4 text-[14px] text-muted">Nicio tranzacție închisă în {PERIOD_RO[period]}.</div>
      ) : (
        <>
          <div className="table-wrap @container hidden sm:block">
            <HistoryTable rows={h.rows.slice(0, shown)} tz={tz} accountOf={accountOf} onOpen={setOpen} days={days} />
          </div>
          <div className="table-wrap sm:hidden">
            <HistoryCards rows={h.rows.slice(0, shown)} tz={tz} accountOf={accountOf} onOpen={setOpen} days={days} />
          </div>
        </>
      )}
      {more > 0 && (
        <div className="pt-2.5">
          <button type="button" className="btn" onClick={() => setShown((n) => n + HISTORY_PAGE)}>
            Arată încă {Math.min(more, HISTORY_PAGE)}
          </button>
        </div>
      )}
      {open && <TradeDetail row={open} account={accountOf(open)} tz={tz} onClose={() => setOpen(null)} />}
    </>
  );
}

// ---------------- FD-TRADEDETAIL: one trade, its result taken apart ----------------

/** One line of the detail: its name (with a note under it) and its value (with a second one under it), right-aligned. */
function DetailLine({ label, note, children, sub, strong }: { label: string; note?: string | null; children: React.ReactNode; sub?: React.ReactNode; strong?: boolean }) {
  return (
    <div className={clsx('flex items-center justify-between gap-4 border-b border-line py-2.5 last:border-b-0', strong && 'font-semibold')}>
      <dt className="min-w-0">
        <div>{label}</div>
        {note && <div className="text-[12px] font-normal text-faint">{note}</div>}
      </dt>
      <dd className="shrink-0 text-right">
        <div className="whitespace-nowrap">{children}</div>
        {sub !== undefined && sub !== null && <div className="num text-[12px] font-normal">{sub}</div>}
      </dd>
    </div>
  );
}

/** A percent of the sum from the budget, toned as its amount. */
function PctOf({ v }: { v: number | null }) {
  if (v === null) return null;
  return <span className={v > 0 ? 'text-bull' : v < 0 ? 'text-bear' : 'text-muted'}>{signedPct(v)}</span>;
}

/** The fee's rate of the value traded („0,06% din valoarea tranzacționată”): more decimals under 1 %. */
export const feeRateText = (rate: number): string => `${fmtNum(rate, Math.abs(rate) < 1 ? 3 : 2, 2)}% din valoarea tranzacționată`;

/**
 * FD-TRADEDETAIL: the trade (the iOS design „Istoric — tranzacția”): the net on top; the result from the gross to the net
 * (the fee, the funding where the platform gives it), with the percents of the sum from the budget; then the trade.
 */
export function TradeDetail({ row, account, tz, onClose }: { row: TradeHistoryRow; account: AccountView | undefined; tz: string; onClose: () => void }) {
  const stocks = account?.kind === 'stocks';
  const base = row.symbol.split('/')[0] ?? row.symbol;
  const share = stocks && row.market !== 'crypto';
  const title = (
    <span className="inline-flex items-center gap-2">
      <CoinLogo coin={base} size={20} badge={share} square={share} />
      {row.symbol}
    </span>
  );
  return (
    <Modal title={title} onClose={onClose} width={460}>
      <TradeDetailBody row={row} account={account} tz={tz} />
    </Modal>
  );
}

/** The detail's content (the modal's body). */
export function TradeDetailBody({ row: r, account, tz }: { row: TradeHistoryRow; account: Pick<AccountView, 'kind' | 'exchange' | 'label'> | undefined; tz: string }) {
  const stocks = account?.kind === 'stocks';
  const v = rowView(r, stocks);
  const b = tradeBreakdown(r);
  const base = r.symbol.split('/')[0] ?? r.symbol;
  const share = stocks && r.market !== 'crypto';
  // The account's name (as the app writes it): an eToro account's real and demo are told apart.
  const platform = account ? account.label || (providerById(account.exchange)?.name ?? account.exchange) : null;
  const known = b.fee !== null;
  return (
    <>
      <div className="text-center">
        <div className="text-[12.5px] text-muted">{[platform, marketText(r), r.open ? 'deschisă' : 'închisă'].filter(Boolean).join(' · ')}</div>
        <div className={clsx('mt-2 text-[14px] font-semibold', v.sideTone)}>
          {v.sideText}
          {r.leverage !== null && r.leverage > 1 ? ` ${fmtNum(r.leverage, 1)}×` : ''}
        </div>
        <div className="mt-0.5 text-[30px] leading-9 font-bold">
          <Pnl value={b.net} currency={r.currency} />
        </div>
        <div className="text-[13px]">
          <PctOf v={b.pct.net} />
          <span className="text-muted">
            {b.pct.net !== null ? ' · ' : ''}
            {r.open ? 'nerealizat' : known ? 'net, după comision' : 'rezultatul platformei'}
          </span>
        </div>
      </div>
      <h3 className="mt-5 text-[11.5px] font-semibold tracking-wide text-faint uppercase">Rezultatul</h3>
      <dl className="mt-1 text-[13.5px]">
        {b.gross !== null && (
          <DetailLine label={b.gross < 0 ? 'Pierdere brută' : 'Profit brut'} note="din mișcarea prețului" sub={<PctOf v={b.pct.gross} />}>
            <Pnl value={b.gross} currency={r.currency} />
          </DetailLine>
        )}
        {known ? (
          <DetailLine label="Comision" note={b.feeRate !== null ? feeRateText(b.feeRate) : null} sub={<PctOf v={b.pct.fee === null ? null : -b.pct.fee} />}>
            <Pnl value={-(b.fee as number)} currency={r.currency} />
          </DetailLine>
        ) : (
          <DetailLine label="Comision" note={r.open ? 'se știe la închidere' : 'platforma nu îl dă'}>
            <span className="text-faint">necunoscut</span>
          </DetailLine>
        )}
        {b.funding !== null && (
          <DetailLine label="Finanțare (funding)" note={b.funding < 0 ? 'plătită cât a stat deschisă' : 'primită cât a stat deschisă'} sub={<PctOf v={b.pct.funding} />}>
            <Pnl value={b.funding} currency={r.currency} />
          </DetailLine>
        )}
        <DetailLine label={r.open ? 'Nerealizat' : b.net !== null && b.net < 0 ? 'Pierdere netă' : 'Câștig net'} sub={<PctOf v={b.pct.net} />} strong>
          <Pnl value={b.net} currency={r.currency} />
        </DetailLine>
      </dl>
      {known && b.base !== null && (
        <p className="mt-1.5 text-[12px] text-faint">
          Procentele din dreapta sunt din suma luată din buget ({amountIn(b.base, r.currency)}), ca la PnL: brut − comision{b.funding !== null ? ' ± finanțare' : ''} = net.
        </p>
      )}
      <h3 className="mt-5 text-[11.5px] font-semibold tracking-wide text-faint uppercase">Tranzacția</h3>
      <dl className="mt-1 text-[13.5px]">
        {!stocks && (
          <DetailLine label="Suma (din buget)">
            <span className="num">{amountIn(r.margin, r.currency)}</span>
          </DetailLine>
        )}
        <DetailLine label="Cantitate">
          <span className="num">{r.qty === null ? '—' : `${fmtNum(r.qty, 8)}${share ? '' : ` ${base}`}`}</span>
        </DetailLine>
        <DetailLine label="Intrare → Ieșire">
          <span className="num">
            {fmtPrice(r.entry, v.d)} → {r.open ? 'deschisă' : fmtPrice(r.exit, v.d)}
          </span>
        </DetailLine>
        <DetailLine label="Stop loss / Take profit">
          <Level value={r.sl} digits={v.d} tone="num text-bear" missing={v.unknown} title={v.journal('sl')} />
          <span className="text-faint"> / </span>
          <Level value={r.tp} digits={v.d} tone="num text-bull" missing={v.unknown} title={v.journal('tp')} />
        </DetailLine>
        {!r.open && r.reason && <DetailLine label="Închisă prin">{r.reason}</DetailLine>}
        <DetailLine label="Făcută de">
          <span className="text-muted" title={v.sourceTitle}>
            {r.bot ? `botul „${r.bot.name}”` : 'din cont'}
          </span>
        </DetailLine>
        <DetailLine label="Deschisă">
          <span className="num text-muted">{r.openedAt ? fmtDateTime(r.openedAt, tz) : '—'}</span>
        </DetailLine>
        {!r.open && (
          <DetailLine label="Închisă">
            <span className="num text-muted">{r.closedAt ? fmtDateTime(r.closedAt, tz) : '—'}</span>
          </DetailLine>
        )}
      </dl>
    </>
  );
}
