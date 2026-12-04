// FD-TVLAYOUT §3: the drawings on the price pane (trend lines, brush and highlighter strokes, ellipses, texts), the one
// being drawn, the selected one's handles and the measure's box. A series primitive: the library asks it to draw on
// every frame, after the view moved, so the drawings follow the scroll and the zoom.
import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import type { IChartApi, IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, Logical, PrimitiveHoveredItem, SeriesAttachedParameter, SeriesType, Time } from 'lightweight-charts';
import type { Drawing, DrawingPoint } from '../../shared/drawings.ts';
import { HANDLE_R, hitDrawings, measureLines, timeToLogical, type DrawingHit, type ScreenDrawing, type XY } from './drawings.ts';

const TEXT_FONT = '"Geist Variable", system-ui, sans-serif';
const MEASURE_UP = { fill: 'rgba(41, 98, 255, 0.18)', line: '#2962FF' };
const MEASURE_DOWN = { fill: 'rgba(242, 54, 69, 0.18)', line: '#F23645' };

export interface MeasureState {
  a: DrawingPoint;
  b: DrawingPoint;
}

interface Frame {
  items: ScreenDrawing[];
  selected: string | null;
  measure: { a: XY; b: XY; up: boolean; lines: [string, string] } | null;
}

let measureCtx: CanvasRenderingContext2D | null = null;
/** A text's size in CSS px (measured off screen). */
function textBox(text: string, size: number): { w: number; h: number } {
  measureCtx ??= document.createElement('canvas').getContext('2d');
  const rows = text.split('\n');
  if (!measureCtx) return { w: size * 0.6 * Math.max(...rows.map((r) => r.length)), h: rows.length * size * 1.25 };
  measureCtx.font = `500 ${size}px ${TEXT_FONT}`;
  return { w: Math.max(...rows.map((r) => measureCtx!.measureText(r).width)), h: rows.length * size * 1.25 };
}

class DrawingsRenderer implements IPrimitivePaneRenderer {
  private readonly f: Frame;
  constructor(f: Frame) {
    this.f = f;
  }
  draw(target: CanvasRenderingTarget2D): void {
    target.useMediaCoordinateSpace(({ context: ctx }) => {
      for (const s of this.f.items) {
        const d = s.d;
        const pts = s.pts;
        ctx.save();
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        if (d.kind === 'trend' || d.kind === 'brush' || d.kind === 'highlight') {
          ctx.strokeStyle = d.color;
          ctx.lineWidth = d.width;
          ctx.beginPath();
          let started = false;
          for (const q of pts) {
            if (!q) continue;
            if (!started) ctx.moveTo(q.x, q.y);
            else ctx.lineTo(q.x, q.y);
            started = true;
          }
          // A single click of the brush: a dot.
          if (pts.length === 1 && pts[0]) ctx.lineTo(pts[0].x + 0.01, pts[0].y);
          ctx.stroke();
        } else if (d.kind === 'ellipse') {
          const [a, b] = pts;
          if (a && b) {
            ctx.beginPath();
            ctx.ellipse((a.x + b.x) / 2, (a.y + b.y) / 2, Math.max(Math.abs(b.x - a.x) / 2, 0.5), Math.max(Math.abs(b.y - a.y) / 2, 0.5), 0, 0, Math.PI * 2);
            ctx.fillStyle = d.fill;
            ctx.fill();
            ctx.strokeStyle = d.color;
            ctx.lineWidth = d.width;
            ctx.stroke();
          }
        } else if (d.kind === 'text' && s.box) {
          ctx.font = `500 ${d.size}px ${TEXT_FONT}`;
          ctx.fillStyle = d.color;
          ctx.textBaseline = 'middle';
          d.text.split('\n').forEach((row, i) => ctx.fillText(row, s.box!.x, s.box!.y + d.size * 1.25 * (i + 0.5)));
        }
        if (d.id === this.f.selected) {
          ctx.setLineDash([]);
          if (d.kind === 'text' && s.box) {
            // The selected text: a thin frame around it.
            ctx.strokeStyle = '#2962FF';
            ctx.lineWidth = 1;
            ctx.strokeRect(s.box.x - 3, s.box.y - 2, s.box.w + 6, s.box.h + 4);
          } else if (d.kind === 'brush' || d.kind === 'highlight') {
            // A stroke has no handles: its ends marked.
            for (const q of [pts[0], pts.at(-1)]) if (q) handle(ctx, q);
          } else {
            for (const q of pts) if (q) handle(ctx, q);
          }
        }
        ctx.restore();
      }
      const m = this.f.measure;
      if (m) {
        const c = m.up ? MEASURE_UP : MEASURE_DOWN;
        const x = Math.min(m.a.x, m.b.x);
        const y = Math.min(m.a.y, m.b.y);
        const w = Math.abs(m.b.x - m.a.x);
        const h = Math.abs(m.b.y - m.a.y);
        ctx.save();
        ctx.fillStyle = c.fill;
        ctx.fillRect(x, y, w, h);
        // The arrows of TradingView's measure: one across, one up or down, from the first point.
        ctx.strokeStyle = c.line;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(m.a.x, (m.a.y + m.b.y) / 2);
        ctx.lineTo(m.b.x, (m.a.y + m.b.y) / 2);
        ctx.moveTo((m.a.x + m.b.x) / 2, m.a.y);
        ctx.lineTo((m.a.x + m.b.x) / 2, m.b.y);
        ctx.stroke();
        // The box with the numbers, under the area (above it when it goes down).
        ctx.font = `500 12px ${TEXT_FONT}`;
        const tw = Math.max(ctx.measureText(m.lines[0]).width, ctx.measureText(m.lines[1]).width) + 16;
        const th = 40;
        const bx = (m.a.x + m.b.x) / 2 - tw / 2;
        const by = m.up ? y - th - 6 : y + h + 6;
        ctx.fillStyle = c.line;
        roundRect(ctx, bx, by, tw, th, 4);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(m.lines[0], bx + tw / 2, by + 12);
        ctx.fillText(m.lines[1], bx + tw / 2, by + 28);
        ctx.restore();
      }
    });
  }
}

function handle(ctx: CanvasRenderingContext2D, q: XY): void {
  ctx.beginPath();
  ctx.arc(q.x, q.y, HANDLE_R, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = '#2962FF';
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

class DrawingsView implements IPrimitivePaneView {
  private readonly source: DrawingsLayer;
  private frame: Frame = { items: [], selected: null, measure: null };
  constructor(source: DrawingsLayer) {
    this.source = source;
  }
  zOrder() {
    return 'top' as const;
  }
  update(): void {
    this.frame = this.source.frame();
  }
  renderer(): IPrimitivePaneRenderer {
    return new DrawingsRenderer(this.frame);
  }
}

/** The drawings of the chart's symbol, kept in sync with React (`setData`). */
export class DrawingsLayer implements ISeriesPrimitive<Time> {
  attachedTo: { chart: IChartApi; series: ISeriesApi<SeriesType>; requestUpdate: () => void } | null = null;
  private drawings: readonly Drawing[] = [];
  /** The drawing being drawn (shown over the others) or moved (in place of its saved one). */
  private draft: Drawing | null = null;
  private selected: string | null = null;
  private measure: MeasureState | null = null;
  private times: readonly number[] = [];
  private tfMs = 60_000;
  private precision = 2;
  /** The last frame's drawings on screen, for the pointer. */
  private shown: ScreenDrawing[] = [];
  private readonly views = [new DrawingsView(this)];

  attached(p: SeriesAttachedParameter<Time>): void {
    this.attachedTo = { chart: p.chart as IChartApi, series: p.series as ISeriesApi<SeriesType>, requestUpdate: p.requestUpdate };
  }
  detached(): void {
    this.attachedTo = null;
  }
  setData(drawings: readonly Drawing[], selected: string | null): void {
    this.drawings = drawings;
    this.selected = selected;
    this.attachedTo?.requestUpdate();
  }
  setCandles(times: readonly number[], tfMs: number, precision: number): void {
    this.times = times;
    this.tfMs = tfMs;
    this.precision = precision;
    this.attachedTo?.requestUpdate();
  }
  setDraft(d: Drawing | null): void {
    this.draft = d;
    this.attachedTo?.requestUpdate();
  }
  setMeasure(m: MeasureState | null): void {
    this.measure = m;
    this.attachedTo?.requestUpdate();
  }
  getMeasure(): MeasureState | null {
    return this.measure;
  }

  /** A point on screen (CSS px in the price pane), or null while the chart has no data. */
  toXY(q: DrawingPoint): XY | null {
    const a = this.attachedTo;
    if (!a || !this.times.length) return null;
    const x = a.chart.timeScale().logicalToCoordinate(timeToLogical(q.t, this.times, this.tfMs) as Logical);
    const y = a.series.priceToCoordinate(q.p);
    return x === null || y === null ? null : { x, y };
  }

  private screen(d: Drawing): ScreenDrawing {
    const pts = d.points.map((q) => this.toXY(q));
    if (d.kind === 'text') {
      const at = pts[0];
      const { w, h } = textBox(d.text, d.size);
      return { d, pts, box: at ? { x: at.x, y: at.y - h / 2, w, h } : undefined };
    }
    return { d, pts };
  }

  frame(): Frame {
    const list = this.draft ? [...this.drawings.filter((d) => d.id !== this.draft!.id), this.draft] : this.drawings;
    // The selected one last: drawn over the others.
    const ordered = this.selected ? [...list.filter((d) => d.id !== this.selected), ...list.filter((d) => d.id === this.selected)] : list;
    this.shown = ordered.map((d) => this.screen(d));
    let measure: Frame['measure'] = null;
    const m = this.measure;
    if (m) {
      const a = this.toXY(m.a);
      const b = this.toXY(m.b);
      if (a && b) {
        const bars = timeToLogical(m.b.t, this.times, this.tfMs) - timeToLogical(m.a.t, this.times, this.tfMs);
        measure = { a, b, up: m.b.p >= m.a.p, lines: measureLines(m.a, m.b, bars, this.precision) };
      }
    }
    return { items: this.shown, selected: this.selected, measure };
  }

  /** What the pointer is on (CSS px in the price pane). */
  hit(p: XY, tol: number): DrawingHit | null {
    return hitDrawings(this.shown, p, tol, this.selected);
  }

  /** A drawing's box on screen (for its bar): null when it is off the pane. */
  boxOf(id: string): { left: number; top: number; right: number; bottom: number } | null {
    const s = this.shown.find((x) => x.d.id === id);
    if (!s) return null;
    if (s.box) return { left: s.box.x, top: s.box.y, right: s.box.x + s.box.w, bottom: s.box.y + s.box.h };
    const pts = s.pts.filter((q): q is XY => q !== null);
    if (!pts.length) return null;
    const pad = s.d.kind === 'highlight' || s.d.kind === 'brush' ? s.d.width / 2 : 0;
    return { left: Math.min(...pts.map((q) => q.x)) - pad, top: Math.min(...pts.map((q) => q.y)) - pad, right: Math.max(...pts.map((q) => q.x)) + pad, bottom: Math.max(...pts.map((q) => q.y)) + pad };
  }

  updateAllViews(): void {
    for (const v of this.views) v.update();
  }
  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }
  hitTest(x: number, y: number): PrimitiveHoveredItem | null {
    const h = this.hit({ x, y }, 6);
    if (!h) return null;
    return { externalId: `drawing:${h.id}`, cursorStyle: h.part === 'point' ? 'grab' : 'move', zOrder: 'top', distance: 0, hitTestPriority: 2, itemType: 'primitive' };
  }
}
