// FD-TVLAYOUT §2: the layout button and its popover, as TradingView's: a row per number of charts (1–9; 1–4 on a
// phone), each layout drawn small, the chosen one lit; under them „Sincronizare în aranjare” with its four switches.
// FD-LAYOUTPROFILES §2: „Profiluri” between the two; the whole popover scrolls when it does not fit.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { clsx } from 'clsx';
import { ChevronDown } from 'lucide-react';
import { cellRects, LAYOUTS, layoutById, type LayoutNode, type LayoutSync } from '../../shared/layouts.ts';
import { overlayRoot } from '../chart/fullscreen.ts';
import { BAR_BTN, BAR_ON } from './chart-bar.ts';
import { ProfileDialog, ProfilesSection, type ProfileActions, type ProfileAsk } from './LayoutProfiles.tsx';

/** A layout drawn small: its charts as boxes (22 × 16 px by default). */
export function LayoutIcon({ node, w = 22, h = 16 }: { node: LayoutNode; w?: number; h?: number }) {
  const rects = cellRects(node);
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden className="shrink-0">
      {rects.map((r, i) => (
        <rect key={i} x={r.x * (w - 1) + 0.5} y={r.y * (h - 1) + 0.5} width={Math.max(1, r.w * (w - 1))} height={Math.max(1, r.h * (h - 1))} rx={1} fill="none" stroke="currentColor" strokeWidth={1} />
      ))}
    </svg>
  );
}

const SYNC_ROWS: { key: keyof LayoutSync; label: string; hint: string }[] = [
  { key: 'symbol', label: 'Simbol', hint: 'Schimbarea simbolului schimbă toate graficele' },
  { key: 'interval', label: 'Interval', hint: 'Schimbarea intervalului schimbă toate graficele' },
  { key: 'crosshair', label: 'Cursor', hint: 'Cursorul în cruce stă pe același moment în toate graficele' },
  { key: 'time', label: 'Timp', hint: 'Derularea și zoom-ul pe axa timpului se aplică tuturor graficelor' },
];

export function LayoutPicker({
  id,
  max,
  sync,
  onPick,
  onSync,
  onOpenChange,
  profiles,
}: {
  id: string;
  max: number;
  sync: LayoutSync;
  onPick: (id: string) => void;
  onSync: (patch: Partial<LayoutSync>) => void;
  /** The popover opened or closed (the profiles are read again each time it opens). */
  onOpenChange?: (open: boolean) => void;
  profiles?: ProfileActions;
}) {
  // Where the popover opens: under the button, its right edge on the button's (fixed, over the page: the top row
  // scrolls sideways and would cut it off).
  const [at, setAt] = useState<{ top: number; right: number } | null>(null);
  const open = at !== null;
  const setOpen = (next: boolean | ((o: boolean) => boolean)) => {
    const want = typeof next === 'function' ? next(open) : next;
    const r = button.current?.getBoundingClientRect();
    // FD-LAYOUTPROFILES: inside the screen on a phone too (the full screen and list buttons sit right of this one there:
    // aligned on its right edge, the popover went 70 px past the left one).
    const w = Math.min(420, window.innerWidth - 16);
    setAt(want && r ? { top: r.bottom + 4, right: Math.min(Math.max(8, window.innerWidth - r.right), window.innerWidth - w - 8) } : null);
  };
  const box = useRef<HTMLDivElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  // FD-LAYOUTPROFILES: a profile's window (the popover closes for it); closed, the focus back on the button.
  const [ask, setAsk] = useState<ProfileAsk | null>(null);
  const openChange = useRef(onOpenChange);
  openChange.current = onOpenChange;
  useEffect(() => openChange.current?.(open), [open]);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const off = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node) && !pop.current?.contains(e.target as Node)) setAt(null);
    };
    // The button moved (the window, the row scrolled sideways): closed rather than left behind.
    const gone = () => setAt(null);
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      setAt(null);
      button.current?.focus();
    };
    document.addEventListener('pointerdown', off, true);
    window.addEventListener('keydown', esc);
    window.addEventListener('resize', gone);
    const row = box.current?.parentElement;
    row?.addEventListener('scroll', gone);
    return () => {
      document.removeEventListener('pointerdown', off, true);
      window.removeEventListener('keydown', esc);
      window.removeEventListener('resize', gone);
      row?.removeEventListener('scroll', gone);
    };
  }, [open]);
  const current = layoutById(id) ?? LAYOUTS[0]!;
  const counts = [...new Set(LAYOUTS.map((l) => l.count))].filter((n) => n <= max);
  return (
    <div ref={box} className="relative shrink-0">
      <button
        ref={button}
        type="button"
        className={clsx(BAR_BTN, 'gap-1', open && BAR_ON)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Aranjarea graficelor: ${current.count === 1 ? 'un grafic' : `${current.count} grafice`}`}
        title="Aranjarea graficelor"
        onClick={() => setOpen((o) => !o)}
      >
        <LayoutIcon node={current.node} />
        <ChevronDown size={13} aria-hidden className="text-muted" />
      </button>
      {at &&
        createPortal(
        <div
          ref={pop}
          role="dialog"
          aria-label="Aranjarea graficelor"
          className="fixed z-[56] w-[min(420px,calc(100vw-1rem))] overflow-y-auto overscroll-contain rounded-lg border border-line-strong bg-panel-2 p-2 shadow-pop"
          style={{ top: at.top, right: at.right, maxHeight: `calc(100dvh - ${Math.round(at.top) + 8}px)` }}
        >
          <div>
            {counts.map((n) => (
              <div key={n} className="flex items-center gap-1 py-0.5">
                <span className="num w-5 shrink-0 text-center text-[12px] text-faint">{n}</span>
                <div className="flex flex-wrap gap-0.5">
                  {LAYOUTS.filter((l) => l.count === n).map((l) => (
                    <button
                      key={l.id}
                      type="button"
                      aria-pressed={l.id === current.id}
                      aria-label={`${n === 1 ? 'Un grafic' : `${n} grafice`}, aranjarea ${l.id.split('-')[1]}`}
                      title={n === 1 ? 'Un grafic' : `${n} grafice`}
                      className={clsx('grid h-8 w-9 place-items-center rounded-md text-muted transition-colors hover:bg-hover hover:text-text', l.id === current.id && 'bg-hover text-accent hover:text-accent')}
                      onClick={() => {
                        onPick(l.id);
                        setOpen(false);
                      }}
                    >
                      <LayoutIcon node={l.node} />
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
          {profiles && (
            <ProfilesSection
              p={profiles}
              onAsk={(a) => {
                setOpen(false);
                setAsk(a);
              }}
              onDone={() => setOpen(false)}
            />
          )}
          <div className="mt-2 border-t border-line pt-2">
            <p className="px-1 pb-1 text-[11.5px] font-semibold tracking-wide text-faint uppercase">Sincronizare în aranjare</p>
            {SYNC_ROWS.map((r) => (
              <label key={r.key} className="flex cursor-pointer items-center justify-between gap-3 rounded-md px-1 py-1.5 text-[13px] hover:bg-hover" title={r.hint}>
                <span>{r.label}</span>
                <input type="checkbox" checked={sync[r.key]} onChange={(e) => onSync({ [r.key]: e.target.checked })} />
              </label>
            ))}
          </div>
        </div>,
          overlayRoot(),
        )}
      {ask &&
        profiles &&
        createPortal(
          <ProfileDialog
            ask={ask}
            p={profiles}
            onClose={() => {
              setAsk(null);
              requestAnimationFrame(() => button.current?.focus());
            }}
          />,
          overlayRoot(),
        )}
    </div>
  );
}
