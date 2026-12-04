// FD-NEWSMAG §1: the news as a news site lays it out: the category tabs and the filters, then each day's stories (the
// main one, the newest beside it, the grid of cards: composeMosaic, by the list's width). The filters, their parameters
// and the refresh are the ones of before.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { clsx } from 'clsx';
import { ChevronDown, Search, SlidersHorizontal } from 'lucide-react';
import { Link, useNavigationType, useSearchParams } from 'react-router';
import type { NewsItemDto, NewsPage, SourceRow } from '../../shared/api-types.ts';
import { plainSymbol } from '../../shared/indices.ts';
import { composeMosaic, mosaicLayoutFor, type MosaicLayout } from '../../shared/news-mosaic.ts';
import { FILTER_INDICES } from '../../shared/stock-indices.ts';
import { DAY_MS, dayKey } from '../../shared/time.ts';
import { api, qs } from '../api.ts';
import { fmtWeekday } from '../format.ts';
import { useStockSet, useTz, useWatchlist } from '../hooks.ts';
import { CoinLogo } from '../components/icons.tsx';
import { MosaicRows } from '../components/news/NewsTiles.tsx';
import { Empty, ErrorNote, Loading, Seg } from '../components/ui.tsx';

type Range = '24h' | 'today' | 'yesterday' | '7d';
type Cat = '' | 'crypto' | 'stocks' | 'macro' | 'geopolitics' | 'other';
type Sent = '' | 'positive' | 'neutral' | 'negative' | 'pending';

const CATEGORIES: { value: Cat; label: string }[] = [
  { value: '', label: 'Toate' },
  // FIX-STOCKSFIRST: Acțiuni before Crypto.
  { value: 'stocks', label: 'Acțiuni' },
  { value: 'crypto', label: 'Crypto' },
  { value: 'macro', label: 'Macro' },
  { value: 'geopolitics', label: 'Geopolitică' },
  // FD-MACRORULES: news about none of the categories (out of every score).
  { value: 'other', label: 'Altele' },
];
const SENTIMENTS: { value: Sent; label: string }[] = [
  { value: '', label: 'Sentiment: oricare' },
  { value: 'positive', label: 'Pozitive' },
  { value: 'neutral', label: 'Neutre' },
  { value: 'negative', label: 'Negative' },
  { value: 'pending', label: 'În analiză' },
];
const RANGES: { value: Range; label: string }[] = [
  { value: '24h', label: '24 h' },
  { value: 'today', label: 'Azi' },
  { value: 'yesterday', label: 'Ieri' },
  { value: '7d', label: '7 zile' },
];

/**
 * FD-NEWSMAG §5: the list as it was last shown (its filters, where it was scrolled), so that coming back to it (the
 * browser's Back, „← Știri” from a story) finds it as it was left; opened anew (the menu, a link), it starts afresh.
 */
const kept = { range: '24h' as Range, favorites: false, coins: [] as string[], category: '' as Cat, sentiment: '' as Sent, source: '', scrollY: 0 };

/** The list's width as the mosaic's arrangement, measured before the first paint and on every resize. */
function useMosaicLayout(): [RefObject<HTMLElement | null>, MosaicLayout] {
  const ref = useRef<HTMLElement>(null);
  const [layout, setLayout] = useState<MosaicLayout>(() => mosaicLayoutFor(typeof window === 'undefined' ? 1280 : window.innerWidth - 48));
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const apply = () => setLayout(mosaicLayoutFor(el.clientWidth));
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, layout];
}

/** FD-NEWSMAG §1: a day's heading: „Azi · joi, 4 decembrie”, „Ieri · …”, then only the date (shown in capitals). */
function DayHeading({ ts, tz, first }: { ts: number; tz: string; first: boolean }) {
  const key = dayKey(ts, tz);
  const now = Date.now();
  const word = key === dayKey(now, tz) ? 'Azi' : key === dayKey(now - DAY_MS, tz) ? 'Ieri' : null;
  return (
    <h2 className={clsx('mb-4 flex items-center gap-3.5 text-[12px] leading-4 font-semibold tracking-[0.12em] text-accent uppercase max-sm:mb-3 after:h-px after:flex-1 after:bg-line', first ? 'mt-6 max-sm:mt-5' : 'mt-8 max-sm:mt-6')}>
      {word && <span>{word}</span>}
      <span className={clsx('tracking-[0.06em]', word ? 'font-medium text-faint' : '')}>{fmtWeekday(ts, tz)}</span>
    </h2>
  );
}

/** The followed symbols' filter: the symbols to pick and „doar urmărite”. */
function SymbolChoices({ favList, active, favorites, stockSet, onToggle, onFavorites }: { favList: string[]; active: string[]; favorites: boolean; stockSet: ReadonlySet<string>; onToggle: (c: string) => void; onFavorites: (v: boolean) => void }) {
  return (
    <div role="group" aria-label="Simbolurile urmărite" className="flex flex-wrap items-center gap-1.5">
      {favList.map((c) => (
        <button key={c} type="button" className="chip gap-1.5 pl-1.5" aria-pressed={active.includes(c)} onClick={() => onToggle(c)}>
          <CoinLogo coin={c} size={16} badge={stockSet.has(c)} square={stockSet.has(c)} />
          {plainSymbol(c)}
        </button>
      ))}
      <label className="ml-1 inline-flex min-h-[30px] items-center gap-2 text-[12.5px] text-muted">
        <input type="checkbox" checked={favorites} onChange={(e) => onFavorites(e.target.checked)} />
        doar urmărite
      </label>
    </div>
  );
}

/** FD-NEWSMAG §1: „Simboluri” as a menu on a wide screen: a panel under its button, closed by a click outside or Esc. */
function SymbolsMenu({ count, favorites, children }: { count: number; favorites: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return (
    <div ref={box} className="relative">
      <button
        type="button"
        className="inline-flex min-h-[38px] items-center gap-2 rounded-[10px] border border-line-strong bg-panel px-3 text-[13px] text-text transition-colors hover:border-accent hover:text-accent pointer-coarse:min-h-11"
        aria-expanded={open}
        aria-controls="news-symbols"
        onClick={() => setOpen((o) => !o)}
      >
        Simboluri
        {count > 0 ? <span className="text-accent">· {count}</span> : favorites ? <span className="text-accent">· urmărite</span> : null}
        <ChevronDown size={14} className={clsx('text-faint transition-transform', open && 'rotate-180')} aria-hidden />
      </button>
      {open && (
        <div id="news-symbols" className="absolute top-full right-0 z-30 mt-2 w-[340px] max-w-[calc(100vw-32px)] rounded-[14px] border border-line-strong bg-panel-2 p-3 shadow-[0_12px_32px_var(--color-shadow)]">
          {children}
        </div>
      )}
    </div>
  );
}

export default function NewsPageView() {
  const tz = useTz();
  const watchlist = useWatchlist();
  const stockSet = useStockSet();
  const sources = useQuery({ queryKey: ['sources'], queryFn: () => api.get<SourceRow[]>('/api/sources'), staleTime: 5 * 60_000 });
  const [urlParams, setUrlParams] = useSearchParams();
  const navigationType = useNavigationType();
  const urlQ = urlParams.get('q') ?? '';
  // Back to the list: as it was left; any other way in: afresh.
  const [back] = useState(() => {
    const pop = navigationType === 'POP';
    if (!pop) Object.assign(kept, { range: '24h', favorites: false, coins: [], category: '', sentiment: '', source: '', scrollY: 0 });
    return pop;
  });
  const [range, setRange] = useState<Range>(kept.range);
  const [favorites, setFavorites] = useState(kept.favorites);
  const [coins, setCoins] = useState<string[]>(kept.coins);
  const [category, setCategory] = useState<Cat>(kept.category);
  const [sentiment, setSentiment] = useState<Sent>(kept.sentiment);
  const [source, setSource] = useState(kept.source);
  useEffect(() => {
    Object.assign(kept, { range, favorites, coins, category, sentiment, source });
  }, [range, favorites, coins, category, sentiment, source]);
  // FD-MOBILESYM: on a phone the rarer filters folded under „Filtre”, at every visit.
  const [moreOpen, setMoreOpen] = useState(false);
  const [text, setText] = useState(urlQ);
  const [search, setSearch] = useState(urlQ);
  // ⌘K "Caută în știri" lands here with ?q=…, also while the page is already open.
  useEffect(() => {
    setText(urlQ);
    setSearch(urlQ);
  }, [urlQ]);
  const applySearch = (v: string) => {
    setSearch(v);
    if (v !== urlQ) setUrlParams(v ? { q: v } : {}, { replace: true });
  };

  const favList = watchlist.data?.map((w) => w.coin) ?? [];
  // Coins removed from the watchlist meanwhile no longer filter anything.
  const activeCoins = coins.filter((c) => favList.includes(c));
  const onlyFavorites = favorites && favList.length > 0;
  const params = { range, favorites: onlyFavorites ? 1 : undefined, coins: activeCoins, category: category || undefined, sentiment: sentiment || undefined, source: source || undefined, q: search || undefined, limit: 50 };
  const q = useInfiniteQuery({
    queryKey: ['news', params],
    queryFn: ({ pageParam }) => api.get<NewsPage>(`/api/news${qs({ ...params, cursor: pageParam })}`),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval: 60_000,
  });

  // Clusters may straddle pages: keep the first occurrence of each story.
  const items = useMemo(() => {
    const seen = new Set<string>();
    const out: NewsItemDto[] = [];
    for (const p of q.data?.pages ?? []) {
      for (const it of p.items) {
        if (seen.has(it.clusterId)) continue;
        seen.add(it.clusterId);
        out.push(it);
      }
    }
    return out;
  }, [q.data]);

  const [listRef, layout] = useMosaicLayout();
  // Where the list is scrolled, kept while it is shown (a layout effect: a list hidden while the next page loads stops
  // counting before the page shrinks); back to it, the place is restored once its stories are there.
  useLayoutEffect(() => {
    const onScroll = () => {
      kept.scrollY = window.scrollY;
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);
  const restored = useRef(!back || kept.scrollY === 0);
  useLayoutEffect(() => {
    if (restored.current || items.length === 0) return;
    restored.current = true;
    window.scrollTo(0, kept.scrollY);
  }, [items.length]);
  // Each day its own mosaic (its rows never run into the next day), in the user's time zone.
  const days = useMemo(() => {
    const groups: { key: string; ts: number; items: NewsItemDto[] }[] = [];
    for (const it of items) {
      const key = dayKey(it.publishedAt, tz);
      const last = groups[groups.length - 1];
      if (last && last.key === key) last.items.push(it);
      else groups.push({ key, ts: it.publishedAt, items: [it] });
    }
    return groups.map((g) => ({ ...g, rows: composeMosaic(g.items, layout) }));
  }, [items, tz, layout]);

  const toggleCoin = (c: string) => setCoins((cur) => (cur.includes(c) ? cur.filter((x) => x !== c) : [...cur, c]));
  const scope = q.data?.pages[0]?.stockScope;
  const stockNote = scope ? scope.indices.map((id) => FILTER_INDICES.find((f) => f.id === id)?.name ?? id).join(', ') : null;
  const moreCount = (sentiment ? 1 : 0) + (source ? 1 : 0) + (activeCoins.length > 0 || onlyFavorites ? 1 : 0);

  const symbols =
    favList.length > 0 ? (
      <SymbolChoices favList={favList} active={activeCoins} favorites={favorites} stockSet={stockSet} onToggle={toggleCoin} onFavorites={setFavorites} />
    ) : null;
  // Under its own label (a phone's „Filtre”) the first choice is only „Oricare”.
  const sentimentSelect = (cls: string, labelled = false) => (
    <select aria-label="Sentiment" value={sentiment} onChange={(e) => setSentiment(e.target.value as Sent)} className={clsx('text-[13px]', cls)}>
      {SENTIMENTS.map((x) => (
        <option key={x.value} value={x.value}>
          {labelled && x.value === '' ? 'Oricare' : x.label}
        </option>
      ))}
    </select>
  );
  const sourceSelect = (cls: string) => (
    <select aria-label="Sursă" value={source} onChange={(e) => setSource(e.target.value)} className={clsx('text-[13px]', cls)}>
      <option value="">Toate sursele</option>
      {(sources.data ?? [])
        .filter((s) => s.enabled)
        .map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
    </select>
  );
  const searchBox = (cls: string) => (
    <form
      className={clsx('flex min-h-[38px] items-center gap-2 rounded-[10px] border border-line-strong bg-ink px-3 focus-within:border-accent-dim pointer-coarse:min-h-11', cls)}
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        applySearch(text.trim());
      }}
    >
      <Search size={14} aria-hidden className="shrink-0 text-faint" />
      <input
        aria-label="Caută în știri"
        placeholder="Caută în titluri și rezumate"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => applySearch(text.trim())}
        className="min-h-0 w-full min-w-0 rounded-none border-0 bg-transparent px-0 py-0 text-[13px] focus:border-0"
      />
    </form>
  );

  return (
    <div className="flex w-full min-w-0 flex-col">
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h1 className="page-title">Știri</h1>
        <span className="inline-flex items-center gap-2 text-[12.5px] text-muted">
          <span className="size-[7px] rounded-full bg-bull shadow-[0_0_0_4px_color-mix(in_oklab,var(--color-bull)_15%,transparent)]" aria-hidden />
          {q.isFetching && !q.isFetchingNextPage && q.data ? 'se actualizează…' : 'se actualizează la fiecare minut'}
        </span>
      </div>

      {/* FD-INDEXNEWS §2: the stock news are limited to the indices picked in the settings. */}
      {stockNote && (
        <p className="mt-2 text-[12.5px] text-muted">
          Acțiuni: doar companiile din {stockNote} (plus știrile generale de bursă și simbolurile urmărite). <Link to="/settings#stock-news">Schimbă în Setări</Link>
        </p>
      )}

      {/* FD-NEWSMAG §1, wide screens: the categories as tabs underlined in gold, the filters beside them. */}
      <div role="toolbar" aria-label="Filtre" className="mt-4 flex flex-wrap items-end gap-x-6 gap-y-2 border-b border-line max-sm:hidden">
        <div role="group" aria-label="Categorie" className="flex h-11 items-stretch gap-6 overflow-x-auto [scrollbar-width:none]">
          {CATEGORIES.map((c) => (
            <button
              key={c.value}
              type="button"
              aria-pressed={category === c.value}
              onClick={() => setCategory(c.value)}
              className={clsx(
                '-mb-px flex shrink-0 items-center border-b-2 text-[14px] font-medium whitespace-nowrap transition-colors',
                category === c.value ? 'border-accent text-text' : 'border-transparent text-muted hover:text-accent',
              )}
            >
              {c.label}
            </button>
          ))}
        </div>
        {/* From 1180 px beside the tabs; narrower, a row of its own under them, the search filling what is left. */}
        <div className="flex flex-wrap items-center gap-2 pb-2 max-[1179px]:w-full min-[1180px]:ml-auto">
          <Seg label="Interval" value={range} onChange={setRange} options={RANGES} />
          {sentimentSelect('')}
          {sourceSelect('max-w-[180px]')}
          {symbols && (
            <SymbolsMenu count={activeCoins.length} favorites={onlyFavorites}>
              {symbols}
            </SymbolsMenu>
          )}
          {searchBox('min-w-[200px] flex-1 min-[1180px]:w-[240px] min-[1180px]:flex-none')}
        </div>
      </div>

      {/* FD-NEWSMAG §1 + FD-MOBILESYM, a phone: the categories on a row scrolling sideways, the interval and „Filtre”
          (the rarer ones, folded), the search across the width. */}
      <div className="mt-3 flex flex-col gap-2.5 sm:hidden">
        <div role="group" aria-label="Categorie" className="row-fill gap-1.5">
          {CATEGORIES.map((c) => (
            <button
              key={c.value}
              type="button"
              aria-pressed={category === c.value}
              onClick={() => setCategory(c.value)}
              className={clsx(
                'flex min-h-9 items-center rounded-[10px] border px-3.5 text-[13.5px] transition-colors',
                category === c.value ? 'border-accent bg-accent font-semibold text-on-accent' : 'border-line-strong bg-panel text-muted',
              )}
            >
              {c.label}
            </button>
          ))}
        </div>
        <div className="flex items-stretch gap-2">
          <Seg className="row-fill min-w-0 flex-1" label="Interval" value={range} onChange={setRange} options={RANGES} />
          <button
            type="button"
            className={clsx('btn shrink-0 gap-1.5 px-3', moreOpen && 'border-accent text-accent')}
            aria-expanded={moreOpen}
            aria-controls="news-more"
            onClick={() => setMoreOpen((o) => !o)}
          >
            <SlidersHorizontal size={15} aria-hidden />
            Filtre{moreCount > 0 && <span className="text-accent"> · {moreCount}</span>}
          </button>
        </div>
        {moreOpen && (
          <div id="news-more" className="panel flex flex-col gap-3 rounded-[14px] p-3">
            <label className="flex flex-col gap-1.5 text-[12.5px] text-muted">
              Sentiment
              {sentimentSelect('w-full', true)}
            </label>
            <label className="flex flex-col gap-1.5 text-[12.5px] text-muted">
              Sursa
              {sourceSelect('w-full')}
            </label>
            {symbols && (
              <div className="flex flex-col gap-1.5 text-[12.5px] text-muted">
                Simboluri
                {symbols}
              </div>
            )}
          </div>
        )}
        {searchBox('w-full')}
      </div>

      {favList.length > 0 && (onlyFavorites || activeCoins.length > 0) && <p className="mt-3 text-[12.5px] text-faint">Filtrele schimbă doar lista. Sentimentul zilei se calculează mereu din toate știrile.</p>}
      {favList.length === 0 && watchlist.data && <p className="mt-3 text-[12.5px] text-faint">Adaugă monede, acțiuni sau indici favoriți din Setări ca să poți filtra știrile după ei.</p>}

      <section ref={listRef} aria-label="Știrile" className="min-w-0">
        {!q.data && !q.isError ? (
          <div className="panel mt-5 px-5">
            <Loading />
          </div>
        ) : !q.data ? (
          <div className="panel mt-5 p-5">
            <ErrorNote error={q.error} onRetry={() => q.refetch()} />
          </div>
        ) : items.length === 0 ? (
          <div className="panel mt-5 px-5 py-2">
            <Empty>
              {onlyFavorites || activeCoins.length
                ? `Nicio știre despre ${(activeCoins.length ? activeCoins : favList).map(plainSymbol).join(', ')} în intervalul ales.`
                : 'Nicio știre pentru filtrele alese. Încearcă un interval mai lung.'}
            </Empty>
          </div>
        ) : (
          <>
            {days.map((d, i) => (
              <section key={d.key} aria-label={fmtWeekday(d.ts, tz)}>
                <DayHeading ts={d.ts} tz={tz} first={i === 0} />
                <MosaicRows rows={d.rows} layout={layout} tz={tz} stocks={stockSet} />
              </section>
            ))}
            {q.hasNextPage && (
              <div className="mt-7 flex justify-center">
                <button className="btn max-sm:w-full" onClick={() => q.fetchNextPage()} disabled={q.isFetchingNextPage}>
                  {q.isFetchingNextPage ? 'Se încarcă…' : 'Încarcă mai multe'}
                </button>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
