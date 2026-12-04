// FD-VWAPIND (2 Dec 2026): the inputs of "[DE] VWAP", the premium indicator of the VWAP strategy (FD-VWAPSIG): the
// session's VWAP and its bands, the LONG / SHORT signals, their TAKE PROFIT / STOP LOSS / EXIT labels, the levels with
// their labels and the TP/SL table, built as Slingshot's (FD-STYLEUNIFY: every element its colour, width, style, size).
import { z } from 'zod';
import { PINE_BLUE, PINE_LINE_STYLES, PINE_RED, SIGNAL_SIZE_NAMES, type PineLineStyle } from './params.ts';

/** FD-DENAMES: "[DE]" for Dusty Enterprise. */
export const VWAP_IND_TITLE = '[DE] VWAP';
export const VWAP_IND_SHORT_TITLE = '[DE] VWAP';

/**
 * A label's states (the keys of their colour / size: `${side}${state}Color`, `${side}${state}Size`): a signal forming on
 * the candle not yet closed, a signal (active, or ended), a signal that hit its stop loss, and the labels of its end:
 * TAKE PROFIT, STOP LOSS, EXIT (back across VWAP, two candles the other way after the band, the session's end).
 */
export const VWAP_IND_STATES = ['Forming', '', 'Failed', 'Tp', 'Sl', 'Exit'] as const;
export type VwapIndState = (typeof VWAP_IND_STATES)[number];

/** The levels: the strategy's bands (stop loss at the opposite band, take profit at the band its way) or percents. */
export const VWAP_LEVEL_MODES = ['VWAP Bands', 'Percent'] as const;
export type VwapLevelMode = (typeof VWAP_LEVEL_MODES)[number];

const hex = z.string().regex(/^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/);
const size = z.enum(SIGNAL_SIZE_NAMES).default('Small');
const width = (d: number) => z.number().int().min(1).max(4).default(d);
const lineStyle = (d: PineLineStyle) => z.enum(PINE_LINE_STYLES).default(d);

/** TradingView's VWAP colours: the line, the bands, their fill (green at 95 % transparency). */
const TV_BLUE = '#2962FF';
const TV_GREEN = '#4CAF50';
const EXIT_GREY = '#B2B5BE';
const LONG = '#00FFAA';

const vwapIndObject = z.object({
  // Signals: at least one side stays on (as Slingshot's)
  showLong: z.boolean().default(true),
  showShort: z.boolean().default(true),
  /** FD-VWAPBOT „Doar în direcția zilei”: a LONG only above yesterday's close, a SHORT only below it. */
  dayTrend: z.boolean().default(false),
  longFormingColor: hex.default(LONG),
  longFormingSize: size,
  longColor: hex.default(LONG),
  longSize: size,
  longFailedColor: hex.default(PINE_RED),
  longFailedSize: size,
  longTpColor: hex.default(LONG),
  longTpSize: size,
  longSlColor: hex.default(PINE_RED),
  longSlSize: size,
  longExitColor: hex.default(EXIT_GREY),
  longExitSize: size,
  shortFormingColor: hex.default(PINE_BLUE),
  shortFormingSize: size,
  shortColor: hex.default(PINE_BLUE),
  shortSize: size,
  shortFailedColor: hex.default(PINE_RED),
  shortFailedSize: size,
  shortTpColor: hex.default(LONG),
  shortTpSize: size,
  shortSlColor: hex.default(PINE_RED),
  shortSlSize: size,
  shortExitColor: hex.default(EXIT_GREY),
  shortExitSize: size,
  // VWAP: the day's (stocks from the pre-market, 04:00 New York, FD-VWAPPRE; coins from 00:00 UTC), on hlc3; the bands at ± this many σ
  bandMult: z.number().min(0.1).max(10).default(1),
  vwapColor: hex.default(TV_BLUE),
  vwapWidth: width(1),
  vwapStyle: lineStyle('Solid'),
  showUpper: z.boolean().default(true),
  upperColor: hex.default(TV_GREEN),
  upperWidth: width(1),
  upperStyle: lineStyle('Solid'),
  showLower: z.boolean().default(true),
  lowerColor: hex.default(TV_GREEN),
  lowerWidth: width(1),
  lowerStyle: lineStyle('Solid'),
  showFill: z.boolean().default(true),
  fillColor: hex.default(`${TV_GREEN}0D`),
  // Take profit / stop loss (FD-VWAPBOT's options)
  levels: z.enum(VWAP_LEVEL_MODES).default('VWAP Bands'),
  slPct: z.number().min(0.1).max(50).default(1),
  tpPct: z.number().min(0.1).max(500).default(2),
  /** „Ieșire după bandă”: no take profit; after the price reached the band, out at two candles the other way. */
  afterBand: z.boolean().default(false),
  showLines: z.boolean().default(true),
  /** The TAKE PROFIT / STOP LOSS / EXIT labels on the candles and the levels' price labels (off: LONG / SHORT only). */
  showLabels: z.boolean().default(true),
  showTable: z.boolean().default(true),
  /** An ended signal's levels and their labels go (its TAKE PROFIT / STOP LOSS / EXIT label stays). */
  hideOnExit: z.boolean().default(true),
  /** Bars the levels of an active signal reach past the last candle. */
  levelExtend: z.number().int().min(0).max(500).default(10),
  longTpLineColor: hex.default(LONG),
  longTpLineWidth: width(2),
  longTpLineStyle: lineStyle('Dashed'),
  longTpLabelSize: size,
  longSlLineColor: hex.default(PINE_RED),
  longSlLineWidth: width(2),
  longSlLineStyle: lineStyle('Dashed'),
  longSlLabelSize: size,
  shortTpLineColor: hex.default(LONG),
  shortTpLineWidth: width(2),
  shortTpLineStyle: lineStyle('Dashed'),
  shortTpLabelSize: size,
  shortSlLineColor: hex.default(PINE_RED),
  shortSlLineWidth: width(2),
  shortSlLineStyle: lineStyle('Dashed'),
  shortSlLabelSize: size,
});

// FIX-VWAPSIDES: Long Signals and Short Signals may both be off (only the VWAP and its bands then). The rule "at least
// one" was Slingshot's (its Pine script stops with an error); this indicator has no original to follow.
export const vwapIndParamsSchema = vwapIndObject;

export type VwapIndParams = z.infer<typeof vwapIndParamsSchema>;

export const DEFAULT_VWAP_IND_PARAMS: VwapIndParams = vwapIndParamsSchema.parse({});
