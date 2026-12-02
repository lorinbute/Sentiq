// FD-BOTSPAGE: Boți as a page of its own, as the iOS app's: the bots as cards (the running, then the ended), their
// order, a new bot; a bot's page (its result, its chart, its bell, its symbols, then its numbers, actions, positions,
// trades and journal). The forms stay the bots' window (`BotsDialog`): a new bot, a copy, an edit.
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { clsx } from 'clsx';
import { Activity, ArrowLeft, ArrowUpDown, Bell, BellOff, Bot, ChartCandlestick, Check, GripVertical, Layers, Loader2, Plus, Sparkles, Grid3x3 } from 'lucide-react';
import { MAX_ACTIVE_BOTS, STATUS_RO, type BotDetail, type BotPositionView, type BotStatus, type BotStrategy, type BotView } from '../../shared/bot.ts';
import type { AccountView, CandlesResult, Portfolio, PositionRow } from '../../shared/api-types.ts';
import { api, errorMessage, qs } from '../api.ts';
import { saveSettingsPatch } from '../chart/prefs.ts';
import { fmtDate, fmtDateTime, fmtNum, fmtPct } from '../format.ts';
import { useTz, useWatchlist, type ListReorder } from '../hooks.ts';
import { CoinLogo } from '../components/icons.tsx';
import { ErrorNote, Loading, Panel, Warning } from '../components/ui.tsx';
import { BotDetailView, type PositionExtras } from '../components/bots/BotDetailView.tsx';
import { OrderTicket, type TicketSeed } from '../components/OrderTicket.tsx';
import { ModifyTicket } from '../components/ModifyTicket.tsx';
import { canReverse, ReverseDialog } from '../components/ReverseDialog.tsx';
import { CancelOrderButton, CloseAllButton } from '../components/TradingControls.tsx';
import { closeSeed } from '../components/trade-seeds.ts';
import { positionSeed, type ModifySeed } from '../components/modify-seeds.ts';
import { portfolioInterval } from '../portfolio-settle.ts';
import { BOTS_KEY } from '../components/bots/BotFormView.tsx';
import { BotsDialog, type BotsDialogView } from '../components/bots/BotsDialog.tsx';
import { Pnl } from '../components/bots/bot-ui.tsx';
import { editForm, formOf, type BotSeed } from '../components/bots/bot-form.ts';
import { accountRowOf, applyBotOrder, botChartPath, botFoot, botLine, botPnl, botRate, botsSubtitle, botTrades, budgetShare, budgetUsed, firstCryptoPair, isLive, sectionOrder, waitingOrderOf } from '../components/bots/bots-page.ts';
import { FavoritesDnd, SortableFavorite } from '../components/SortableFavorites.tsx';

export default function BotsPage() {
  const { id } = useParams();
  const n = Number(id);
  return id !== undefined && Number.isInteger(n) && n > 0 ? <BotPage key={n} id={n} /> : <BotsList />;
}

const STRATEGY_ICON: Record<BotStrategy, typeof Bot> = { grid: Grid3x3, dca: Layers, premium: Sparkles, vwap: Activity };
const STRATEGY_TONE: Record<BotStrategy, string> = { grid: 'bg-link/15 text-link', dca: 'bg-bull/15 text-bull', premium: 'bg-accent/15 text-accent', vwap: 'bg-warn/15 text-warn' };
const STATUS_CHIP: Record<BotStatus, string> = {
  scheduled: 'border-line-strong text-muted',
  running: 'border-bull/40 text-bull',
  paused: 'border-warn/40 text-warn',
  problem: 'border-bear/45 text-bear',
  ending: 'border-warn/40 text-warn',
  ended: 'border-line-strong text-faint',
};

const STATUS_TEXT: Record<BotStatus, string> = { scheduled: 'text-muted', running: 'text-bull', paused: 'text-warn', problem: 'text-bear', ending: 'text-warn', ended: 'text-faint' };

function StrategyIcon({ strategy, size = 40 }: { strategy: BotStrategy; size?: number }) {
  const Icon = STRATEGY_ICON[strategy];
  return (
    <span className={clsx('flex shrink-0 items-center justify-center rounded-xl', STRATEGY_TONE[strategy])} style={{ width: size, height: size }} aria-hidden>
      <Icon size={Math.round(size * 0.45)} />
    </span>
  );
}

function StatusChip({ status }: { status: BotStatus }) {
  return <span className={clsx('inline-flex shrink-0 items-center gap-1 rounded-full border px-2 text-[11.5px] leading-[20px] font-semibold whitespace-nowrap', STATUS_CHIP[status])}>● {STATUS_RO[status]}</span>;
}

/** One of the card's four numbers. */
function MiniStat({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0 rounded-lg bg-panel-2 px-2.5 py-2">
      <dt className="truncate text-[11.5px] text-faint">{label}</dt>
      <dd className="num truncate text-[13.5px]">{children}</dd>
    </div>
  );
}

/** A bot at a glance (the app's card; a link without the links' underline on hover, FIX-BOTCARDLINE): its strategy, name, state; its result and its share of the budget; the budget in play; four numbers; its timeline. */
function BotCard({ b, tz }: { b: BotView; tz: string }) {
  const pnl = botPnl(b);
  const share = budgetShare(b);
  return (
    <Link to={`/bots/${b.id}`} className="panel flex min-w-0 flex-col gap-3 p-4 text-text no-underline transition-colors hover:border-line-strong hover:bg-hover hover:no-underline">
      <div className="flex min-w-0 items-center gap-3">
        <StrategyIcon strategy={b.strategy} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 truncate text-[15.5px] font-bold">{b.name}</span>
            {b.notify && <Bell size={13} className="shrink-0 text-faint" aria-label="Notificări pornite" />}
            <span className="ml-auto">
              <StatusChip status={b.status} />
            </span>
          </div>
          <span className="truncate text-[12.5px] text-muted">{botLine(b)}</span>
        </div>
      </div>
      <div className="flex min-w-0 items-baseline gap-2">
        <Pnl value={pnl} currency={b.currency} className="truncate text-[24px] font-extrabold tracking-[-0.02em]" />
        {share !== null && <span className={clsx('num shrink-0 text-[13.5px] font-semibold', pnl > 0 ? 'text-bull' : pnl < 0 ? 'text-bear' : 'text-muted')}>{fmtPct(share)}</span>}
      </div>
      <div className="flex flex-col gap-1">
        <div className="h-1.5 overflow-hidden rounded-full bg-panel-2" aria-hidden>
          <div className="h-full rounded-full bg-accent" style={{ width: `${budgetUsed(b) * 100}%` }} />
        </div>
        <span className="num text-[11.5px] text-faint">
          {fmtNum(b.committed, 0)} / {fmtNum(b.maxAmount, 0)} {b.currency} în joc
        </span>
      </div>
      <dl className="grid grid-cols-2 gap-2">
        <MiniStat label="Tranzacții">{botTrades(b)}</MiniStat>
        <MiniStat label="Rata de succes">{botRate(b)}</MiniStat>
        <MiniStat label="Realizat">
          <Pnl value={b.realized} currency={b.currency} />
        </MiniStat>
        <MiniStat label="Poziții">{b.openPositions}</MiniStat>
      </dl>
      <span className="mt-auto truncate text-[12px] text-faint">{botFoot(b, tz)}</span>
    </Link>
  );
}

/** A new bot without a chart (as the app): the first coin of the user's lists (else BTC/USDT), 1h, its last 100 candles. */
function useNewBotSeed() {
  const watch = useWatchlist();
  return async (): Promise<BotSeed> => {
    const symbol = firstCryptoPair(watch.data);
    const r = await api.get<CandlesResult>(`/api/market/candles${qs({ symbol, tf: '1h', limit: 100 })}`).catch(() => null);
    const c = r?.candles ?? [];
    return { kind: 'crypto', symbol, tf: '1h', price: c.at(-1)?.c ?? null, low: c.length ? Math.min(...c.map((x) => x.l)) : null, high: c.length ? Math.max(...c.map((x) => x.h)) : null };
  };
}

function BotsList() {
  const qc = useQueryClient();
  const tz = useTz();
  const navigate = useNavigate();
  const list = useQuery({ queryKey: BOTS_KEY, queryFn: () => api.get<BotView[]>('/api/bots'), refetchInterval: 20_000 });
  const newSeed = useNewBotSeed();
  const [creating, setCreating] = useState<BotSeed | null>(null);
  const [preparing, setPreparing] = useState(false);
  // FIX-BOTORDER: the bots moved, shown over the server's order until it has it; a failed save puts it back.
  const [reordering, setReordering] = useState(false);
  const [local, setLocal] = useState<number[] | null>(null);
  const [orderError, setOrderError] = useState<unknown>(null);

  const startNew = async () => {
    setPreparing(true);
    try {
      setCreating(await newSeed());
    } finally {
      setPreparing(false);
    }
  };

  if (!list.data) return list.isError ? <ErrorNote error={list.error} onRetry={() => list.refetch()} /> : <Loading label="Se citesc boții…" />;
  const bots = local ? applyBotOrder(list.data, local) : list.data;
  const live = bots.filter(isLive);
  const ended = bots.filter((b) => !isLive(b));
  const full = live.length >= MAX_ACTIVE_BOTS;

  const saveOrder = (ids: number[]) => {
    const before = local;
    setLocal(ids);
    setOrderError(null);
    saveSettingsPatch(qc, { bots: { order: ids } })
      .then(() => qc.invalidateQueries({ queryKey: BOTS_KEY }))
      .catch((err: unknown) => {
        setLocal(before);
        setOrderError(err);
      });
  };
  const toggleReorder = () => {
    if (!reordering) return setReordering(true);
    setReordering(false);
    void list.refetch();
  };
  const reorderOf = (isLiveSection: boolean): ListReorder => ({
    save: (ids) => saveOrder(sectionOrder(bots, ids.map(Number), isLiveSection)),
    isError: false,
    error: null,
  });

  return (
    <div className="flex w-full flex-col gap-3.5">
      {/* FD-TRADESMOBILE's shape: on a phone the buttons under the title, full width. */}
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
        <div className="flex min-w-0 items-baseline gap-3">
          <h1 className="page-title">Boți</h1>
          {bots.length > 0 && <span className="num text-[13px] text-muted">{botsSubtitle(bots)}</span>}
        </div>
        <div className="grid grid-cols-2 gap-2 sm:ml-auto sm:flex sm:items-center max-sm:[&>:last-child:nth-child(odd)]:col-span-2">
          {bots.length > 1 && (
            <button type="button" className="btn" aria-pressed={reordering} onClick={toggleReorder}>
              {reordering ? <Check size={14} aria-hidden /> : <ArrowUpDown size={14} aria-hidden />}
              {reordering ? 'Gata' : 'Ordonează'}
            </button>
          )}
          <button type="button" className="btn btn-primary" disabled={full || preparing} title={full ? `Cel mult ${MAX_ACTIVE_BOTS} boți activi` : undefined} onClick={() => void startNew()}>
            {preparing ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <Plus size={15} aria-hidden />} Bot nou
          </button>
        </div>
      </div>
      {orderError !== null && (
        <p role="alert" className="text-[13px] text-bear">
          Ordinea nu s-a salvat: {errorMessage(orderError)}
        </p>
      )}

      {bots.length === 0 ? (
        <Panel title="Niciun bot încă" icon={Bot}>
          <div className="flex max-w-[70ch] flex-col items-start gap-3 text-[14px]">
            <p className="text-muted">Un bot Grid, DCA sau Slingshot tranzacționează singur pe un cont, după regulile alese de tine.</p>
            <button type="button" className="btn btn-primary max-sm:w-full" disabled={preparing} onClick={() => void startNew()}>
              <Plus size={15} aria-hidden /> Bot nou
            </button>
          </div>
        </Panel>
      ) : reordering ? (
        <>
          {[
            { title: 'Active', items: live, isLive: true },
            { title: 'Oprite', items: ended, isLive: false },
          ]
            .filter((s) => s.items.length > 0)
            .map((s) => (
              <section key={s.title} className="flex flex-col gap-2">
                <h2 className="text-[12px] font-semibold tracking-wide text-faint uppercase">
                  {s.title} · {s.items.length}
                </h2>
                <FavoritesDnd ids={s.items.map((b) => String(b.id))} layout="rows" reorder={reorderOf(s.isLive)} label={(id) => bots.find((b) => String(b.id) === id)?.name ?? id}>
                  {(o) => (
                    <ul className="flex flex-col gap-1.5">
                      {s.items.map((b) => (
                        <SortableFavorite key={b.id} id={String(b.id)}>
                          {(srt) => (
                            <li ref={srt.setNodeRef} style={srt.style} className={clsx('panel flex min-h-14 items-center gap-3 py-2 pr-4 pl-1.5', srt.isDragging && 'shadow-drag')}>
                              <button
                                ref={srt.setActivatorNodeRef}
                                {...srt.attributes}
                                {...srt.listeners}
                                type="button"
                                className="cursor-grab px-1 py-2 text-faint transition-colors hover:text-accent active:cursor-grabbing"
                                aria-label={`Trage ca să muți botul ${b.name}`}
                                aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                                title="Trage ca să muți"
                                onKeyDown={o.keyMove(String(b.id), 'y')}
                              >
                                <GripVertical size={15} aria-hidden />
                              </button>
                              <StrategyIcon strategy={b.strategy} size={34} />
                              <span className="flex min-w-0 flex-1 flex-col">
                                <span className="truncate text-[14px] font-semibold">{b.name}</span>
                                <span className="truncate text-[12px] text-muted">{botLine(b)}</span>
                              </span>
                              <Pnl value={botPnl(b)} currency={b.currency} className="shrink-0 text-[14px] font-bold" />
                            </li>
                          )}
                        </SortableFavorite>
                      ))}
                    </ul>
                  )}
                </FavoritesDnd>
              </section>
            ))}
          <p className="text-[12.5px] text-faint">Trage de mâner (sau Alt și săgețile) ca să muți un bot în secțiunea lui. Ordinea e aceeași în aplicație.</p>
        </>
      ) : (
        [
          { title: 'Active', items: live },
          { title: 'Oprite', items: ended },
        ]
          .filter((s) => s.items.length > 0)
          .map((s) => (
            <section key={s.title} className="flex flex-col gap-2">
              <h2 className="text-[12px] font-semibold tracking-wide text-faint uppercase">
                {s.title} · {s.items.length}
              </h2>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                {s.items.map((b) => (
                  <BotCard key={b.id} b={b} tz={tz} />
                ))}
              </div>
            </section>
          ))
      )}
      {creating && <BotsDialog seed={creating} start={{ kind: 'choose' }} onClose={() => setCreating(null)} onDone={(id) => (setCreating(null), navigate(`/bots/${id}`))} />}
    </div>
  );
}

/** The seed the forms need (a copy or an edit keeps its own symbols): the bot's first symbol and interval. */
const seedOf = (b: BotDetail): BotSeed => ({ kind: b.area === 'stocks' ? 'stocks' : 'crypto', symbol: b.symbols[0] ?? 'BTC/USDT', tf: b.tf, price: null, low: null, high: null });

function BotPage({ id }: { id: number }) {
  const qc = useQueryClient();
  const tz = useTz();
  const navigate = useNavigate();
  const detail = useQuery({ queryKey: ['bots', id], queryFn: () => api.get<BotDetail>(`/api/bots/${id}`), refetchInterval: 15_000 });
  const [dialog, setDialog] = useState<BotsDialogView | null>(null);
  // The bot's open positions as its account holds them (the app's `BotPositionScreen`): their actions as in Tranzacții.
  const accountId = detail.data?.account?.id ?? null;
  const hasOpen = (detail.data?.positions.length ?? 0) > 0;
  const accounts = useQuery({ queryKey: ['accounts'], queryFn: () => api.get<AccountView[]>('/api/accounts'), enabled: accountId !== null, staleTime: 30_000 });
  const portfolio = useQuery({
    queryKey: ['portfolio', accountId],
    queryFn: () => api.get<Portfolio>(`/api/portfolio/${accountId}`),
    enabled: accountId !== null && hasOpen,
    refetchInterval: () => (accountId !== null ? portfolioInterval(accountId, 30_000) : false),
  });
  const [ticket, setTicket] = useState<TicketSeed | null>(null);
  const [modify, setModify] = useState<ModifySeed | null>(null);
  const [reverse, setReverse] = useState<{ symbol: string; side: 'long' | 'short' } | null>(null);
  const [closedAll, setClosedAll] = useState<{ problems: string[] | null; error: string | null }>({ problems: null, error: null });
  // FD-PUSH: the bell: on, the bot's trades opened and closed come as notifications on the account's devices.
  const bell = useMutation({
    mutationFn: (on: boolean) => api.post<{ notify: boolean }>(`/api/bots/${id}/notify`, { on }),
    onSuccess: (r) => {
      qc.setQueryData<BotDetail>(['bots', id], (old) => (old ? { ...old, notify: r.notify } : old));
      void qc.invalidateQueries({ queryKey: BOTS_KEY });
    },
  });
  const back = (
    <Link to="/bots" className="btn self-start">
      <ArrowLeft size={15} aria-hidden /> Boți
    </Link>
  );
  if (!detail.data)
    return (
      <div className="flex w-full flex-col gap-3.5">
        {back}
        {detail.isError ? <ErrorNote error={detail.error} onRetry={() => detail.refetch()} /> : <Loading label="Se citește botul…" />}
      </div>
    );
  const b = detail.data;
  const account = accounts.data?.find((a) => a.id === accountId) ?? null;
  const pf = portfolio.data ?? null;
  const trades = account?.trading.enabled === true;
  /** The account's row of each open position (none while it waits at eToro, or once gone). */
  const rowOf = (bp: BotPositionView): PositionRow | null => (pf && !bp.pending ? accountRowOf(pf.positions, bp, b.area) : null);
  const rows = b.positions.map(rowOf).filter((r): r is PositionRow => r !== null);
  const positionExtras: PositionExtras = {
    chartOf: (bp) => botChartPath(bp.symbol, b.area),
    // FD-CLOSEALL: the bot's positions on its account, at market, after a confirmation.
    aside: account && trades && rows.length > 0 ? <CloseAllButton account={account} positions={rows} onDone={(problems, error) => setClosedAll({ problems, error })} /> : undefined,
    note:
      closedAll.error || (closedAll.problems?.length ?? 0) > 0 ? (
        <Warning>
          {closedAll.error ? (
            <div>Pozițiile nu s-au putut închide: {closedAll.error}</div>
          ) : (
            <>
              <div>Nu s-au închis toate:</div>
              {closedAll.problems?.map((line, i) => <div key={i}>{line}</div>)}
            </>
          )}
        </Warning>
      ) : account && !trades && hasOpen ? (
        <p className="text-[12.5px] text-faint">Tranzacționarea e oprită pe „{account.label}”: pornește-o din Tranzacții ca să închizi sau să schimbi pozițiile de aici.</p>
      ) : undefined,
    actions: (bp) => {
      if (bp.pending) {
        // FIX-ETOROOPENORDERS: the order it waits as, cancelled from here (the bot lets the position go).
        const order = account && pf && trades ? waitingOrderOf(pf.orders, bp, b.area) : null;
        return (
          <span className="inline-flex items-start justify-end gap-2">
            <span className="text-[12.5px] leading-8 whitespace-nowrap text-warn">În așteptare</span>
            {account && order && <CancelOrderButton account={account} order={order} />}
          </span>
        );
      }
      const pos = rowOf(bp);
      if (!account || !pf || !trades || !pos) return null;
      const seed = closeSeed(account, pos);
      const protect = positionSeed(account, pf, pos);
      return (
        <span className="inline-flex items-center justify-end gap-1.5">
          {protect && (
            <button className="btn h-8 px-2 text-[12px] whitespace-nowrap" onClick={() => setModify(protect)} aria-label={protect.title}>
              SL / TP
            </button>
          )}
          {(pos.side === 'long' || pos.side === 'short') && canReverse(account, pos.symbol) && (
            <button className="btn h-8 px-2 text-[12px]" onClick={() => setReverse({ symbol: pos.symbol, side: pos.side as 'long' | 'short' })} aria-label={`Întoarce poziția ${pos.side} ${pos.symbol}`}>
              Întoarce
            </button>
          )}
          {seed && (
            <button className="btn h-8 px-2 text-[12px]" onClick={() => setTicket(seed)}>
              Închide
            </button>
          )}
        </span>
      );
    },
  };
  const pnl = botPnl(b);
  const share = budgetShare(b);
  const stocks = b.area === 'stocks';
  const since = b.status === 'scheduled' ? `pornește ${fmtDateTime(b.startsAt, tz)}` : `din ${fmtDate(b.startsAt, tz)}`;
  return (
    <div className="flex w-full flex-col gap-3.5">
      {back}
      <div className="flex min-w-0 items-center gap-3">
        <StrategyIcon strategy={b.strategy} size={36} />
        <h1 className="page-title min-w-0 truncate">{b.name}</h1>
      </div>

      {/* The app's head: the state, the result big, its share of the budget; the chart and the bell beside it. */}
      <section className="panel flex flex-col gap-4 p-5 sm:flex-row sm:items-center">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className={clsx('text-[12.5px] font-bold tracking-wide uppercase', STATUS_TEXT[b.status])}>
            ● {STATUS_RO[b.status]} · {since}
          </span>
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-3">
            <Pnl value={pnl} currency={b.currency} className="text-[34px] font-extrabold tracking-[-0.02em]" />
            {share !== null && <span className={clsx('num text-[16px] font-semibold', pnl > 0 ? 'text-bull' : pnl < 0 ? 'text-bear' : 'text-muted')}>{fmtPct(share)}</span>}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:flex">
          <Link to={botChartPath(b.symbols[0] ?? 'BTC/USDT', b.area)} className="btn">
            <ChartCandlestick size={15} aria-hidden /> Grafic
          </Link>
          <button
            type="button"
            className="btn"
            aria-pressed={b.notify}
            disabled={bell.isPending}
            title="Notificări pe telefon (aplicația Sentiq) când botul deschide sau închide o tranzacție"
            onClick={() => bell.mutate(!b.notify)}
          >
            {b.notify ? <Bell size={15} className="text-accent" aria-hidden /> : <BellOff size={15} aria-hidden />}
            {b.notify ? 'Notificări pornite' : 'Notificări oprite'}
          </button>
        </div>
      </section>
      {bell.isError && (
        <p role="alert" className="text-[13px] text-bear">
          Notificările nu s-au schimbat: {errorMessage(bell.error)}
        </p>
      )}

      {/* Every symbol it trades, with its logo; a click opens its chart. */}
      <section className="flex flex-col gap-2">
        <h2 className="text-[12px] font-semibold tracking-wide text-faint uppercase">Simboluri · {b.symbols.length}</h2>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
          {b.symbols.map((s) => {
            const base = s.split('/')[0] ?? s;
            return (
              <Link key={s} to={botChartPath(s, b.area)} className="panel flex min-w-0 items-center gap-2 px-3 py-2.5 text-text no-underline transition-colors hover:border-line-strong hover:bg-hover hover:no-underline">
                <CoinLogo coin={base} size={22} badge={stocks} square={stocks} className="max-w-none" />
                <span className="num min-w-0 truncate text-[14px] font-semibold">{stocks ? base : s}</span>
              </Link>
            );
          })}
        </div>
      </section>

      <section className="panel p-5">
        <BotDetailView
          bot={b}
          onEdit={() => setDialog({ kind: 'edit', id: b.id, form: editForm(b) })}
          onCopy={() => {
            const form = formOf(b.input);
            setDialog({ kind: 'form', form: { ...form, name: `${form.name} (copie)`.slice(0, 60), endsAt: null } });
          }}
          onDeleted={() => navigate('/bots')}
          positionExtras={positionExtras}
        />
      </section>
      {ticket && <OrderTicket seed={ticket} onClose={() => setTicket(null)} />}
      {modify && <ModifyTicket seed={modify} onClose={() => setModify(null)} />}
      {reverse && account && <ReverseDialog account={account} symbol={reverse.symbol} side={reverse.side} onClose={() => setReverse(null)} />}
      {dialog && <BotsDialog seed={seedOf(b)} start={dialog} onClose={() => setDialog(null)} onDone={(nid) => (setDialog(null), void detail.refetch(), navigate(`/bots/${nid}`))} />}
    </div>
  );
}
