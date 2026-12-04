// FD-TVLAYOUT §3: the drawings on a chart's symbol (trend lines, brush and highlighter strokes, ellipses, texts), kept
// per user and symbol on the server, seen on every timeframe. A point is a moment (UTC ms) and a price, so it stays put
// whatever the timeframe, and may lie right of the last candle (the future).
import { z } from 'zod';

/** `#RRGGBB` or `#RRGGBBAA`. */
const hex = z.string().regex(/^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/);
const id = z.string().regex(/^[a-z0-9]{6,24}$/);
const point = z.object({ t: z.number().finite(), p: z.number().finite() }).strict();

export const DRAWING_KINDS = ['trend', 'brush', 'highlight', 'ellipse', 'text'] as const;
export type DrawingKind = (typeof DRAWING_KINDS)[number];

/** At most this many drawings on a symbol, points in one stroke, points on a symbol, characters in a text, symbols. */
export const DRAWINGS_MAX = 200;
export const STROKE_POINTS_MAX = 2000;
export const SYMBOL_POINTS_MAX = 20_000;
export const DRAWING_TEXT_MAX = 500;
export const DRAWING_SYMBOLS_MAX = 300;
export const DRAWING_TEXT_SIZES = [10, 12, 14, 16, 20, 24, 28, 32, 40] as const;

const textSize = z.number().refine((n) => (DRAWING_TEXT_SIZES as readonly number[]).includes(n), 'mărime de text necunoscută');

export const drawingSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('trend'), id, color: hex, width: z.number().int().min(1).max(4), points: z.array(point).length(2) }).strict(),
  z.object({ kind: z.literal('brush'), id, color: hex, width: z.number().int().min(1).max(8), points: z.array(point).min(2).max(STROKE_POINTS_MAX) }).strict(),
  z.object({ kind: z.literal('highlight'), id, color: hex, width: z.number().int().min(4).max(40), points: z.array(point).min(2).max(STROKE_POINTS_MAX) }).strict(),
  z.object({ kind: z.literal('ellipse'), id, color: hex, width: z.number().int().min(1).max(4), fill: hex, points: z.array(point).length(2) }).strict(),
  z.object({ kind: z.literal('text'), id, color: hex, size: textSize, text: z.string().trim().min(1).max(DRAWING_TEXT_MAX), points: z.array(point).length(1) }).strict(),
]);
export type Drawing = z.infer<typeof drawingSchema>;
export type DrawingPoint = z.infer<typeof point>;

export const drawingsSchema = z
  .array(drawingSchema)
  .max(DRAWINGS_MAX, `cel mult ${DRAWINGS_MAX} de desene pe un simbol`)
  .refine((list) => new Set(list.map((d) => d.id)).size === list.length, 'două desene cu același id')
  .refine((list) => list.reduce((n, d) => n + d.points.length, 0) <= SYMBOL_POINTS_MAX, `cel mult ${SYMBOL_POINTS_MAX} de puncte pe un simbol`);

/** TradingView's defaults: a blue 2 px trend line, a blue 2 px brush, a yellow 40 % highlighter, a blue ellipse, white text. */
export const DRAWING_DEFAULTS = {
  trend: { color: '#2962FF', width: 2 },
  brush: { color: '#2962FF', width: 2 },
  highlight: { color: '#FFEB3B66', width: 16 },
  ellipse: { color: '#9C27B0', width: 2, fill: '#9C27B033' },
  text: { color: '#D1D4DC', size: 14 },
} as const;

/** The colours of a drawing's bar (TradingView's palette's first row and a few of its strong ones). */
export const DRAWING_COLORS = ['#2962FF', '#F23645', '#089981', '#FF9800', '#FFEB3B', '#9C27B0', '#00BCD4', '#E91E63', '#D1D4DC', '#787B86', '#FFFFFF', '#000000'] as const;
