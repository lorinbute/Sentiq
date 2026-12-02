// The market's score for a Slingshot bot (FD-BOT §6, FD-BOTDIR): five parts, each a lean a in −1 (down) … +1 (up),
// weighed; 50 is neutral, high favours longs, low shorts. Each side has its threshold. FD-VWAPBOT: a VWAP bot's fifth
// part is VWAP's slope in place of Slingshot's structure (its weights say which).
import { VWAP_WEIGHT_KEYS, WEIGHT_KEYS, type BotSide, type PremiumConfig, type ScoreKey, type ScorePart, type VwapWeightKey, type WeightKey } from '../../shared/bot.ts';
import type { Confidence } from '../sentiment/daily-index.ts';

export interface ScoreInputs {
  /** Today's index, all categories. */
  day: { index: number; confidence: Confidence } | null;
  /** Today's index of the area (Crypto or Acțiuni), how many news it rests on and whether the market's reaction is in it. */
  area: { index: number; count: number; market?: boolean } | null;
  /** The mean of the last 7 days' index. */
  general: number | null;
  /** The index of the news about the symbol in the last 24 h. */
  symbol: { index: number; confidence: Confidence; count: number } | null;
  /** The last break of the market structure (no R:R: Slingshot's levels are taken as they are, FD-BOTSLRR). */
  slingshot?: { structure: 'up' | 'down' | 'none' };
  /** FD-VWAPBOT: VWAP against 10 candles before (Brian Shannon: a rising VWAP, buyers in control). */
  vwap?: { slope: 'up' | 'down' | 'none' };
}

/** A bot's weights: Slingshot's parts or VWAP's. */
export type ScoreWeights = Record<WeightKey, number> | Record<VwapWeightKey, number>;
const keysOf = (w: ScoreWeights): readonly ScoreKey[] => ('vwap' in w ? VWAP_WEIGHT_KEYS : WEIGHT_KEYS);
const weightOf = (w: ScoreWeights, k: ScoreKey): number => (w as Record<string, number>)[k] ?? 0;
/** The parts read from the chart (Slingshot's structure, VWAP's slope): they weigh `STRUCTURE` beside the sentiment. */
const technical = (k: ScoreKey) => k === 'slingshot' || k === 'vwap';

const CONFIDENCE: Record<Confidence, number> = { high: 1, medium: 0.75, low: 0.5 };
const clamp = (v: number, lo = -1, hi = 1) => Math.min(hi, Math.max(lo, v));
/** How sure the area's index is, by its news: ≥ 10 → 1, 3–9 → 0.75, 1–2 → 0.5. */
export const areaConfidence = (count: number): number => (count >= 10 ? 1 : count >= 3 ? 0.75 : 0.5);

/** The words of an index (as the app's: ≥ 60 positive, < 40 negative). */
export const indexWord = (v: number): string => (v >= 60 ? 'pozitiv' : v < 40 ? 'negativ' : 'neutru');

/** Rounded as shown, so a refusal never reads "61 e peste 61". */
const round1 = (v: number) => Math.round(v * 10) / 10;
/** What the structure weighs beside the sentiment (it weighed as much beside the R:R, the R:R gone: FD-BOTSLRR). */
const STRUCTURE = 0.4;

/** The same for either side: what the market says, not whether it agrees with a trade (FD-BOTDIR). */
export function marketScore(x: ScoreInputs, weights: ScoreWeights): { score: number; parts: ScorePart[] } {
  const lean = (index: number) => (index - 50) / 50;
  const st = x.slingshot?.structure ?? 'none';
  const ms = st === 'up' ? 1 : st === 'down' ? -1 : 0;
  const sl = x.vwap?.slope ?? 'none';
  const vs = sl === 'up' ? 1 : sl === 'down' ? -1 : 0;
  const parts: Record<ScoreKey, Omit<ScorePart, 'key' | 'weight'> | null> = {
    day: x.day ? { value: x.day.index, a: clamp(lean(x.day.index) * CONFIDENCE[x.day.confidence]), note: `${indexWord(x.day.index)}, încredere ${x.day.confidence === 'high' ? 'mare' : x.day.confidence === 'medium' ? 'medie' : 'mică'}` } : null,
    // FIX-MARKETFIRST, FIX-NEWSSHRINK: an area with the market's reaction in it is as sure as the market is, whatever its
    // news (a count of news says how sure its news are, never the price); without it, by its news.
    area:
      x.area && (x.area.count > 0 || x.area.market)
        ? {
            value: x.area.index,
            a: clamp(lean(x.area.index) * (x.area.market ? 1 : areaConfidence(x.area.count))),
            note:
              x.area.count === 0
                ? `${indexWord(x.area.index)}, ${x.area.market ? 'din reacția pieței' : 'ca ieri, încă nicio știre azi'}`
                : `${indexWord(x.area.index)}, ${x.area.count} ${x.area.count === 1 ? 'știre' : 'știri'}${x.area.market ? ' și reacția pieței' : ''}`,
          }
        : null,
    general: x.general !== null ? { value: x.general, a: clamp(lean(x.general)), note: `media pe 7 zile, ${indexWord(x.general)}` } : null,
    symbol: x.symbol && x.symbol.count > 0 ? { value: x.symbol.index, a: clamp(lean(x.symbol.index) * CONFIDENCE[x.symbol.confidence]), note: `${indexWord(x.symbol.index)}, ${x.symbol.count} ${x.symbol.count === 1 ? 'știre' : 'știri'} în 24 h` } : null,
    slingshot: {
      value: ms,
      a: STRUCTURE * ms,
      note: st === 'up' ? 'ultima rupere în sus' : st === 'down' ? 'ultima rupere în jos' : 'fără rupere de structură',
    },
    vwap: {
      value: vs,
      a: STRUCTURE * vs,
      note: sl === 'up' ? 'VWAP-ul urcă (față de acum 10 lumânări)' : sl === 'down' ? 'VWAP-ul coboară (față de acum 10 lumânări)' : 'VWAP-ul e plat sau sesiunea abia a început',
    },
  };
  let sum = 0;
  let total = 0;
  const out: ScorePart[] = [];
  for (const key of keysOf(weights)) {
    const p = parts[key];
    const weight = weightOf(weights, key);
    if (!p) {
      out.push({ key, value: null, a: 0, weight, note: 'fără date' });
      continue;
    }
    out.push({ key, ...p, weight });
    sum += weight * p.a;
    total += weight;
  }
  return { score: round1(total > 0 ? 50 + (50 * sum) / total : 50), parts: out };
}

/** The side's threshold: a long enters from it up, a short from it down. */
export const limitOf = (side: BotSide, cfg: Pick<PremiumConfig, 'longMin' | 'shortMax'>): number => (side === 'long' ? cfg.longMin : cfg.shortMax);

/** The shown score within the side's threshold, the threshold itself included. */
export const passes = (side: BotSide, score: number, cfg: Pick<PremiumConfig, 'longMin' | 'shortMax'>): boolean => (side === 'long' ? score >= cfg.longMin : score <= cfg.shortMax);

/** How much the market favours the side: two signals on one bar are tried in this order. */
export const favoured = (side: BotSide, score: number): number => (side === 'long' ? score : 100 - score);

/**
 * The highest score the weights allow, every part at its end (an index at 100 with full confidence, the structure up);
 * the lowest is 100 minus it. A part with no data never raises it.
 */
export function scoreReach(weights: ScoreWeights): number {
  const keys = keysOf(weights);
  const total = keys.reduce((a, k) => a + weightOf(weights, k), 0);
  if (total <= 0) return 50;
  const top = keys.reduce((a, k) => a + weightOf(weights, k) * (technical(k) ? STRUCTURE : 1), 0);
  return round1(50 + (50 * top) / total);
}
