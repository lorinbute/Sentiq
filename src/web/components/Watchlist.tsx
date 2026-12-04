// The symbol list on the right of the chart (FD-CHARTTV §3), as TradingView's watchlist (FD-TVLAYOUT §4): one of the
// user's watch lists (its name on top opens the others), each symbol's current price (a share's outside the session
// too: pre-market, after-hours, the night), change and change %, the active chart's symbol framed, sections grouping the symbols (folded with a click, added /
// renamed / deleted from the right-click or long-press menu), reordered by dragging (or Alt + ↑ / ↓). On a phone it is
// a panel sliding in from the right (FD-WATCHDRAWER).
import { Fragment, useCallback, useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { clsx } from 'clsx';
import { Check, ChevronDown, Ellipsis, Plus, Search, SquarePen } from 'lucide-react';
import type { StockSearchHit, SymbolInfo, WatchItem, WatchView } from '../../shared/api-types.ts';
import { plainSymbol, searchIndices } from '../../shared/indices.ts';
import { api, errorMessage, qs } from '../api.ts';
import { useScrollLock } from '../scroll-lock.ts';
import { useVisibleArea } from '../visible-area.ts';
import { chartPathOf, indexChartPath, stockChartPath } from '../chart/paths.ts';
import { WATCHLIST_DEFAULT } from '../chart/watchlist-prefs.ts';
import { fmtPct, fmtPrice } from '../format.ts';
import { useApplyWatchView, useReorderList, useSaveSettings, useSettings, useStocksInfo, useWatchlists, WATCHLISTS_KEY } from '../hooks.ts';
import { sparkChange } from '../spark.ts';
import { guessAdd, type AddBody } from '../watch-guess.ts';
import { entriesOf, entryKey, expandOrder, isSectionKey, SECTION_PREFIX, useSectionActions, visibleEntries } from '../watch-sections.ts';
import { AddSymbol } from './AddSymbol.tsx';
import { ChartMenu } from './ChartMenu.tsx';
import { BAR_BTN, BAR_ICON, BAR_ON } from './chart-bar.ts';
import { CoinLogo } from './icons.tsx';
import { useSparks, useStockQuotes } from './MarketStrip.tsx';
import { enterIndex, stepActive } from './search-nav.ts';
import { FavoritesDnd, SortableFavorite } from './SortableFavorites.tsx';
import { Toast, type ToastMessage } from './ui.tsx';
import { anchorOf, SectionTitleField, sectionMenuItems, type SectionEditing } from './WatchSections.tsx';

/** Narrower than this, "Var" goes; narrower still, "Ultimul"; a coin's quote ("/USDT") only where there is room. */
const SHOW_CHANGE = 280;
const SHOW_LAST = 220;
const SHOW_QUOTE = 340;

export interface Row {
  /**
   * The current price: a share's outside the session too (pre-market, after-hours, the night), with its change from the
   * session's close (FIX-WATCHLAST, the user: „prețul din lista de urmărire să fie cel actual”).
   */
  last: number | null;
  change: number | null;
  pct: number | null;
  precision: number;
  /** Why the price could not be read. */
  error: string | null;
}

/** The chart a favourite opens, as the chart page names it (FD-CHARTUX: "BTC/USDT", "stock:AAPL", "index:SPX"). */
const chartKeyOf = (w: WatchItem) => (w.kind === 'crypto' ? `${w.coin}/${w.quote}` : `${w.kind}:${plainSymbol(w.coin)}`);

const signed = (v: number, precision: number) => `${v > 0 ? '+' : ''}${fmtPrice(v, precision)}`;
const tone = (v: number | null) => (v === null ? 'text-muted' : v >= 0 ? 'text-bull' : 'text-bear');

/**
 * The search for a pair, a share or an index. `autoFocus`: typed into at once (the symbol button's window); `inline`: its
 * results under it in the window, not floating over the page.
 */
export function SymbolSearch({ onPick, autoFocus = false, inline = false }: { onPick: (path: string) => void; autoFocus?: boolean; inline?: boolean }) {
  const [q, setQ] = useState('');
  const term = q.trim();
  /** The result chosen with ↓ / ↑ (FD-CHARTAUDIT §4); −1 = none (Enter opens the first). */
  const [active, setActive] = useState(-1);
  const listId = useId();
  const optionId = (i: number) => `${listId}-o${i}`;
  const results = useQuery({
    queryKey: ['symbols', term],
    queryFn: () => api.get<SymbolInfo[]>(`/api/market/symbols${qs({ q: term })}`),
    enabled: term.length >= 1,
    staleTime: 5 * 60_000,
  });
  // Stocks from two letters on (FD-SENTIQ §4.3): one Nasdaq / Twelve Data search per word typed.
  const stocks = useQuery({
    queryKey: ['stocks', 'search', term],
    queryFn: () => api.get<StockSearchHit[]>(`/api/stocks/search${qs({ q: term })}`),
    enabled: term.length >= 2,
    staleTime: 10 * 60_000,
    retry: false,
  });
  const pick = (path: string) => {
    onPick(path);
    setQ('');
    setActive(-1);
  };
  const pairs = results.data ?? [];
  const shares = stocks.data ?? [];
  // FD-INDICES: the seven indices are known here, no request needed.
  const indices = term.length >= 2 ? searchIndices(term) : [];
  // Group titles only when more than one kind was found.
  const titled = [pairs, shares, indices].filter((l) => l.length > 0).length > 1;
  const open = term !== '' && !!(results.data || stocks.data || indices.length > 0);
  // The results in the order shown, for the keyboard.
  const paths = [...pairs.map((r) => `/charts/${r.base}/${r.quote}`), ...shares.map((r) => stockChartPath(r.symbol)), ...indices.map((i) => indexChartPath(i.id))];
  const onKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!open) return;
      e.preventDefault();
      const next = stepActive(active, paths.length, e.key);
      setActive(next);
      if (next >= 0) document.getElementById(optionId(next))?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') {
      const i = open ? enterIndex(active, paths.length) : -1;
      if (i < 0) return;
      e.preventDefault();
      pick(paths[i] as string);
    } else if (e.key === 'Escape' && q) {
      // Only the search empties: the phone's panel and the page's full screen skip an Esc already used.
      e.preventDefault();
      setQ('');
      setActive(-1);
    }
  };
  const row = (i: number) => clsx('flex w-full items-center gap-2.5 px-3.5 py-2 text-left text-[13.5px] transition-colors hover:bg-hover', i === active && 'bg-hover');
  const opt = (i: number) => ({ id: optionId(i), role: 'option' as const, 'aria-selected': i === active });
  return (
    <div className="relative">
      <Search size={15} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-faint" aria-hidden />
      <input
        role="combobox"
        aria-label="Caută o pereche, o acțiune sau un indice"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open && active >= 0 && active < paths.length ? optionId(active) : undefined}
        placeholder="Pereche, acțiune sau indice"
        // eslint-disable-next-line jsx-a11y/no-autofocus -- the window opens to type in it
        autoFocus={autoFocus}
        value={q}
        onChange={(e) => {
          setQ(e.target.value.toUpperCase());
          setActive(-1);
        }}
        onKeyDown={onKey}
        className="w-full pl-9 text-[13px]"
      />
      {open && (
        // As wide as the list, or wider over the chart when the list is narrow.
        <ul
          id={listId}
          className={clsx(
            'overflow-auto overscroll-contain py-1.5',
            inline ? 'mt-2 max-h-[min(60vh,420px)] rounded-lg border border-line' : 'absolute right-0 z-30 mt-1.5 max-h-80 w-full min-w-[260px] rounded-xl border border-line-strong bg-panel-2 shadow-pop',
          )}
          role="listbox"
          aria-label="Rezultate"
        >
          {pairs.length === 0 && shares.length === 0 && indices.length === 0 && (
            <li role="presentation" className="px-3.5 py-2 text-[13px] text-faint">
              {stocks.isFetching || results.isFetching ? 'Se caută…' : 'Nicio pereche, acțiune sau indice'}
            </li>
          )}
          {titled && pairs.length > 0 && (
            <li role="presentation" className="px-3.5 pt-1 pb-0.5 text-[11.5px] text-faint">
              Crypto
            </li>
          )}
          {pairs.map((r, i) => (
            <li key={r.symbol} role="presentation">
              <button type="button" {...opt(i)} className={row(i)} onClick={() => pick(`/charts/${r.base}/${r.quote}`)}>
                <CoinLogo coin={r.base} size={16} />
                {r.symbol}
              </button>
            </li>
          ))}
          {titled && shares.length > 0 && (
            <li role="presentation" className="px-3.5 pt-1.5 pb-0.5 text-[11.5px] text-faint">
              Acțiuni
            </li>
          )}
          {shares.map((r, i) => (
            <li key={`stock:${r.symbol}`} role="presentation">
              <button type="button" {...opt(pairs.length + i)} className={row(pairs.length + i)} onClick={() => pick(stockChartPath(r.symbol))}>
                <CoinLogo coin={r.symbol} size={16} badge square />
                <span className="font-medium">{r.symbol}</span>
                <span className="min-w-0 truncate text-[12.5px] text-faint">
                  {r.name}
                  {r.exchange ? ` · ${r.exchange}` : ''}
                </span>
              </button>
            </li>
          ))}
          {titled && indices.length > 0 && (
            <li role="presentation" className="px-3.5 pt-1.5 pb-0.5 text-[11.5px] text-faint">
              Indici
            </li>
          )}
          {indices.map((x, i) => (
            <li key={x.id} role="presentation">
              <button type="button" {...opt(pairs.length + shares.length + i)} className={row(pairs.length + shares.length + i)} onClick={() => pick(indexChartPath(x.id))}>
                <CoinLogo coin={x.id} size={16} />
                <span className="font-medium">{x.symbol}</span>
                <span className="min-w-0 truncate text-[12.5px] text-faint">{x.name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** FD-CHARTPOLISH §1: a drag to the right this far closes the phone's panel; a shorter one lets it slide back. */
const SWIPE_CLOSE_PX = 80;

/**
 * FD-WATCHDRAWER: the list on a phone, a panel sliding in from the right over the page (shaded behind it). Closed by
 * the shade, a drag to the right, Esc or a pick; while open the page stays still and the focus is in the panel. Kept in
 * the page's frame, so it shows in the system's full screen too.
 */
export function ListDrawer({ open, onClose, children }: { open: boolean; onClose: () => void; children: ReactNode }) {
  const panel = useRef<HTMLDivElement>(null);
  // The drag to the right (FD-CHARTPOLISH §1): where it began, and how far the panel follows the finger now.
  const swipe = useRef<{ id: number; x: number; y: number; on: boolean } | null>(null);
  const [dragX, setDragX] = useState<number | null>(null);
  useScrollLock(open);
  // FD-MODALFIT: above the on-screen keyboard (the search) while it is up.
  const area = useVisibleArea();
  useEffect(() => {
    if (!open) setDragX(null);
  }, [open]);
  const onSwipeDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    swipe.current = { id: e.pointerId, x: e.clientX, y: e.clientY, on: false };
  };
  const onSwipeMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const s = swipe.current;
    if (!s || s.id !== e.pointerId) return;
    const dx = e.clientX - s.x;
    const dy = e.clientY - s.y;
    if (!s.on) {
      // Mostly sideways and to the right: the panel follows; anything else stays the list's (a scroll, a reorder).
      if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) {
        swipe.current = null;
        return;
      }
      if (dx <= 10 || dx < 2 * Math.abs(dy)) return;
      s.on = true;
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    setDragX(Math.max(0, dx));
  };
  const onSwipeEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    const s = swipe.current;
    if (!s || s.id !== e.pointerId) return;
    swipe.current = null;
    if (!s.on) return;
    const far = e.clientX - s.x > SWIPE_CLOSE_PX;
    setDragX(null);
    if (far) onClose();
  };
  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    // The panel itself, not the search: a phone's keyboard does not pop up on its own. Without scrolling: focusing the
    // panel mid-slide would scroll its layer to it, and the panel would jump instead of sliding in.
    requestAnimationFrame(() => panel.current?.focus({ preventScroll: true }));
    const onKey = (e: KeyboardEvent) => {
      // A modal panel: Tab goes round inside it, never to the shaded page behind.
      if (e.key === 'Tab' && panel.current) {
        const all = [...panel.current.querySelectorAll<HTMLElement>('button, input, [tabindex="0"]')].filter((el) => !el.hasAttribute('disabled'));
        const first = all[0];
        const last = all.at(-1);
        const at = document.activeElement;
        if (!first || !last) return;
        if (e.shiftKey && (at === first || at === panel.current)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && (at === last || !panel.current.contains(at))) {
          e.preventDefault();
          first.focus();
        }
        return;
      }
      // An Esc already used by something above (the ⌘K search) does not close it too.
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      opener?.focus?.();
    };
  }, [open, onClose]);
  return (
    // `overflow-clip`, not `hidden`: a clipped layer cannot be scrolled at all, not even by a focus, so the panel always
    // slides; and the closed one never widens the page. (Tailwind 4's browsers, Safari 16.4+, all know `clip`.)
    <div className={clsx('fixed inset-0 z-[46] overflow-clip', !open && 'pointer-events-none')} style={area}>
      <div className={clsx('absolute inset-0 bg-scrim transition-opacity duration-200 motion-reduce:transition-none', open ? 'opacity-100' : 'opacity-0')} onClick={onClose} aria-hidden />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label="Lista de simboluri"
        tabIndex={-1}
        inert={!open}
        onPointerDown={onSwipeDown}
        onPointerMove={onSwipeMove}
        onPointerUp={onSwipeEnd}
        onPointerCancel={onSwipeEnd}
        // While dragged, the panel follows the finger without easing; let go, it slides (away or back).
        style={dragX !== null ? { transform: `translateX(${dragX}px)`, transition: 'none' } : undefined}
        className={clsx(
          // `touch-pan-y`: the list's own up / down scroll stays the browser's; sideways comes here as pointer events.
          'panel absolute top-0 right-0 bottom-0 flex w-[min(340px,88vw)] touch-pan-y flex-col rounded-none border-y-0 border-r-0 shadow-pop outline-none transition-transform duration-200 motion-reduce:transition-none',
          open ? 'translate-x-0' : 'translate-x-full',
        )}
      >
        {children}
      </div>
    </div>
  );
}

/**
 * `inDrawer`: in the phone's panel the page behind is locked, so the rows never hand their scroll on; in the side panel
 * they do at their end (FD-CHARTPOLISH §1), as browsers do: a gesture begun in the list stays in it. `contained`: never
 * handed on either (FD-IPADFS: in full screen there is no page to scroll).
 */
/** Each symbol's last price and change, from the same queries as the market strip (no request more). */
export function usePriceRows(items: WatchItem[]): (w: WatchItem) => Row {
  const coins = items.filter((w) => w.kind === 'crypto');
  const stocks = items.filter((w) => w.kind === 'stock' || w.kind === 'index');
  const sparks = useSparks(coins.map((w) => `${w.coin}/${w.quote}`));
  const quotes = useStockQuotes(stocks.map((w) => w.coin));
  return (w: WatchItem): Row => {
    if (w.kind === 'crypto') {
      const q = sparks[coins.indexOf(w)];
      const closes = q?.data?.closes ?? [];
      const last = closes.at(-1) ?? null;
      // 24 h from the hourly closes, as in the market strip.
      const ref = closes.length >= 25 ? (closes.at(-25) as number) : null;
      return {
        last,
        change: last !== null && ref !== null ? last - ref : null,
        pct: closes.length >= 25 ? sparkChange(closes.slice(-25)) : null,
        precision: q?.data?.precision ?? 2,
        error: q?.isError && !q.data ? 'Prețul nu s-a putut încărca' : null,
      };
    }
    const q = quotes.data?.get(w.coin);
    return { last: q?.last ?? null, change: q?.change ?? null, pct: q?.changePct ?? null, precision: q?.last != null && q.last < 1 ? 4 : 2, error: q?.error ? `Prețul nu s-a putut încărca: ${q.error}` : null };
  };
}

/** Closes a popover on a press outside `box` and on Esc (the key is the popover's: nothing behind takes it). */
function usePopover(open: boolean, close: () => void, box: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!open) return;
    const off = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) close();
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      close();
    };
    document.addEventListener('pointerdown', off, true);
    window.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', off, true);
      window.removeEventListener('keydown', esc);
    };
  }, [open, close, box]);
}

/** FD-TVLAYOUT §4: the list's name as a button with ˅; its popover lists the lists, then „Gestionează listele”. */
function ListPicker({ lists, list, onPick }: { lists: WatchView['lists']; list: WatchView['lists'][number] | null; onPick: (id: number) => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  usePopover(open, close, box);
  return (
    <div ref={box} className="relative min-w-0">
      <button
        type="button"
        className={clsx(BAR_BTN, 'max-w-full min-w-0 gap-1 font-semibold', open && BAR_ON)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Lista de urmărire: ${list?.name ?? 'niciuna'}`}
        onClick={() => setOpen((o) => !o)}
        disabled={lists.length === 0}
      >
        <span className="truncate">{list?.name ?? 'Listă'}</span>
        <ChevronDown size={14} aria-hidden className="shrink-0 text-muted" />
      </button>
      {open && (
        <div role="menu" aria-label="Listele de urmărire" className="absolute top-full left-0 z-50 mt-1 w-[min(260px,calc(100vw-1rem))] rounded-lg border border-line-strong bg-panel-2 py-1.5 shadow-pop">
          <div className="max-h-[min(60vh,420px)] overflow-y-auto overscroll-contain">
            {lists.map((l) => (
              <button
                key={l.id}
                type="button"
                role="menuitemradio"
                aria-checked={l.id === list?.id}
                className="flex h-9 w-full items-center gap-2.5 px-3 text-left text-[13px] transition-colors hover:bg-hover pointer-coarse:h-11"
                onClick={() => {
                  setOpen(false);
                  if (l.id !== list?.id) onPick(l.id);
                }}
              >
                <span className="grid w-4 shrink-0 place-items-center">{l.id === list?.id && <Check size={15} aria-hidden className="text-accent" />}</span>
                <span className="min-w-0 flex-1 truncate">{l.name}</span>
                <span className="num shrink-0 text-[12px] text-faint">{l.coins.length}</span>
              </button>
            ))}
          </div>
          <div role="separator" className="my-1.5 border-t border-line" />
          <Link
            to={list ? `/watchlists?list=${list.id}` : '/watchlists'}
            role="menuitem"
            className="flex h-9 items-center gap-2.5 px-3 text-[13px] text-text no-underline transition-colors hover:bg-hover hover:no-underline pointer-coarse:h-11"
            onClick={() => setOpen(false)}
          >
            <span className="grid w-4 shrink-0 place-items-center">
              <SquarePen size={15} aria-hidden className="text-muted" />
            </span>
            Gestionează listele
          </Link>
        </div>
      )}
    </div>
  );
}

export function Watchlist({ current, onPick, inDrawer = false, contained = false }: { current: string; onPick: (path: string) => void; inDrawer?: boolean; contained?: boolean }) {
  const view = useWatchlists();
  const settings = useSettings();
  const save = useSaveSettings();
  const qc = useQueryClient();
  const apply = useApplyWatchView();
  const lists = view.data?.lists ?? [];
  // FD-WATCHLISTS §4: the list chosen here (kept for the user); none chosen, or one deleted since: the first.
  const list = lists.find((l) => l.id === settings.data?.charts?.listId) ?? lists[0] ?? null;
  const byCoin = new Map((view.data?.items ?? []).map((w) => [w.coin, w]));
  // FD-TVLAYOUT §4: the symbols and the section titles in one order; a folded section's symbols are not shown.
  const entries = list ? entriesOf(list) : [];
  const shown = visibleEntries(entries);
  const keys = shown.map(entryKey);
  const titleOf = new Map(entries.flatMap((e) => (e.kind === 'section' ? [[entryKey(e), e.section.title] as const] : [])));
  const favs = (list?.coins ?? []).map((c) => byCoin.get(c)).filter((w): w is WatchItem => w !== undefined);
  const baseReorder = useReorderList(list?.id ?? null);
  // A drag moves what is shown; a folded section's symbols go with it. A title not saved yet (no id) cannot move.
  const reorder = {
    save: (next: string[]) => {
      if (next.some((k) => k.startsWith(`${SECTION_PREFIX}-`))) return;
      baseReorder.save(expandOrder(next, entries));
    },
    isError: baseReorder.isError,
    error: baseReorder.error,
  };
  const rowOf = usePriceRows(favs);
  const hasStocks = favs.some((w) => w.kind !== 'crypto');
  const market = useStocksInfo(hasStocks).data?.market ?? null;
  const [note, setNote] = useState<ToastMessage | null>(null);
  const say = useCallback((text: string, bad = true) => setNote({ text, bad, at: Date.now() }), []);
  const quiet = useCallback(() => setNote(null), []);
  const sections = useSectionActions(list?.id ?? null, say);
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; key: string } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const [editing, setEditing] = useState<SectionEditing | null>(null);
  const [adding, setAdding] = useState(false);
  const listId = list?.id ?? null;
  // Another list: nothing half done stays.
  useEffect(() => {
    setEditing(null);
    setMenu(null);
  }, [listId]);
  const rowEls = useRef(new Map<string, HTMLElement>());
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(WATCHLIST_DEFAULT);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.offsetWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const showChange = width >= SHOW_CHANGE;
  const showLast = width >= SHOW_LAST;
  const showQuote = width >= SHOW_QUOTE;

  /** FD-TVLAYOUT §4: a symbol added from the list's +, shown at once, as in Liste de urmărire. */
  const add = (body: object) => {
    if (listId === null) return;
    void qc.cancelQueries({ queryKey: WATCHLISTS_KEY });
    const prev = qc.getQueryData<WatchView>(WATCHLISTS_KEY);
    if (prev) apply(guessAdd(prev, listId, body as AddBody), false);
    api
      .post<WatchView & { added?: unknown[]; note?: string | null }>(`/api/watchlists/${listId}/items`, body)
      .then((v) => {
        apply(v, (v.added?.length ?? 0) > 0);
        if (v.note) say(v.note, false);
      })
      .catch((err: unknown) => {
        say(errorMessage(err));
        void qc.invalidateQueries({ queryKey: WATCHLISTS_KEY });
      });
  };

  const openMenu = (key: string) => (e: ReactMouseEvent) => {
    e.preventDefault();
    setMenu({ at: { x: e.clientX, y: e.clientY }, key });
  };
  // A long press on a touch screen: the menu under the row's start.
  const onHold = (key: string) => {
    const r = rowEls.current.get(key)?.getBoundingClientRect();
    if (r) setMenu({ at: { x: r.left + 16, y: r.bottom - 6 }, key });
  };
  const menuItems = (key: string) =>
    sectionMenuItems(key, {
      onAdd: (where) => setEditing({ kind: 'new', anchor: key, where }),
      onRename: (id) => setEditing({ kind: 'rename', id }),
      onDelete: (id) => sections.remove(id),
    });
  const newField = (key: string, where: 'above' | 'below') =>
    editing?.kind === 'new' && editing.anchor === key && editing.where === where ? (
      <SectionTitleField
        key={`new-${where}-${key}`}
        initial=""
        label="Titlul secțiunii noi"
        onDone={(title) => {
          setEditing(null);
          if (title) sections.add(title, anchorOf(key), where);
        }}
      />
    ) : null;
  const marketDot = market && (
    <span
      className={clsx('h-1.5 w-1.5 shrink-0 rounded-full', market.state === 'open' ? 'bg-bull' : market.state === 'closed' ? 'bg-faint' : 'bg-warn')}
      title={market.state === 'open' ? 'Piața e deschisă' : market.state === 'pre' ? 'Pre-market' : market.state === 'after' ? 'After-hours' : 'Piața e închisă'}
    />
  );

  return (
    <div ref={box} className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-[44px] shrink-0 items-center gap-0.5 border-b border-line px-1.5 pointer-coarse:h-[52px]">
        <h2 className="sr-only">Lista de urmărire</h2>
        <ListPicker lists={lists} list={list} onPick={(id) => save.mutate({ charts: { listId: id } })} />
        <span className="flex-1" />
        <button
          type="button"
          className={clsx(BAR_BTN, BAR_ICON, adding && BAR_ON)}
          aria-label="Adaugă un simbol în listă"
          aria-expanded={adding}
          title="Adaugă un simbol în listă"
          disabled={!list}
          onClick={() => setAdding((a) => !a)}
        >
          <Plus size={17} aria-hidden />
        </button>
        <Link to={list ? `/watchlists?list=${list.id}` : '/watchlists'} className={clsx(BAR_BTN, BAR_ICON, 'no-underline hover:no-underline')} aria-label="Gestionează listele" title="Gestionează listele">
          <Ellipsis size={17} aria-hidden />
        </Link>
      </header>
      {adding && list && (
        <div className="shrink-0 border-b border-line px-3 py-2.5">
          <AddSymbol have={new Set(list.coins)} onAdd={add} />
        </div>
      )}
      <div className="flex h-[28px] shrink-0 items-center gap-1.5 border-b border-line px-3 text-[11.5px] text-faint" aria-hidden>
        <span className="min-w-0 flex-1">Simbol</span>
        {showLast && <span className="min-w-[70px] shrink-0 text-right">Ultimul</span>}
        {showChange && <span className="min-w-[56px] shrink-0 text-right">Var</span>}
        <span className="min-w-[54px] shrink-0 text-right">Var%</span>
      </div>
      {/* In the phone's panel, `touch-pan-y` here too: a scroller starts its own touch-action chain, and a sideways drag
          must reach the panel (its swipe to close) instead of being taken by the browser. */}
      <div className={clsx('flex min-h-0 flex-1 flex-col overflow-y-auto px-1 py-1', inDrawer && 'touch-pan-y', inDrawer || contained ? 'overscroll-contain' : 'overscroll-auto')}>
        {entries.length === 0 ? (
          <p className="px-2 py-4 text-[12.5px] text-faint">
            {view.isPending ? (
              'Se încarcă…'
            ) : (
              <>
                Lista e goală. Adaugă simboluri cu + de mai sus; simbolul din bara de sus deschide orice grafic.
              </>
            )}
          </p>
        ) : (
          // Drag a row (or a title) to reorder the list; Alt + ↑ / ↓ does it from the keyboard (FD-CHARTFAV §2).
          <FavoritesDnd
            ids={keys}
            layout="rows"
            reorder={reorder}
            label={(k) => (isSectionKey(k) ? `secțiunea ${titleOf.get(k) ?? ''}` : plainSymbol(k))}
            onHold={onHold}
          >
            {(order) =>
              shown.map((e) => {
                const k = entryKey(e);
                if (e.kind === 'section') {
                  const sec = e.section;
                  const renaming = editing?.kind === 'rename' && editing.id === sec.id;
                  return (
                    <SortableFavorite key={k} id={k}>
                      {(s) => (
                        <div
                          ref={(el) => {
                            s.setNodeRef(el);
                            if (el) rowEls.current.set(k, el);
                            else rowEls.current.delete(k);
                          }}
                          style={s.style}
                          className={clsx('pt-1.5 first:pt-0', s.isDragging && 'bg-panel-2 shadow-drag')}
                        >
                          {newField(k, 'above')}
                          {renaming ? (
                            <SectionTitleField
                              initial={sec.title}
                              label={`Titlul secțiunii ${sec.title}`}
                              onDone={(title) => {
                                setEditing(null);
                                if (title && title !== sec.title) sections.rename(sec.id, title);
                              }}
                            />
                          ) : (
                            <button
                              {...s.attributes}
                              {...s.listeners}
                              type="button"
                              aria-expanded={!sec.collapsed}
                              aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                              title={sec.collapsed ? 'Desface secțiunea' : 'Strânge secțiunea'}
                              onClick={() => !order.justDragged() && sections.fold(sec.id, !sec.collapsed)}
                              onKeyDown={order.keyMove(k, 'y')}
                              onContextMenu={openMenu(k)}
                              className="flex h-[28px] w-full items-center gap-1 rounded-[4px] px-1.5 text-left text-[11.5px] font-semibold tracking-wide text-faint uppercase transition-colors select-none [-webkit-touch-callout:none] hover:bg-hover hover:text-text pointer-coarse:h-[40px]"
                            >
                              <ChevronDown size={14} aria-hidden className={clsx('shrink-0 transition-transform', sec.collapsed && '-rotate-90')} />
                              <span className="min-w-0 truncate">{sec.title}</span>
                            </button>
                          )}
                          {newField(k, 'below')}
                        </div>
                      )}
                    </SortableFavorite>
                  );
                }
                const w = byCoin.get(e.coin);
                if (!w) return null;
                const key = chartKeyOf(w);
                const r = rowOf(w);
                const on = key === current;
                return (
                  <Fragment key={k}>
                    {newField(k, 'above')}
                    <SortableFavorite id={k}>
                      {(s) => (
                        <button
                          ref={(el) => {
                            s.setNodeRef(el);
                            if (el) rowEls.current.set(k, el);
                            else rowEls.current.delete(k);
                          }}
                          {...s.attributes}
                          {...s.listeners}
                          style={s.style}
                          type="button"
                          aria-current={on ? 'page' : undefined}
                          aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                          onClick={() => !order.justDragged() && onPick(chartPathOf(w))}
                          onKeyDown={order.keyMove(k, 'y')}
                          onContextMenu={openMenu(k)}
                          title={`${w.name ? `${w.name}. ` : ''}Trage ca să muți simbolul în listă`}
                          className={clsx(
                            'flex h-[34px] w-full shrink-0 items-center gap-1.5 border-b border-line-soft px-2 text-left text-[13px] transition-colors select-none [-webkit-touch-callout:none] hover:bg-hover pointer-coarse:h-[44px]',
                            on && 'rounded-[4px] bg-hover ring-1 ring-line-strong ring-inset',
                            s.isDragging && 'bg-panel-2 shadow-drag',
                          )}
                        >
                          <span className="flex min-w-0 flex-1 items-center gap-2">
                            <CoinLogo coin={w.coin} size={18} badge={w.kind === 'stock'} square={w.kind === 'stock'} className="rounded-full!" />
                            <span className="truncate font-medium">{plainSymbol(w.coin)}</span>
                            {w.kind === 'crypto' && showQuote && <span className="shrink-0 text-[11.5px] text-faint">/{w.quote}</span>}
                            {w.kind !== 'crypto' && marketDot}
                          </span>
                          {showLast && (
                            <span className="num min-w-[70px] shrink-0 text-right" title={r.error ?? undefined}>
                              {r.last !== null ? fmtPrice(r.last, r.precision) : r.error ? '—' : '…'}
                            </span>
                          )}
                          {showChange && <span className={clsx('num min-w-[56px] shrink-0 text-right', tone(r.change))}>{r.change !== null ? signed(r.change, r.precision) : '—'}</span>}
                          <span className={clsx('num min-w-[54px] shrink-0 text-right', tone(r.pct))}>{r.pct !== null ? fmtPct(r.pct) : '—'}</span>
                        </button>
                      )}
                    </SortableFavorite>
                    {newField(k, 'below')}
                  </Fragment>
                );
              })
            }
          </FavoritesDnd>
        )}
      </div>
      {menu && <ChartMenu at={menu.at} items={menuItems(menu.key)} onClose={closeMenu} />}
      <Toast message={note} onDone={quiet} />
    </div>
  );
}
