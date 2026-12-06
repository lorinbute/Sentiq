// FD-VWAPIND (2 Dec 2026): the inputs of "[DE] VWAP", the premium indicator of the VWAP strategy: the session's VWAP and
// its bands, the LONG / SHORT signals, their TAKE PROFIT / STOP LOSS / EXIT labels, the levels with their labels and the
// TP/SL table, built as Slingshot's (FD-STYLEUNIFY: every element its colour, width, style, size). FD-VWAPEMA (5 Dec
// 2026): the strategy is the 9 EMA crossing VWAP after the turn off the day's low (its rules, its filters, its exits),
// with the 9 EMA, the risk / reward zones and the measured move drawn; the bands are drawn only. FD-VWAP235 (5 Dec 2026,
// the user's answers): no time windows (23/5 trading), VWAP's slope a filter, „no progress” after 10 minutes (FIX-NOSTALL:
// removed), the zones as the video's (no text, no measured move by default). FD-VWAPCARD (5 Dec 2026, the user: „scoate tabelul complet”): no
// TP/SL table (a setting saved with `showTable` is read without it). FD-LOCALLOW (5 Dec 2026): the local low (the user:
// „nu mai există un minim al zilei”), and no entry below the fees. FD-VWAPHUG (5 Dec 2026): the EMA hugging VWAP keeps
// the low; the signal at the close the EMA touches VWAP on. FD-VWAPONE (6 Dec 2026): one trade at a time; the EMA back at
// VWAP ends it.
import { z } from 'zod';
import { PINE_BLUE, PINE_LINE_STYLES, PINE_RED, SIGNAL_SIZE_NAMES, type PineLineStyle } from './params.ts';

/** FD-DENAMES: "[DE]" for Dusty Enterprise. */
export const VWAP_IND_TITLE = '[DE] VWAP';
export const VWAP_IND_SHORT_TITLE = '[DE] VWAP';

/**
 * A label's states (the keys of their colour / size: `${side}${state}Color`, `${side}${state}Size`): a signal forming on
 * the candle not yet closed (a cross at its close), a signal (active, or ended), a signal that hit its stop loss, and the
 * labels of its end: TAKE PROFIT, STOP LOSS, EXIT (back across VWAP, the session's end).
 */
export const VWAP_IND_STATES = ['Forming', '', 'Failed', 'Tp', 'Sl', 'Exit'] as const;
export type VwapIndState = (typeof VWAP_IND_STATES)[number];

const hex = z.string().regex(/^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/);
const size = z.enum(SIGNAL_SIZE_NAMES).default('Small');
const width = (d: number) => z.number().int().min(1).max(4).default(d);
const lineStyle = (d: PineLineStyle) => z.enum(PINE_LINE_STYLES).default(d);

/** TradingView's VWAP colours: the line, the bands, their fill (green at 95 % transparency). */
const TV_BLUE = '#2962FF';
const TV_GREEN = '#4CAF50';
const EXIT_GREY = '#B2B5BE';
const LONG = '#00FFAA';
/** TradingView's orange (#FF9800): the 9 EMA apart from VWAP's blue. */
const EMA_ORANGE = '#FF9800';

const vwapIndObject = z.object({
  // Signals: each side may be off (FIX-VWAPSIDES)
  showLong: z.boolean().default(true),
  showShort: z.boolean().default(true),
  // FD-VWAPEMA, the strategy: the EMA's length (the video's 9), the flat EMA, VWAP's slope, the exits. FD-VWAP235: no time
  // windows (the user: „elimini ferestrele”; a setting saved with them is read without them).
  emaLength: z.number().int().min(2).max(200).default(9),
  /** „If after the turn, but before I get my entry, that 9 EMA goes completely flat, I don't take it.” */
  flatFilter: z.boolean().default(true),
  /** Flat: this many candles in a row … */
  flatBars: z.number().int().min(1).max(50).default(3),
  /** … each with the EMA moved at most this percent of the price from the candle before. */
  flatPct: z.number().min(0.0001).max(5).default(0.01),
  /**
   * FD-VWAP235, the video: „Fast line crossing down through a flat to rising VWAP, you're short” (the user: a condition;
   * a LONG's mirror: a flat to falling VWAP). VWAP against the side (a LONG's rising) on the closed candles before the
   * cross: no entry.
   */
  vwapSlopeFilter: z.boolean().default(true),
  /** VWAP's slope over this many candles … */
  vwapSlopeBars: z.number().int().min(1).max(50).default(3),
  /** … flat while it moved on average at most this percent of the price a candle. */
  vwapSlopePct: z.number().min(0.0001).max(5).default(0.01),
  /**
   * FD-LOCALLOW (the user: „dacă minimul este de așa natură încât să ne permită profit, intrăm. Dacă nu, nu intrăm”): a
   * target (the unit, as a percent of the entry) at most the round trip's fees: no entry.
   */
  feeFilter: z.boolean().default(true),
  /** The round trip's fees, a percent of the price: eToro's 0.15 % a side (FD-ETOROFEES). */
  feePct: z.number().min(0).max(5).default(0.3),
  /**
   * FD-VWAPNEAR (the user: „EMA este plat. Stă prea mult aproape de VWAP … Hugging the VWAP nu dă schimbări radicale”):
   * the EMA within `nearPct` % of the close from VWAP on each of the `nearBars` closed candles before the cross, in its
   * session: no entry.
   */
  nearFilter: z.boolean().default(true),
  nearBars: z.number().int().min(1).max(500).default(30),
  nearPct: z.number().min(0.0001).max(5).default(0.15),
  /**
   * FD-VWAPHUG (the user: „EMA-ul practic a îmbrățișat bara VWAP-ului … mi se pare normal să intrăm din nou în long și să
   * ținem cont de minimul anterior”): the EMA within this percent of the price from VWAP hugs it. 0: off.
   */
  hugPct: z.number().min(0).max(5).default(0.05),
  /**
   * FD-VWAPHUG (the user: „Marcarea se face pe lumânarea pe care EMA traversează VWAP-ul”): the EMA within this percent of
   * the close under VWAP (a SHORT's: above) touches it: the signal, at that close.
   */
  touchPct: z.number().min(0).max(5).default(0.01),
  /**
   * FD-VWAPONE (the user: „În momentul în care atinge VWAP-ul, trebuia să se închidă trade-ul”; the EMA's touch): a trade
   * ends at the close the EMA touches VWAP back: from more than `touchPct` % of the close past VWAP its way to at most
   * that, or more than that across it.
   */
  emaExit: z.boolean().default(true),
  // FIX-NOSTALL: no „Exit Without Progress”: the video's „hangs around that cross for like 10 to 15 minutes … lack of
  // commitment” is the trader's trust in a setup, not an exit (the user: „nicăieri nu spune treaba asta”).
  /**
   * FIX-NOSTALL: always false, whatever was saved; nothing here reads it. The iPhone / iPad builds from before the fix
   * still have the exit in their own chart engine (from the app's bundle), on unless the settings say otherwise: the
   * settings and templates they read from the server say it is off, so the installed app draws as the site without a
   * new build. `stallMin` is read without it.
   */
  stallExit: z.literal(false).default(false).catch(false),
  /** „Once price crosses back above VWAP, I want it to hold above”: a close back across VWAP ends it (off: the stop is below VWAP). */
  vwapExit: z.boolean().default(false),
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
  // VWAP: the day's (stocks' 23/5 day from 20:00 New York the evening before, FD-VWAP235; coins from 00:00 UTC), on hlc3; the bands at ± this many σ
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
  /** FD-VWAPEMA: the 9 EMA, the line whose cross is the signal. */
  showEma: z.boolean().default(true),
  emaColor: hex.default(EMA_ORANGE),
  emaWidth: width(1),
  emaStyle: lineStyle('Solid'),
  // Take profit / stop loss
  showLines: z.boolean().default(true),
  /** The TAKE PROFIT / STOP LOSS / EXIT labels on the candles and the levels' price labels (off: LONG / SHORT only). */
  showLabels: z.boolean().default(true),
  /** An ended signal's levels and their labels go (its TAKE PROFIT / STOP LOSS / EXIT label stays). */
  hideOnExit: z.boolean().default(true),
  /** Bars the levels (TP / SL lines) of an active signal reach past the last candle (FIX-VWAPZONE: not its zones, which end there). */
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
  /** FD-VWAPEMA: each signal's reward (entry → take profit) and risk (entry → stop loss) zones, as TradingView's position tools. */
  showZones: z.boolean().default(true),
  rewardColor: hex.default('#08998133'),
  riskColor: hex.default('#F2364533'),
  /** FD-VWAP235: off, as the video's zones (the user's screenshot: the zones without text). */
  showZoneText: z.boolean().default(false),
  zoneTextSize: size,
  /** FD-VWAPEMA: the measured move: FD-LOCALLOW the local low (a SHORT: high) the unit counts from, to the entry. FD-VWAP235: off, as the video's. */
  showMove: z.boolean().default(false),
  moveColor: hex.default(EXIT_GREY),
  moveWidth: width(1),
  moveStyle: lineStyle('Dotted'),
});

// FIX-VWAPSIDES: Long Signals and Short Signals may both be off (only the VWAP and its bands then). The rule "at least
// one" was Slingshot's (its Pine script stops with an error); this indicator has no original to follow.
export const vwapIndParamsSchema = vwapIndObject;

export type VwapIndParams = z.infer<typeof vwapIndParamsSchema>;

export const DEFAULT_VWAP_IND_PARAMS: VwapIndParams = vwapIndParamsSchema.parse({});
