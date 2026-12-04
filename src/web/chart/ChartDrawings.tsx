// FD-TVLAYOUT §3: drawing on the price pane. The chart's own press handler asks `gate` first: a press that draws, or
// that takes a drawing (to select or move it), stops there and the chart neither scrolls nor clicks. The drawings are
// drawn by `DrawingsLayer`; the selected one gets a small bar (colour, width or size, delete) above it.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { clsx } from 'clsx';
import { Trash2 } from 'lucide-react';
import type { IChartApi, ISeriesApi, Time, UTCTimestamp } from 'lightweight-charts';
import {
  DRAWING_COLORS,
  DRAWING_DEFAULTS,
  DRAWING_TEXT_MAX,
  DRAWING_TEXT_SIZES,
  DRAWINGS_MAX,
  STROKE_POINTS_MAX,
  SYMBOL_POINTS_MAX,
  type Drawing,
  type DrawingPoint,
} from '../../shared/drawings.ts';
import { DrawingsLayer } from './drawings-layer.ts';
import { DRAW_CATCH_PX, DRAW_TOUCH_CATCH_PX, logicalToTime, moveDrawing, newDrawingId, roundPrice, type DrawingHit } from './drawings.ts';

/** The left bar's tools (FD-TVLAYOUT §3); `hline` is FD-HLINE's line. */
export const DRAW_TOOLS = ['cursor', 'trend', 'hline', 'brush', 'highlight', 'ellipse', 'text', 'measure'] as const;
export type DrawTool = (typeof DRAW_TOOLS)[number];

/** The chart's press handler asks this first; true: the press is the drawings' (the chart must not take it). */
export type DrawingGate = (e: PointerEvent, at: { x: number; y: number }, onTradeBox: boolean) => boolean;

interface Props {
  chart: IChartApi;
  series: ISeriesApi<'Candlestick'>;
  /** The chart's host element (the pointer's coordinates are its). */
  host: HTMLDivElement;
  main: { top: number; height: number };
  plotWidth: number;
  times: readonly number[];
  tfMs: number;
  /** The pair's decimals (the measure's numbers). */
  precision: number;
  tool: DrawTool;
  drawings: readonly Drawing[];
  onChange: (next: Drawing[]) => void;
  onToolDone: () => void;
  onNote: (text: string) => void;
  onAddHLine?: (price: number) => void;
  hlineBlocked?: string | null;
  /** Only the active chart answers the keyboard (Esc, Delete). */
  active: boolean;
  gate: MutableRefObject<DrawingGate | null>;
  /** True once the chart is going: the layer goes with it (taken off, the library would draw a removed chart). */
  chartGoing: MutableRefObject<boolean>;
}

type Draft =
  /** A line or an ellipse: the second point follows the pointer; `click`: the first click was a click (no drag). */
  | { kind: 'two'; d: Drawing; pointerId: number; start: { x: number; y: number }; click: boolean }
  /** A brush or highlighter stroke while the pointer is down. */
  | { kind: 'stroke'; d: Drawing; pointerId: number; last: { x: number; y: number } }
  /** A drawing moved (all of it, or one point). */
  | { kind: 'move'; id: string; from: DrawingPoint; base: Drawing; point: number | null; pointerId: number; moved: boolean; start: { x: number; y: number } }
  /** The measure: from `a` to the pointer. */
  | { kind: 'measure'; a: DrawingPoint; pointerId: number; start: { x: number; y: number }; click: boolean };

const totalPoints = (list: readonly Drawing[]) => list.reduce((n, d) => n + d.points.length, 0);

export function ChartDrawings({ chartGoing, chart, series, host, main, plotWidth, times, tfMs, precision, tool, drawings, onChange, onToolDone, onNote, onAddHLine, hlineBlocked, active, gate }: Props) {
  const layer = useMemo(() => new DrawingsLayer(), []);
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string | null; point: DrawingPoint; value: string; color: string; size: number } | null>(null);
  const draft = useRef<Draft | null>(null);
  // What the handlers read (they are set once).
  const st = useRef({ tool, drawings, main, plotWidth, times, tfMs, onChange, onToolDone, onNote, onAddHLine, hlineBlocked, selected, active });
  st.current = { tool, drawings, main, plotWidth, times, tfMs, onChange, onToolDone, onNote, onAddHLine, hlineBlocked, selected, active };

  useLayoutEffect(() => {
    series.attachPrimitive(layer);
    return () => {
      if (!chartGoing.current) series.detachPrimitive(layer);
    };
  }, [series, layer, chartGoing]);
  useEffect(() => layer.setCandles(times, tfMs, precision), [layer, times, tfMs, precision]);
  // A drawing removed elsewhere (another chart, another browser) is no longer selected.
  const shownSelected = selected && drawings.some((d) => d.id === selected) ? selected : null;
  useEffect(() => layer.setData(drawings, shownSelected), [layer, drawings, shownSelected]);
  // Another tool: the measure and a line begun go.
  useEffect(() => {
    if (tool !== 'cursor') setSelected(null);
  }, [tool]);

  useEffect(() => {
    const local = (e: PointerEvent) => {
      const r = host.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top - st.current.main.top };
    };
    const pointAt = (x: number, y: number): DrawingPoint | null => {
      const l = chart.timeScale().coordinateToLogical(x);
      const p = series.coordinateToPrice(y);
      if (l === null || p === null || !st.current.times.length) return null;
      return { t: Math.round(logicalToTime(l, st.current.times, st.current.tfMs)), p: roundPrice(p) };
    };
    /** The cursor's cross where the pointer is (the chart gets no mouse moves while a press is the drawings'). */
    const cross = (q: DrawingPoint) => {
      const n = st.current.times.length;
      if (!n) return;
      // The nearest candle (the cross sits on candles only).
      let lo = 0;
      let hi = n - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if ((st.current.times[mid] as number) <= q.t) lo = mid;
        else hi = mid - 1;
      }
      chart.setCrosshairPosition(q.p, Math.floor((st.current.times[lo] as number) / 1000) as UTCTimestamp as Time, series);
    };
    const finish = (d: Drawing) => {
      const list = st.current.drawings;
      if (list.length >= DRAWINGS_MAX) {
        st.current.onNote(`Ai deja ${DRAWINGS_MAX} de desene pe acest simbol: șterge unul ca să adaugi altul.`);
        return;
      }
      if (totalPoints(list) + d.points.length > SYMBOL_POINTS_MAX) {
        st.current.onNote('Desenele acestui simbol au prea multe puncte: șterge o linie de pensulă ca să adaugi alta.');
        return;
      }
      st.current.onChange([...list, d]);
      setSelected(d.id);
    };
    const stopWindow = () => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onCancel, true);
    };
    const listen = () => {
      stopWindow();
      window.addEventListener('pointermove', onMove, true);
      window.addEventListener('pointerup', onUp, true);
      window.addEventListener('pointercancel', onCancel, true);
    };
    const cancel = () => {
      draft.current = null;
      layer.setDraft(null);
      stopWindow();
    };
    const onMove = (e: PointerEvent) => {
      const dr = draft.current;
      if (!dr) return;
      // A line or an ellipse between its two clicks follows any pointer (the mouse is up); else only the pressing one.
      const free = (dr.kind === 'two' || dr.kind === 'measure') && dr.click;
      if (!free && e.pointerId !== dr.pointerId) return;
      const { x, y } = local(e);
      const q = pointAt(x, y);
      if (!q) return;
      cross(q);
      if (dr.kind === 'two') {
        if (!dr.click || Math.hypot(x - dr.start.x, y - dr.start.y) > 0) {
          dr.d = { ...dr.d, points: [dr.d.points[0] as DrawingPoint, q] } as Drawing;
          layer.setDraft(dr.d);
        }
      } else if (dr.kind === 'stroke') {
        if (Math.hypot(x - dr.last.x, y - dr.last.y) < 2) return;
        dr.last = { x, y };
        if (dr.d.points.length >= STROKE_POINTS_MAX) {
          // The stroke's limit: it ends here.
          st.current.onNote(`O linie de pensulă are cel mult ${STROKE_POINTS_MAX} de puncte; s-a oprit aici.`);
          const d = dr.d;
          cancel();
          finish(d);
          st.current.onToolDone();
          return;
        }
        dr.d = { ...dr.d, points: [...dr.d.points, q] } as Drawing;
        layer.setDraft(dr.d);
      } else if (dr.kind === 'move') {
        if (!dr.moved && Math.hypot(x - dr.start.x, y - dr.start.y) < 3) return;
        dr.moved = true;
        const moved = moveDrawing(dr.base, q.t - dr.from.t, q.p - dr.from.p, dr.point);
        layer.setDraft(moved);
      } else if (dr.kind === 'measure') {
        layer.setMeasure({ a: dr.a, b: q });
      }
    };
    const onUp = (e: PointerEvent) => {
      const dr = draft.current;
      if (!dr || e.pointerId !== dr.pointerId) return;
      const { x, y } = local(e);
      const far = (s: { x: number; y: number }) => Math.hypot(x - s.x, y - s.y) > 4;
      if (dr.kind === 'two') {
        // The first click, without a drag: the second point comes with the next click.
        if (!dr.click && !far(dr.start)) {
          dr.click = true;
          return;
        }
        const d = dr.d;
        cancel();
        finish(d);
        st.current.onToolDone();
      } else if (dr.kind === 'stroke') {
        const d = dr.d;
        cancel();
        if (d.points.length >= 2) finish(d);
        st.current.onToolDone();
      } else if (dr.kind === 'move') {
        const moved = dr.moved ? moveDrawing(dr.base, 0, 0, null) : null;
        cancel();
        if (dr.moved) {
          const q = pointAt(x, y);
          const next = q ? moveDrawing(dr.base, q.t - dr.from.t, q.p - dr.from.p, dr.point) : moved;
          if (next) st.current.onChange(st.current.drawings.map((d) => (d.id === dr.id ? next : d)));
        }
      } else if (dr.kind === 'measure') {
        if (!dr.click && !far(dr.start)) {
          dr.click = true;
          return;
        }
        draft.current = null;
        stopWindow();
        st.current.onToolDone();
      }
    };
    const onCancel = (e: PointerEvent) => {
      const dr = draft.current;
      if (!dr || e.pointerId !== dr.pointerId) return;
      if (dr.kind === 'measure') layer.setMeasure(null);
      cancel();
    };

    gate.current = (e, at, onTradeBox) => {
      const s = st.current;
      const touch = e.pointerType === 'touch';
      const dr = draft.current;
      // The second click of a line, an ellipse or the measure.
      if (dr && (dr.kind === 'two' || dr.kind === 'measure') && dr.click) {
        dr.pointerId = e.pointerId;
        dr.click = false;
        dr.start = { x: -1e9, y: -1e9 };
        listen();
        return true;
      }
      // A measure shown goes at the next press.
      if (layer.getMeasure() && !dr) layer.setMeasure(null);
      const q = pointAt(at.x, at.y);
      if (s.tool !== 'cursor') {
        if (!q) return true;
        const base = { id: newDrawingId() };
        if (s.tool === 'hline') {
          if (s.hlineBlocked) s.onNote(s.hlineBlocked);
          else s.onAddHLine?.(q.p);
          s.onToolDone();
          return true;
        }
        if (s.tool === 'text') {
          setEditing({ id: null, point: q, value: '', color: DRAWING_DEFAULTS.text.color, size: DRAWING_DEFAULTS.text.size });
          s.onToolDone();
          return true;
        }
        if (s.tool === 'measure') {
          layer.setMeasure({ a: q, b: q });
          draft.current = { kind: 'measure', a: q, pointerId: e.pointerId, start: at, click: false };
          listen();
          return true;
        }
        if (s.tool === 'trend' || s.tool === 'ellipse') {
          const d: Drawing =
            s.tool === 'trend'
              ? { kind: 'trend', ...base, ...DRAWING_DEFAULTS.trend, points: [q, q] }
              : { kind: 'ellipse', ...base, ...DRAWING_DEFAULTS.ellipse, points: [q, q] };
          draft.current = { kind: 'two', d, pointerId: e.pointerId, start: at, click: false };
          layer.setDraft(d);
          listen();
          return true;
        }
        // The brush and the highlighter.
        const d: Drawing = s.tool === 'brush' ? { kind: 'brush', ...base, ...DRAWING_DEFAULTS.brush, points: [q] as never } : { kind: 'highlight', ...base, ...DRAWING_DEFAULTS.highlight, points: [q] as never };
        draft.current = { kind: 'stroke', d, pointerId: e.pointerId, last: at };
        layer.setDraft(d);
        listen();
        return true;
      }
      // The cursor: a trade's box is above the drawings.
      if (onTradeBox || !q) {
        if (s.selected) setSelected(null);
        return false;
      }
      const hit: DrawingHit | null = layer.hit({ x: at.x, y: at.y }, touch ? DRAW_TOUCH_CATCH_PX : DRAW_CATCH_PX);
      if (!hit) {
        if (s.selected) setSelected(null);
        return false;
      }
      const d = s.drawings.find((x) => x.id === hit.id);
      if (!d) return false;
      // A finger on a drawing not selected: the chart scrolls as anywhere; a tap (no move) selects it.
      if (touch && s.selected !== d.id) {
        const start = { x: e.clientX, y: e.clientY };
        const id = e.pointerId;
        const up = (ev: PointerEvent) => {
          if (ev.pointerId !== id) return;
          window.removeEventListener('pointerup', up, true);
          window.removeEventListener('pointercancel', up, true);
          if (ev.type === 'pointerup' && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < 10) setSelected(d.id);
        };
        window.addEventListener('pointerup', up, true);
        window.addEventListener('pointercancel', up, true);
        return false;
      }
      setSelected(d.id);
      draft.current = { kind: 'move', id: d.id, from: q, base: d, point: hit.part === 'point' ? hit.index : null, pointerId: e.pointerId, moved: false, start: at };
      listen();
      return true;
    };

    // Esc: a drawing begun goes, else the tool; Delete / Backspace: the selected drawing. The active chart only.
    const onKey = (e: KeyboardEvent) => {
      const s = st.current;
      if (!s.active || e.defaultPrevented) return;
      const t = e.target instanceof HTMLElement ? e.target : null;
      if (t?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (e.key === 'Escape') {
        if (draft.current) {
          if (draft.current.kind === 'measure') layer.setMeasure(null);
          cancel();
          e.preventDefault();
        } else if (layer.getMeasure()) {
          layer.setMeasure(null);
          e.preventDefault();
        } else if (s.tool !== 'cursor') {
          s.onToolDone();
          e.preventDefault();
        } else if (s.selected) {
          setSelected(null);
          e.preventDefault();
        }
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && s.selected && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        s.onChange(s.drawings.filter((d) => d.id !== s.selected));
        setSelected(null);
      }
    };
    // A right click while drawing: the drawing goes, no menu.
    const onMenu = (e: MouseEvent) => {
      if (!draft.current) return;
      if (draft.current.kind === 'measure') layer.setMeasure(null);
      cancel();
      e.preventDefault();
      e.stopPropagation();
    };
    // A double click on a text: its editor.
    const onDouble = (e: MouseEvent) => {
      const s = st.current;
      if (s.tool !== 'cursor') return;
      const r = host.getBoundingClientRect();
      const at = { x: e.clientX - r.left, y: e.clientY - r.top - s.main.top };
      const hit = layer.hit(at, DRAW_CATCH_PX);
      const d = hit ? s.drawings.find((x) => x.id === hit.id) : undefined;
      if (!d || d.kind !== 'text') return;
      e.preventDefault();
      e.stopPropagation();
      setEditing({ id: d.id, point: d.points[0] as DrawingPoint, value: d.text, color: d.color, size: d.size });
    };
    window.addEventListener('keydown', onKey);
    host.addEventListener('contextmenu', onMenu, true);
    host.addEventListener('dblclick', onDouble, true);
    return () => {
      gate.current = null;
      stopWindow();
      window.removeEventListener('keydown', onKey);
      host.removeEventListener('contextmenu', onMenu, true);
      host.removeEventListener('dblclick', onDouble, true);
    };
  }, [chart, series, host, layer, gate]);

  // The selected drawing's bar, above it (under it near the pane's top), followed while the view moves.
  const sel = shownSelected ? drawings.find((d) => d.id === shownSelected) : undefined;
  const [barAt, setBarAt] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    if (!sel) {
      setBarAt(null);
      return;
    }
    let raf = 0;
    const tick = () => {
      const b = layer.boxOf(sel.id);
      const next = b ? { x: Math.max(4, Math.min((b.left + b.right) / 2, plotWidth - 4)), y: b.top > 48 ? b.top - 40 : Math.min(b.bottom + 8, main.height - 36) } : null;
      setBarAt((prev) => (prev && next && Math.abs(prev.x - next.x) < 0.5 && Math.abs(prev.y - next.y) < 0.5 ? prev : next));
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [sel, layer, plotWidth, main.height]);

  const update = (patch: Partial<Drawing>) => {
    if (!sel) return;
    onChange(drawings.map((d) => (d.id === sel.id ? ({ ...d, ...patch } as Drawing) : d)));
  };
  const widths = sel?.kind === 'highlight' ? [8, 12, 16, 24, 32, 40] : sel?.kind === 'brush' ? [1, 2, 3, 4, 6, 8] : [1, 2, 3, 4];

  // The text's editor where it was clicked.
  const editAt = editing ? layer.toXY(editing.point) : null;
  const saveText = () => {
    const e = editing;
    if (!e) return;
    setEditing(null);
    const text = e.value.trim().slice(0, DRAWING_TEXT_MAX);
    if (e.id) {
      // Emptied: the text goes.
      onChange(text ? drawings.map((d) => (d.id === e.id && d.kind === 'text' ? { ...d, text } : d)) : drawings.filter((d) => d.id !== e.id));
      return;
    }
    if (!text) return;
    if (drawings.length >= DRAWINGS_MAX) {
      onNote(`Ai deja ${DRAWINGS_MAX} de desene pe acest simbol: șterge unul ca să adaugi altul.`);
      return;
    }
    const d: Drawing = { kind: 'text', id: newDrawingId(), color: e.color, size: e.size, text, points: [e.point] };
    onChange([...drawings, d]);
    setSelected(d.id);
  };

  return (
    <>
      {sel && barAt && !editing && (
        <div
          className="absolute z-20 flex -translate-x-1/2 items-center gap-1 rounded-md border border-line-strong bg-panel-2 p-1 shadow-pop"
          style={{ left: barAt.x, top: main.top + barAt.y }}
          // The bar's own presses are not the chart's.
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.stopPropagation()}
          role="toolbar"
          aria-label="Desenul ales"
        >
          <ColorChoice value={sel.color} onPick={(color) => update({ color } as Partial<Drawing>)} label="Culoarea" />
          {sel.kind === 'ellipse' && <ColorChoice value={sel.fill} onPick={(fill) => update({ fill } as Partial<Drawing>)} label="Umplerea" fill />}
          {sel.kind === 'text' ? (
            <select aria-label="Mărimea textului" title="Mărimea textului" className="h-7 min-h-0 w-[68px] rounded-md py-0 pr-6 pl-2 text-[12px] [background-position:right_13px_center,right_8px_center]" value={sel.size} onChange={(e) => update({ size: Number(e.target.value) } as Partial<Drawing>)}>
              {DRAWING_TEXT_SIZES.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          ) : (
            <select aria-label="Grosimea" title="Grosimea" className="h-7 min-h-0 w-[68px] rounded-md py-0 pr-6 pl-2 text-[12px] [background-position:right_13px_center,right_8px_center]" value={sel.width} onChange={(e) => update({ width: Number(e.target.value) } as Partial<Drawing>)}>
              {widths.map((n) => (
                <option key={n} value={n}>
                  {n} px
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            className="grid h-7 w-7 place-items-center rounded text-muted transition-colors hover:bg-hover hover:text-bear"
            aria-label="Șterge desenul (Delete)"
            title="Șterge desenul (Delete)"
            onClick={() => {
              onChange(drawings.filter((d) => d.id !== sel.id));
              setSelected(null);
            }}
          >
            <Trash2 size={15} aria-hidden />
          </button>
        </div>
      )}
      {editing && editAt && (
        <input
          // eslint-disable-next-line jsx-a11y/no-autofocus -- the text is typed where it was clicked
          autoFocus
          aria-label="Textul desenului"
          maxLength={DRAWING_TEXT_MAX}
          value={editing.value}
          placeholder="Text"
          onChange={(e) => setEditing({ ...editing, value: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              saveText();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              setEditing(null);
            }
          }}
          onBlur={saveText}
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute z-20 min-w-[120px] rounded border border-dashed border-accent bg-transparent px-1 py-0 font-medium outline-none"
          style={{ left: editAt.x - 5, top: main.top + editAt.y - editing.size * 0.75, color: editing.color, fontSize: editing.size, height: editing.size * 1.5, width: Math.max(120, editing.value.length * editing.size * 0.62 + 24) }}
        />
      )}
    </>
  );
}

function ColorChoice({ value, onPick, label, fill = false }: { value: string; onPick: (c: string) => void; label: string; fill?: boolean }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const off = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      setOpen(false);
    };
    document.addEventListener('pointerdown', off, true);
    window.addEventListener('keydown', esc, true);
    return () => {
      document.removeEventListener('pointerdown', off, true);
      window.removeEventListener('keydown', esc, true);
    };
  }, [open]);
  // A fill keeps its transparency (20 %).
  const alpha = fill ? '33' : value.length === 9 ? value.slice(7) : '';
  return (
    <div ref={box} className="relative">
      <button type="button" aria-label={label} title={label} aria-expanded={open} className="grid h-7 w-7 place-items-center rounded transition-colors hover:bg-hover" onClick={() => setOpen((o) => !o)}>
        <span className="block h-4 w-4 rounded-sm border border-line-strong" style={{ background: value }} />
      </button>
      {open && (
        // FIX-DRAWBAR (the user: „sunt toate comprimate în același loc”): the popover sits in the 28 px wrapper of its button;
        // six flexible columns shrank to that width and the swatches overlapped. Fixed 20 px columns keep the 6 × 2 grid.
        <div className="absolute top-full left-0 z-30 mt-1 grid w-max grid-cols-[repeat(6,20px)] gap-1 rounded-md border border-line-strong bg-panel-2 p-1.5 shadow-pop">
          {DRAWING_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={c}
              title={c}
              className={clsx('h-5 w-5 rounded-sm border', value.slice(0, 7).toUpperCase() === c ? 'border-accent ring-1 ring-accent' : 'border-line-strong')}
              style={{ background: c }}
              onClick={() => {
                onPick(`${c}${alpha}`);
                setOpen(false);
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}
