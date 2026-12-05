// FD-TVLAYOUT §1: the Charts screen as TradingView's: one row on top (the symbol, then the active chart's own buttons,
// the layout and the full screen), the drawing tools on the left, the grid of charts, and on the right the panel (the
// watch list, Slingshot's signals or the alerts) with its narrow bar of icons. It fills the window under the app's bar.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { clsx } from 'clsx';
import { Bell, Brush, Circle, Highlighter, List as ListIcon, ListChecks, Maximize2, Minimize2, MousePointer2, PencilLine, Ruler, Search, Type, X } from 'lucide-react';
import { cellRects, layoutById, LAYOUT_MAX, PHONE_LAYOUT_MAX, type LayoutSync } from '../../shared/layouts.ts';
import { firstChart, profileFromScreen, sameAsProfile, withProfile, type ProfilesView, type ProfileView } from '../../shared/layout-profiles.ts';
import type { Timeframe } from '../../shared/time.ts';
import type { SettingsView } from '../../shared/settings.ts';
import { plainSymbol } from '../../shared/indices.ts';
import { atAddress, chooseLayout, sameLayout, targetOf, withOwnPart, withTimeframe, type ChartTarget, type ScreenLayout } from '../chart/layout-cells.ts';
import { commonPatch, ownOf, sameOwn, type ChartOwn, type OwnPart } from '../../shared/chart-own.ts';
import { ChartSync } from '../chart/sync.ts';
import { onLayout, type Everywhere } from '../chart/apply-all.ts';
import { rememberedPath } from '../chart/paths.ts';
import { tabLayouts, type TabWidth } from '../chart/tab-layout.ts';
import { api, ApiError } from '../api.ts';
import { saveSettingsPatch } from '../chart/prefs.ts';
import { overlayRoot, useFullscreen } from '../chart/fullscreen.ts';
import { clampWidth, readPrefs, WATCHLIST_DEFAULT, WATCHLIST_MAX, WATCHLIST_MIN, writePrefs, type SidePanel, type WatchlistPrefs } from '../chart/watchlist-prefs.ts';
import type { DrawTool } from '../chart/ChartDrawings.tsx';
import { ListDrawer, SymbolSearch, Watchlist } from '../components/Watchlist.tsx';
import { LayoutPicker } from '../components/LayoutPicker.tsx';
import { OfflineBanner } from '../components/OfflineBanner.tsx';
import { CoinLogo } from '../components/icons.tsx';
import { BAR_BTN, BAR_ICON, BAR_ON, BAR_SEP, TOOL_BTN, TOOL_ON } from '../components/chart-bar.ts';
import { useMediaQuery } from '../media.ts';
import { useSettings } from '../hooks.ts';
import { useScrollLock } from '../scroll-lock.ts';

/** Where the active chart puts its own parts (FD-TVLAYOUT §1): the top row, the warnings, the panels, the trash. */
export interface ChartSlots {
  toolbar: HTMLElement | null;
  warnings: HTMLElement | null;
  signals: HTMLElement | null;
  alerts: HTMLElement | null;
  trash: HTMLElement | null;
}

/** What a chart of the grid gets from the screen. */
export interface CellCtl {
  /** Its place in the grid. */
  place: number;
  tf: Timeframe;
  onTf: (tf: Timeframe) => void;
  active: boolean;
  /** Framed as the active one (only with more than one chart). */
  framed: boolean;
  onActivate: () => void;
  /** The active chart's slots; null for the others. */
  slots: ChartSlots | null;
  tool: DrawTool;
  onToolDone: () => void;
  bus: ChartSync;
  syncCrosshair: boolean;
  syncTime: boolean;
  /** The first chart of its symbol: it alone plays the trade-end sound (FD-TRADESOUND). */
  soundOwner: boolean;
  /** FD-CHARTOWN: its own indicators and „Pozițiile mele” (always there: the screen gives the common ones to the others). */
  own: ChartOwn | undefined;
  /** Its own part as it is now (two quick changes both count). */
  ownNow: () => ChartOwn;
  /**
   * Its own part changed, saved at once with the layout (the active chart's is the common one too). `optimistic`: shown at
   * once, else with the server's answer (a form, whose errors come back); `extra`: other settings in the same request.
   */
  onOwn: (part: OwnPart, opts?: { optimistic?: boolean; extra?: Record<string, unknown> }) => Promise<void>;
  /**
   * FD-INDTEMPLATES §5: „Aplică pe toate graficele”: `what` given on every chart of both layouts that has the indicator
   * (this one included), in one request with `extra`; shown with the server's answer. Resolves with the number of
   * charts that have it.
   */
  onAll: (what: Everywhere, extra?: Record<string, unknown>) => Promise<number>;
}

/** FD-CHARTOWN §3: the interval not synced (each chart its own). */
const DEFAULT_SYNC: LayoutSync = {
  symbol: false,
  interval: false,
  crosshair: false,
  time: false,
};

/** The tools of the left bar, in TradingView's order (FD-TVLAYOUT §3). */
const TOOLS: { tool: DrawTool; label: string; icon: ReactNode }[] = [
  {
    tool: 'cursor',
    label: 'Cursor',
    icon: <MousePointer2 size={18} aria-hidden />,
  },
  {
    tool: 'trend',
    label: 'Trend line',
    icon: (
      <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.6">
        <path d="M3.5 14.5 14.5 3.5" />
        <circle cx="3.5" cy="14.5" r="1.8" fill="currentColor" stroke="none" />
        <circle cx="14.5" cy="3.5" r="1.8" fill="currentColor" stroke="none" />
      </svg>
    ),
  },
  {
    tool: 'hline',
    label: 'Linie orizontală',
    icon: (
      <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.6">
        <path d="M1.5 9h15" />
        <circle cx="9" cy="9" r="2" fill="currentColor" stroke="none" />
      </svg>
    ),
  },
  { tool: 'brush', label: 'Pensulă', icon: <Brush size={18} aria-hidden /> },
  {
    tool: 'highlight',
    label: 'Highlight',
    icon: <Highlighter size={18} aria-hidden />,
  },
  {
    tool: 'ellipse',
    label: 'Elipsă (încercuire)',
    icon: <Circle size={18} aria-hidden />,
  },
  { tool: 'text', label: 'Text', icon: <Type size={18} aria-hidden /> },
  { tool: 'measure', label: 'Măsurare', icon: <Ruler size={18} aria-hidden /> },
];

const PANELS: { panel: SidePanel; label: string; icon: ReactNode }[] = [
  {
    panel: 'list',
    label: 'Lista de urmărire',
    icon: <ListIcon size={18} aria-hidden />,
  },
  {
    panel: 'signals',
    label: 'Semnale Slingshot',
    icon: <ListChecks size={18} aria-hidden />,
  },
  { panel: 'alerts', label: 'Alerte', icon: <Bell size={18} aria-hidden /> },
];

/** The screen's height: the window's, less what is above it (the app's bar, the market strip, a banner). */
function useFillHeight(ref: React.RefObject<HTMLElement | null>, on: boolean): number | null {
  const [h, setH] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!on) return;
    const measure = () => {
      const el = ref.current;
      if (!el) return;
      const top = el.getBoundingClientRect().top + window.scrollY;
      const next = Math.max(360, Math.round(window.innerHeight - top));
      setH((prev) => (prev === next ? prev : next));
    };
    measure();
    window.addEventListener('resize', measure);
    // What is above may grow or shrink later (the strip's prices, a banner).
    const ro = new ResizeObserver(measure);
    ro.observe(document.body);
    return () => {
      window.removeEventListener('resize', measure);
      ro.disconnect();
    };
  }, [ref, on]);
  return h;
}

/** A label for the symbol button: "BTC/USDT", "AAPL", "SPX". */
function labelOf(t: ChartTarget | null, key: string): { base: string; quote: string | null } {
  if (!t) return { base: key.replace(/^\w+:/, ''), quote: null };
  if (t.stock) return { base: plainSymbol(t.symbol), quote: null };
  const [b = t.symbol, q = null] = t.symbol.split('/');
  return { base: b, quote: q };
}

export function ChartScreen({ urlKey, renderCell }: { urlKey: string; renderCell: (target: ChartTarget, ctl: CellCtl) => ReactNode }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const settings = useSettings();
  const s = settings.data;
  const ready = settings.isSuccess;
  // FD-TVLAYOUT §7: a phone (under 768 px) has its own layout, of up to 4 charts.
  const wide = useMediaQuery('(min-width: 768px)');
  const mode = wide ? 'wide' : 'phone';
  const sync = s?.chartLayouts?.sync ?? DEFAULT_SYNC;
  const syncRef = useRef(sync);
  syncRef.current = sync;

  // The layout on screen: taken from the settings once (and at each switch between wide and phone), then changed here
  // and saved; the page's address names the active chart's symbol.
  const [layout, setLayout] = useState<ScreenLayout | null>(null);
  // The latest layout, also between a change and its render: every change goes through `update`, so a chart's indicators
  // changed right after a press that made it active start from that press's layout.
  const layoutRef = useRef<ScreenLayout | null>(null);
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const update = useCallback((f: (l: ScreenLayout | null) => ScreenLayout | null) => {
    const next = f(layoutRef.current);
    if (next === layoutRef.current) return;
    layoutRef.current = next;
    setLayout(next);
  }, []);
  // FD-LAYOUTPROFILES: the profile loaded on this width (its id), kept with the tab's layout.
  const [profile, setProfile] = useState<number | null>(null);
  // FD-LAYOUTPROFILES §1: the tab's own layout of this width (a reload, the site's pages); none (a new tab, a copy of
  // one, the first time at this width): a single chart, the ones remembered on the server after it.
  const [tabReady, setTabReady] = useState(false);
  useEffect(() => {
    let on = true;
    void tabLayouts().ready.then(() => on && setTabReady(true));
    return () => {
      on = false;
    };
  }, []);
  useEffect(() => {
    if (!ready || !tabReady) return;
    const now = qc.getQueryData<SettingsView>(['settings']);
    const sync = now?.chartLayouts?.sync ?? DEFAULT_SYNC;
    const max = mode === 'wide' ? LAYOUT_MAX : PHONE_LAYOUT_MAX;
    const mine = tabLayouts().read(mode);
    const fits = mine && mine.layout.cells.length > 0 && mine.layout.cells.length <= max && (layoutById(mine.layout.id)?.count ?? Infinity) <= max;
    update(() => (fits ? atAddress(mine.layout, urlKey, sync) : firstChart(now?.chartLayouts?.[mode], urlKey, now?.market.defaultTf ?? '1h', sync, ownOf(now), max)));
    setProfile(fits ? mine.profile : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per mode; the address is followed below
  }, [ready, tabReady, mode, qc]);
  // Kept in the tab at each change (once the layout is this width's: a switch of width renders the old one once more).
  useEffect(() => {
    if (layout && layout === layoutRef.current) tabLayouts().write(mode, layout, profile);
  }, [layout, profile, mode]);
  // Another symbol in the address (the list, the search, a link): the active chart's (all of them, with Simbol synced).
  useEffect(() => {
    update((l) => {
      if (!l || l.cells[l.active]?.symbol === urlKey) return l;
      return {
        ...l,
        cells: l.cells.map((c, i) => (i === l.active || syncRef.current.symbol ? { ...c, symbol: urlKey } : c)),
      };
    });
  }, [urlKey, update]);
  // Saved when it changes; the active chart's timeframe is also `market.defaultTf` (the iOS app and Today read it), and
  // FD-CHARTOWN its indicators the common ones (a chart opened over a page, an older client, a new chart read them).
  useEffect(() => {
    if (!layout) return;
    const now = qc.getQueryData<SettingsView>(['settings']);
    if (!now) return;
    const patch: Record<string, unknown> = {};
    if (!sameLayout(layout, now.chartLayouts?.[mode])) patch.chartLayouts = { [mode]: layout };
    const tf = layout.cells[layout.active]?.tf;
    if (tf && now.market.defaultTf !== tf) patch.market = { defaultTf: tf };
    const own = layout.cells[layout.active]?.own;
    if (own && !sameOwn(own, ownOf(now))) Object.assign(patch, commonPatch(own));
    if (Object.keys(patch).length) void saveSettingsPatch(qc, patch).catch(() => undefined);
  }, [layout, mode, qc]);

  const def = layoutById(layout?.id ?? '1-1') ?? layoutById('1-1')!;
  const rects = useMemo(() => cellRects(def.node), [def]);
  const active = layout ? Math.min(layout.active, layout.cells.length - 1) : 0;
  const activeKey = layout?.cells[active]?.symbol ?? urlKey;

  const activate = useCallback(
    (i: number) => {
      const l = layoutRef.current;
      if (!l || i === l.active || !l.cells[i]) return;
      update(() => ({ ...l, active: i }));
      navigate(rememberedPath(l.cells[i].symbol), { replace: true });
    },
    [navigate, update],
  );
  const onTf = useCallback((tf: Timeframe) => update((l) => (l ? withTimeframe(l, tf, syncRef.current.interval) : l)), [update]);
  const pickLayout = (id: string) => update((l) => (l ? chooseLayout(l, id) : l));

  // FD-LAYOUTPROFILES §2–§5: the account's profiles, read again each time the menu opens.
  const [menuOpen, setMenuOpen] = useState(false);
  const profilesQ = useQuery({
    queryKey: ['layoutProfiles'],
    queryFn: () => api.get<ProfilesView>('/api/chart-profiles'),
    enabled: menuOpen,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
  const list = profilesQ.data?.profiles;
  // Deleted elsewhere (another tab, another device): no profile loaded here any more.
  useEffect(() => {
    if (list && profile !== null && !list.some((p) => p.id === profile)) setProfile(null);
  }, [list, profile]);
  const commonNow = () => ownOf(qc.getQueryData<SettingsView>(['settings']));
  const current = list?.find((p) => p.id === profile) ?? null;
  const modified = !!(layout && current?.layout && !sameAsProfile(layout, current.layout, ownOf(s)));
  const gotList = (v: ProfilesView) => qc.setQueryData(['layoutProfiles'], { profiles: v.profiles });
  // Gone (404) or its name taken (409) meanwhile, in another tab or on another device: the list read again (the
  // profile loaded drops out, a „Salvează ca…” tried again asks to replace).
  const fresh = <T,>(call: Promise<T>): Promise<T> =>
    call.catch((err: unknown) => {
      if (err instanceof ApiError && (err.status === 404 || err.status === 409)) void profilesQ.refetch();
      throw err;
    });
  const profileOps = {
    saveAs: async (name: string, replace: boolean) => {
      const l = layoutRef.current;
      if (!l) return;
      const r = await fresh(api.post<ProfilesView & { id: number }>('/api/chart-profiles', { name, layout: profileFromScreen(l, commonNow()), replace }));
      gotList(r);
      setProfile(r.id);
    },
    save: async () => {
      const l = layoutRef.current;
      if (!l || profile === null) return;
      gotList(await fresh(api.put<ProfilesView>(`/api/chart-profiles/${profile}`, { layout: profileFromScreen(l, commonNow()) })));
    },
    rename: async (id: number, name: string) => {
      gotList(await fresh(api.put<ProfilesView>(`/api/chart-profiles/${id}`, { name })));
    },
    remove: async (id: number) => {
      gotList(await api.del<ProfilesView>(`/api/chart-profiles/${id}`));
      if (id === profile) setProfile(null);
    },
    load: (p: ProfileView) => {
      if (!p.layout) return;
      const next = withProfile(layoutRef.current, p.layout) as ScreenLayout;
      update(() => next);
      setProfile(p.id);
      const key = next.cells[next.active]?.symbol;
      if (key && key !== urlKey) navigate(rememberedPath(key), { replace: true });
    },
  };
  // FD-CHARTOWN: a chart's indicators or „Pozițiile mele” changed: saved at once with the layout (the active chart's
  // are also the common ones), with the other settings of the same change (`extra`: the indicators' memory).
  const onOwn = useCallback(
    (place: number, part: OwnPart, opts: { optimistic?: boolean; extra?: Record<string, unknown> } = {}): Promise<void> => {
      const l = layoutRef.current;
      if (!l || !l.cells[place]) return Promise.resolve();
      const common = ownOf(qc.getQueryData<SettingsView>(['settings']));
      const next = withOwnPart(l, place, part, common);
      const optimistic = opts.optimistic ?? true;
      const own = next.cells[place]?.own;
      const patch: Record<string, unknown> = { ...opts.extra, chartLayouts: { [modeRef.current]: next }, ...(place === next.active && own ? commonPatch(own) : {}) };
      if (optimistic) update(() => next);
      return saveSettingsPatch(qc, patch, { optimistic }).then(() => {
        // A form's change: on the chart with the server's answer, over the layout as it is then.
        if (!optimistic) update((now) => (now ? withOwnPart(now, place, part, common) : now));
      });
    },
    [qc, update],
  );
  // FD-INDTEMPLATES §5: both layouts at once: this screen's as it is now (the hidden charts included), the other one as
  // saved (its charts without their own indicators show the common ones, so they get those first).
  const onAll = useCallback(
    (what: Everywhere, extra: Record<string, unknown> = {}): Promise<number> => {
      const l = layoutRef.current;
      const now = qc.getQueryData<SettingsView>(['settings']);
      if (!l || !now) return Promise.reject(new Error('Graficele nu sunt încă încărcate.'));
      const common = ownOf(now);
      const mode = modeRef.current;
      const other = mode === 'wide' ? 'phone' : 'wide';
      const here = onLayout(l, common, what);
      const there = onLayout(now.chartLayouts?.[other] ?? { id: '1-1', cells: [], active: 0 }, common, what);
      const activeOwn = here.layout.cells[here.layout.active]?.own;
      const patch: Record<string, unknown> = {
        ...extra,
        chartLayouts: { [mode]: here.layout, ...(there.count ? { [other]: there.layout } : {}) },
        ...(activeOwn ? commonPatch(activeOwn) : {}),
      };
      return saveSettingsPatch(qc, patch, { optimistic: false }).then(() => {
        // On the screen with the server's answer, over the layout as it is then.
        update((cur) => (cur ? onLayout(cur, common, what).layout : cur));
        // FD-LAYOUTPROFILES §6: this tab's layout of the other width, and the other tabs' charts.
        tabLayouts().transform(other, (l) => onLayout(l, common, what).layout);
        tabLayouts().applied(what);
        return here.count + there.count;
      });
    },
    [qc, update],
  );
  // FD-LAYOUTPROFILES §6: „Aplică pe toate graficele” done in another tab: on this one's charts too (both widths), with
  // the settings read again (a premium indicator's values are common).
  useEffect(
    () =>
      tabLayouts().onApplied((what) => {
        const common = ownOf(qc.getQueryData<SettingsView>(['settings']));
        const other: TabWidth = modeRef.current === 'wide' ? 'phone' : 'wide';
        update((cur) => (cur ? onLayout(cur, common, what).layout : cur));
        tabLayouts().transform(other, (l) => onLayout(l, common, what).layout);
        void qc.invalidateQueries({ queryKey: ['settings'] });
      }),
    [qc, update],
  );
  const setSync = (patch: Partial<LayoutSync>) => {
    void saveSettingsPatch(qc, {
      chartLayouts: { sync: { ...sync, ...patch } },
    }).catch(() => undefined);
    // Turned on: every chart takes the active one's symbol or timeframe at once.
    update((l) => {
      if (!l) return l;
      const a = l.cells[l.active];
      if (!a) return l;
      if (patch.symbol)
        return {
          ...l,
          cells: l.cells.map((c) => ({ ...c, symbol: a.symbol })),
        };
      if (patch.interval) return { ...l, cells: l.cells.map((c) => ({ ...c, tf: a.tf })) };
      return l;
    });
  };

  // FD-TVLAYOUT §3: the tool, for whichever chart is pressed.
  const [tool, setTool] = useState<DrawTool>('cursor');
  const toolDone = useCallback(() => setTool('cursor'), []);
  const [toolsOpen, setToolsOpen] = useState(false);

  // The right panel: its width, which one and whether it shows (kept in this browser); on a phone, a drawer.
  const [prefs, setPrefs] = useState(readPrefs);
  const savePrefs = useCallback((next: WatchlistPrefs) => {
    setPrefs(next);
    writePrefs(next);
  }, []);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const closeDrawer = useCallback(() => setDrawerOpen(false), []);
  useEffect(() => {
    if (wide) setDrawerOpen(false);
  }, [wide]);
  const panelShown = wide ? !prefs.hidden : drawerOpen;
  const choosePanel = (panel: SidePanel) => {
    if (!wide) {
      savePrefs({ ...prefs, panel });
      return;
    }
    // The open one's icon closes it; another opens in its place.
    savePrefs(prefs.panel === panel && !prefs.hidden ? { ...prefs, hidden: true } : { ...prefs, panel, hidden: false });
  };
  const row = useRef<HTMLDivElement>(null);
  const onEdgeDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    const edge = e.currentTarget;
    edge.setPointerCapture(e.pointerId);
    let width = prefs.width;
    const move = (ev: PointerEvent) => {
      const r = row.current?.getBoundingClientRect();
      if (!r) return;
      // From the pointer to the icons' bar (42 px) on the right.
      width = clampWidth(r.right - 42 - ev.clientX - 3, r.width);
      setPrefs((p) => ({ ...p, width }));
    };
    const up = () => {
      edge.removeEventListener('pointermove', move);
      edge.removeEventListener('pointerup', up);
      edge.removeEventListener('pointercancel', up);
      savePrefs({ ...prefs, width });
    };
    edge.addEventListener('pointermove', move);
    edge.addEventListener('pointerup', up);
    edge.addEventListener('pointercancel', up);
  };

  // The active chart's slots.
  const [toolbarEl, setToolbarEl] = useState<HTMLDivElement | null>(null);
  const [warnEl, setWarnEl] = useState<HTMLDivElement | null>(null);
  const [signalsEl, setSignalsEl] = useState<HTMLDivElement | null>(null);
  const [alertsEl, setAlertsEl] = useState<HTMLDivElement | null>(null);
  const [trashEl, setTrashEl] = useState<HTMLDivElement | null>(null);
  const [phoneTrashEl, setPhoneTrashEl] = useState<HTMLDivElement | null>(null);
  const slots = useMemo<ChartSlots>(
    () => ({
      toolbar: toolbarEl,
      warnings: warnEl,
      signals: signalsEl,
      alerts: alertsEl,
      trash: wide ? trashEl : phoneTrashEl,
    }),
    [toolbarEl, warnEl, signalsEl, alertsEl, trashEl, phoneTrashEl, wide],
  );
  const bus = useMemo(() => new ChartSync(), []);

  const [searchOpen, setSearchOpen] = useState(false);
  const closeSearch = useCallback(() => setSearchOpen(false), []);
  const pick = useCallback(
    (path: string) => {
      setDrawerOpen(false);
      navigate(path);
    },
    [navigate],
  );

  // The whole screen goes full screen (FD-TVLAYOUT §2): the row, the tools, the grid and the panel.
  const frame = useRef<HTMLDivElement>(null);
  const fs = useFullscreen(frame, {
    blockEsc: searchOpen || drawerOpen || tool !== 'cursor',
  });
  const height = useFillHeight(frame, !fs.active);
  const activeTarget = targetOf(activeKey);
  const label = labelOf(activeTarget, activeKey);

  const panelBody = (panel: SidePanel, inDrawer: boolean) =>
    panel === 'list' ? (
      <Watchlist current={activeKey} onPick={pick} inDrawer={inDrawer} contained={fs.active} />
    ) : (
      <div ref={panel === 'signals' ? setSignalsEl : setAlertsEl} className="flex min-h-0 flex-1 flex-col" />
    );

  const toolButtons = (
    <>
      {TOOLS.map((t) => (
        <button
          key={t.tool}
          type="button"
          className={clsx(TOOL_BTN, tool === t.tool && TOOL_ON)}
          aria-pressed={tool === t.tool}
          aria-label={t.label}
          title={t.label}
          onClick={() => {
            setTool(tool === t.tool && t.tool !== 'cursor' ? 'cursor' : t.tool);
          }}
        >
          {t.icon}
        </button>
      ))}
    </>
  );

  return (
    <div
      ref={frame}
      // Edge to edge under the app's bar, as TradingView: the page's own margins go.
      className={clsx('flex flex-col bg-ink', fs.active ? 'fixed inset-0 z-[45]' : '-mx-4 -my-5 sm:-mx-6')}
      style={
        fs.active
          ? undefined
          : {
              height: height ?? undefined,
              minHeight: height === null ? '70vh' : undefined,
            }
      }
    >
      {fs.active && <OfflineBanner framed />}
      {/* The top row: one row; when the window is narrow its left part scrolls sideways, while the layout, the full
          screen and (on a phone) the panel's button stay in reach on the right. */}
      <div className="flex h-[44px] shrink-0 items-center border-b border-line bg-panel pointer-coarse:h-[52px]">
        <div className="flex h-full min-w-0 flex-1 items-center gap-0.5 overflow-x-auto overflow-y-hidden px-1.5 [scrollbar-width:none]">
          {!wide && (
            <button
              type="button"
              className={clsx(BAR_BTN, BAR_ICON, toolsOpen && BAR_ON)}
              aria-pressed={toolsOpen}
              aria-label="Unelte de desen"
              title="Unelte de desen"
              onClick={() => setToolsOpen((o) => !o)}
            >
              <PencilLine size={17} aria-hidden />
            </button>
          )}
          <button
            type="button"
            className={clsx(BAR_BTN, 'gap-2 px-2.5 text-[14px] font-semibold')}
            onClick={() => setSearchOpen(true)}
            title="Caută un simbol"
            aria-label={`Simbolul ${label.base}${label.quote ? `/${label.quote}` : ''}: caută altul`}
          >
            <CoinLogo coin={activeTarget?.symbol.split('/')[0] ?? label.base} size={18} badge={activeTarget?.stock ?? false} square={activeTarget?.stock ?? false} />
            <span>
              {label.base}
              {label.quote && <span className="font-medium text-faint">/{label.quote}</span>}
            </span>
            <Search size={14} aria-hidden className="text-faint" />
          </button>
          <span className={BAR_SEP} aria-hidden />
          {/* The active chart's own buttons: the timeframes, Indicatori, AI, Tranzacționează, Pozițiile mele, Bot, ⚙. */}
          <div ref={setToolbarEl} className="contents" />
        </div>
        <div className="flex h-full shrink-0 items-center gap-0.5 pr-1.5 pl-1">
          <LayoutPicker
            id={def.id}
            max={wide ? LAYOUT_MAX : PHONE_LAYOUT_MAX}
            sync={sync}
            onPick={pickLayout}
            onSync={setSync}
            onOpenChange={setMenuOpen}
            profiles={{
              list,
              loading: profilesQ.isPending && menuOpen,
              error: profilesQ.isError ? profilesQ.error : null,
              onRetry: () => void profilesQ.refetch(),
              current,
              modified,
              phone: !wide,
              ...profileOps,
            }}
          />
          {fs.active ? (
            <button type="button" className={clsx(BAR_BTN, BAR_ICON, BAR_ON)} onClick={fs.exit} aria-label="Ieși din ecran complet (Esc)" title="Ieși din ecran complet (Esc)">
              <Minimize2 size={16} aria-hidden />
            </button>
          ) : (
            <button type="button" className={clsx(BAR_BTN, BAR_ICON)} onClick={() => void fs.enter()} aria-label="Ecran complet" title="Ecran complet">
              <Maximize2 size={16} aria-hidden />
            </button>
          )}
          {!wide && (
            <button
              type="button"
              className={clsx(BAR_BTN, BAR_ICON, drawerOpen && BAR_ON)}
              aria-label="Lista, semnalele și alertele"
              title="Lista, semnalele și alertele"
              onClick={() => setDrawerOpen(true)}
            >
              <ListIcon size={17} aria-hidden />
            </button>
          )}
        </div>
      </div>
      {/* FD-TVLAYOUT §7: on a phone the tools open as a row above the charts. */}
      {!wide && toolsOpen && (
        <div className="flex shrink-0 items-center gap-0.5 overflow-x-auto border-b border-line bg-panel px-1.5 py-1 [scrollbar-width:none]" role="toolbar" aria-label="Unelte de desen">
          {toolButtons}
          <span className={BAR_SEP} aria-hidden />
          <div ref={setPhoneTrashEl} className="contents" />
        </div>
      )}
      <div ref={row} className="flex min-h-0 flex-1">
        {wide && (
          <div
            className="flex w-[46px] shrink-0 flex-col items-center gap-0.5 overflow-y-auto border-r border-line bg-panel py-1.5 [scrollbar-width:none]"
            role="toolbar"
            aria-orientation="vertical"
            aria-label="Unelte de desen"
          >
            {toolButtons}
            <span className="my-1 h-px w-6 shrink-0 bg-line-strong" aria-hidden />
            <div ref={setTrashEl} className="contents" />
          </div>
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          {/* The active chart's warnings, only when there are some. */}
          <div ref={setWarnEl} className="flex shrink-0 flex-col gap-1 border-b border-line px-2 py-1.5 text-[12.5px] empty:hidden" />
          <div className="relative min-h-0 flex-1">
            {layout &&
              rects.map((r, i) => {
                const c = layout.cells[i];
                if (!c) return null;
                const target = targetOf(c.symbol);
                const ctl: CellCtl = {
                  place: i,
                  tf: c.tf,
                  onTf,
                  active: i === active,
                  // The charts shown (FIX-LAYOUTKEEP: `cells` also keeps those the layout hides).
                  framed: i === active && def.count > 1,
                  onActivate: () => activate(i),
                  slots: i === active ? slots : null,
                  tool,
                  onToolDone: toolDone,
                  bus,
                  syncCrosshair: sync.crosshair,
                  syncTime: sync.time,
                  soundOwner: layout.cells.findIndex((x) => x.symbol === c.symbol) === i,
                  own: c.own,
                  ownNow: () => layoutRef.current?.cells[i]?.own ?? ownOf(qc.getQueryData<SettingsView>(['settings'])),
                  onOwn: (part, opts) => onOwn(i, part, opts),
                  onAll,
                };
                return (
                  <div
                    key={i}
                    className="absolute p-[2px]"
                    style={{
                      left: `${r.x * 100}%`,
                      top: `${r.y * 100}%`,
                      width: `${r.w * 100}%`,
                      height: `${r.h * 100}%`,
                    }}
                  >
                    {target ? (
                      renderCell(target, ctl)
                    ) : (
                      <div className="grid h-full place-items-center rounded-[3px] border border-line p-4 text-center text-[13px] text-faint" onPointerDownCapture={ctl.onActivate}>
                        Simbol necunoscut: {c.symbol}. Alege altul din listă sau din căutare.
                      </div>
                    )}
                  </div>
                );
              })}
          </div>
        </div>
        {wide && panelShown && (
          <>
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Lățimea panoului"
              aria-valuemin={WATCHLIST_MIN}
              aria-valuemax={WATCHLIST_MAX}
              aria-valuenow={prefs.width}
              tabIndex={0}
              title="Trage ca să schimbi lățimea panoului (dublu-click: 300 px)"
              className="group flex w-1.5 shrink-0 cursor-col-resize touch-none items-center justify-center bg-ink"
              onPointerDown={onEdgeDown}
              onDoubleClick={() => savePrefs({ ...prefs, width: WATCHLIST_DEFAULT })}
              onKeyDown={(e) => {
                if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
                e.preventDefault();
                savePrefs({
                  ...prefs,
                  width: clampWidth(prefs.width + (e.key === 'ArrowLeft' ? 16 : -16), row.current?.offsetWidth),
                });
              }}
            >
              <span className="h-10 w-0.5 rounded-full bg-line-strong transition-colors group-hover:bg-accent group-focus-visible:bg-accent" aria-hidden />
            </div>
            <aside
              className="relative flex shrink-0 flex-col border-l border-line bg-panel"
              style={{ width: prefs.width, maxWidth: '50%' }}
              aria-label={PANELS.find((p) => p.panel === prefs.panel)?.label}
            >
              <div className="absolute inset-0 flex flex-col">{panelBody(prefs.panel, false)}</div>
            </aside>
          </>
        )}
        {wide && (
          <div className="flex w-[42px] shrink-0 flex-col items-center gap-0.5 border-l border-line bg-panel py-1.5" role="toolbar" aria-orientation="vertical" aria-label="Panouri">
            {PANELS.map((p) => {
              const on = panelShown && prefs.panel === p.panel;
              return (
                <button
                  key={p.panel}
                  type="button"
                  className={clsx(TOOL_BTN, on && TOOL_ON)}
                  aria-pressed={on}
                  aria-label={on ? `Închide: ${p.label}` : p.label}
                  title={on ? `Închide: ${p.label}` : p.label}
                  onClick={() => choosePanel(p.panel)}
                >
                  {p.icon}
                </button>
              );
            })}
          </div>
        )}
      </div>
      {!wide && (
        // FD-TVLAYOUT §7: the panel slides in from the right, its icons on its head.
        <ListDrawer open={drawerOpen} onClose={closeDrawer}>
          <div className="flex shrink-0 items-center gap-1 border-b border-line px-2 py-1.5" role="tablist" aria-label="Panouri">
            {PANELS.map((p) => (
              <button
                key={p.panel}
                type="button"
                role="tab"
                aria-selected={prefs.panel === p.panel}
                className={clsx(TOOL_BTN, prefs.panel === p.panel && TOOL_ON)}
                aria-label={p.label}
                title={p.label}
                onClick={() => choosePanel(p.panel)}
              >
                {p.icon}
              </button>
            ))}
            <span className="flex-1" />
            <button type="button" className={TOOL_BTN} aria-label="Închide" title="Închide" onClick={closeDrawer}>
              <X size={18} aria-hidden />
            </button>
          </div>
          <div className="flex min-h-0 flex-1 flex-col">{panelBody(prefs.panel, true)}</div>
        </ListDrawer>
      )}
      {searchOpen && <SymbolSearchDialog onPick={(path) => (closeSearch(), pick(path))} onClose={closeSearch} />}
    </div>
  );
}

/** FD-TVLAYOUT §1: the symbol button's search, as TradingView's „Symbol Search”: a window with the field and the results. */
function SymbolSearchDialog({ onPick, onClose }: { onPick: (path: string) => void; onClose: () => void }) {
  useScrollLock(true);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const node = (
    <div className="fixed inset-0 z-[60] flex items-start justify-center bg-scrim p-4 pt-[10vh] backdrop-blur-sm" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="Caută un simbol" className="panel w-full max-w-[520px] p-3">
        <div className="mb-2 flex items-center justify-between px-1">
          <h2 className="text-[15px] font-semibold">Caută un simbol</h2>
          <button type="button" className={TOOL_BTN} aria-label="Închide" title="Închide (Esc)" onClick={onClose}>
            <X size={18} aria-hidden />
          </button>
        </div>
        <SymbolSearch onPick={onPick} autoFocus inline />
      </div>
    </div>
  );
  return createPortal(node, overlayRoot());
}
