// FD-TVLAYOUT §4–5: the pieces of a watch list's sections shared by the chart's list and the Liste de urmărire page:
// the title field (a new section, a rename), the right-click / long-press menu, and the long press itself.
import { useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, ArrowUpToLine, SquarePen, Trash2 } from 'lucide-react';
import { isSectionKey, SECTION_PREFIX, SECTION_TITLE_MAX, type SectionAnchor } from '../watch-sections.ts';
import type { ChartMenuItem } from './ChartMenu.tsx';

/** What is being written: a new section next to a row (its key), or a section renamed. */
export type SectionEditing = { kind: 'new'; anchor: string; where: 'above' | 'below' } | { kind: 'rename'; id: number };

/** A row's key (a symbol, or "section:<id>") as the server's anchor. */
export const anchorOf = (key: string): SectionAnchor => (isSectionKey(key) ? { section: Number(key.slice(SECTION_PREFIX.length)) } : { coin: key });

/**
 * The menu of a row: on a symbol, a section above or below it; on a section, rename or delete it (its symbols stay,
 * under the section before it).
 */
export function sectionMenuItems(key: string, on: { onAdd: (where: 'above' | 'below') => void; onRename: (id: number) => void; onDelete: (id: number) => void }): ChartMenuItem[] {
  if (isSectionKey(key)) {
    const id = Number(key.slice(SECTION_PREFIX.length));
    return [
      { id: 'rename', label: 'Redenumește', icon: SquarePen, onSelect: () => on.onRename(id) },
      { id: 'delete', label: 'Șterge secțiunea', icon: Trash2, separated: true, onSelect: () => on.onDelete(id) },
    ];
  }
  return [
    { id: 'above', label: 'Adaugă o secțiune deasupra', icon: ArrowUpToLine, onSelect: () => on.onAdd('above') },
    { id: 'below', label: 'Adaugă o secțiune dedesubt', icon: ArrowDownToLine, onSelect: () => on.onAdd('below') },
  ];
}

/**
 * FD-TVLAYOUT §4: a section's title being written (a new one, or renamed): Enter or a click elsewhere keeps it, Esc
 * gives it up; empty, nothing changes.
 */
export function SectionTitleField({ initial, label, onDone, className = 'px-1 py-0.5' }: { initial: string; label: string; onDone: (title: string | null) => void; className?: string }) {
  const [v, setV] = useState(initial);
  const done = useRef(false);
  const finish = (t: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(t);
  };
  return (
    <div className={className}>
      <input
        // eslint-disable-next-line jsx-a11y/no-autofocus -- written at once, as TradingView's
        autoFocus
        aria-label={label}
        placeholder="Titlul secțiunii"
        maxLength={SECTION_TITLE_MAX}
        value={v}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            finish(v.trim() || null);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            finish(null);
          }
        }}
        onBlur={() => finish(v.trim() || null)}
        className="h-[30px] w-full px-2 py-0 text-[12px] font-semibold tracking-wide uppercase placeholder:normal-case placeholder:font-normal placeholder:tracking-normal"
      />
    </div>
  );
}


/**
 * A finger held still on a row about half a second (FD-TVLAYOUT §4: the menu, as a right click's), for rows that are
 * not dragged as a whole (the page's table: its rows move by their handle). Not on a field, a link or `data-no-hold`;
 * the click that follows the hold is swallowed.
 */
export function useLongPress(onHold: (key: string, at: { x: number; y: number }) => void, ms = 500) {
  const press = useRef<{ timer: number; x: number; y: number; id: number } | null>(null);
  const firedAt = useRef(0);
  const holdRef = useRef(onHold);
  holdRef.current = onHold;
  const cancel = () => {
    if (press.current) window.clearTimeout(press.current.timer);
    press.current = null;
  };
  useEffect(() => cancel, []);
  return (key: string) => ({
    onPointerDown: (e: React.PointerEvent) => {
      if (e.pointerType !== 'touch' || (e.target as HTMLElement).closest('input, textarea, select, a, [data-no-hold]')) return;
      cancel();
      const { clientX: x, clientY: y, pointerId: id } = e;
      press.current = {
        x,
        y,
        id,
        timer: window.setTimeout(() => {
          press.current = null;
          firedAt.current = Date.now();
          holdRef.current(key, { x, y });
        }, ms),
      };
    },
    onPointerMove: (e: React.PointerEvent) => {
      const p = press.current;
      if (p && p.id === e.pointerId && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 8) cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onClickCapture: (e: React.MouseEvent) => {
      if (Date.now() - firedAt.current < 600) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
  });
}
