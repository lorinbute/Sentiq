// "Sentiment of the day" (TD §6.4). Pure: the same input always gives the same index.
import type { SourceCategory } from '../news/sources.ts';
import { cryptoAt, MARKET_RULES, marketAt, type MarketPoint, type MarketTape } from './market-move.ts';

export interface IndexItem {
  id: string;
  title: string;
  url: string | null;
  sourceId: string;
  sourceName: string;
  sourceWeight: number;
  category: SourceCategory;
  publishedAt: number;
  relevance: number;
  impact: number;
  flags: string[];
  clusterId: string;
  /** null = not scored yet (pending). */
  sentiment: number | null;
}

export interface IndexParams {
  halfLifeH: number;
  shrinkK: number;
  gamma: number;
  sourceCap: number;
  clusterBoost: number;
}

export const DEFAULT_INDEX_PARAMS: IndexParams = { halfLifeH: 8, shrinkK: 4, gamma: 1.6, sourceCap: 0.25, clusterBoost: 0.5 };

export type Confidence = 'low' | 'medium' | 'high';

export interface Driver {
  id: string;
  title: string;
  url: string | null;
  source: string;
  sentiment: number;
  contribution: number;
  publishedAt: number;
  /** For the topic icon (FD-ICONS). Snapshots saved before 12 Oct 2026 lack these two fields. */
  category?: SourceCategory;
  /** Coins the item is about; filled in by DailySentimentService (the pure index has no coin data). */
  coins?: string[];
  /** FD-NEWSKIND, as served to one user (never stored): the symbols of `coins` that are companies'. */
  stocks?: string[];
  /** FD-SCOREWHY: what gave the item its score, for today's drivers as served (never stored). */
  why?: ScoreWhy;
  /** FD-WHYPLAIN, as served: the index without this item (unrounded), and how much it moved it. */
  without?: number;
  effect?: number;
  /** FD-WHYPLAIN, as served: why it weighs what it weighs. */
  weighs?: { relevance: number; impact: number; sourceWeight: number; spec: number; theme: number; flags: string[]; decay: number; clusterN: number; cap: number; share: number };
}

/** "De ce acest scor?" (FD-SCOREWHY): the engine and its details, and what weighs the item, as the News page shows them. */
export interface ScoreWhy {
  engine: string;
  /** The local engine's details (model score, rules); null for an AI's score. */
  meta: unknown;
  relevance: number;
  /** The importance the index used: the AI's where it gave one, else the keywords'. */
  impact: number;
  impactSource: 'ai' | 'rules';
  ruleImpact: number;
  /** The AI's reason for the score, in Romanian (FD-WHYPLAIN §3); null for a local score or one given before. */
  reason?: string | null;
}

export interface SubIndex {
  index: number;
  raw: number;
  weight: number;
  /** Its news. */
  count: number;
  /** FIX-MARKETFIRST: the market's reaction is in it (also before the part's first news of the day). */
  market?: boolean;
  /**
   * FIX-CARRY: its news pulled towards the day before's (raw scale, before tanh), where the next day's news start; the
   * news' alone, never the market's reaction (the price carries its own shadow).
   */
  carry?: number;
  /** FIX-CARRY: the value (0–100) its news started the day from, the day before's; absent without a day before. */
  prior?: number;
}

/**
 * FIX-CARRY (the user: „nu există macro scor”, after „ziua de astăzi trăiește în umbra zilei de ieri” and „nu contează
 * dacă avem știri sau nu”): where each news side starts the day, the day before's `carry` (raw scale); absent: neutral.
 */
export interface IndexPrior {
  day?: number;
  parts: Partial<Record<SourceCategory, number>>;
}

/**
 * FD-MARKETMOVE: a market's reaction as it entered the index: one more item of its part (stocks: the S&P 500 and the
 * Nasdaq 100; crypto: the user's watch-list coins or BTC and ETH, FIX-CRYPTOMOVE), weighing `share` of it (at least as much as `shrinkK` of news when the part has
 * fewer), and through it of the day.
 */
export interface MarketPart extends MarketPoint {
  /** The part from its news alone. */
  news: number;
  /** FIX-MARKETFIRST: how many news the part has (0: the part is the reaction alone). */
  newsCount: number;
  /** The reaction's weight: share ÷ (1 − share) × the stocks news' weight (at least `shrinkK`). */
  weight: number;
  /** Its part of the day's weight. */
  dayShare: number;
}

export interface IndexResult {
  index: number;
  raw: number;
  weight: number;
  confidence: Confidence;
  counts: { positive: number; neutral: number; negative: number; pending: number; excluded: number };
  /** `stocks` with the market's reaction in it (FD-MARKETMOVE); its `count` is its news'. */
  breakdown: Record<SourceCategory, SubIndex>;
  drivers: { positive: Driver[]; negative: Driver[] };
  /** FD-MARKETMOVE: null without index data or without stock news (FIX-CRYPTOMOVE: a reaction weighing nothing is kept). */
  market: MarketPart | null;
  /** FD-MARKETMOVE: the coins' reaction in the crypto part, the same way (FIX-CRYPTOMOVE: also within a normal day, weighing 0). */
  crypto: MarketPart | null;
  /** FIX-CARRY: the day's news pulled towards the day before's (raw scale), where the next day's start. */
  carry: number;
  /** FIX-CARRY: the value (0–100) the day's news started from, the day before's; null without a day before. */
  prior: number | null;
}

const LABEL_T = 0.2;
const SPEC = { sponsored: 0.2, speculative: 0.5, recap: 0.5 } as const;
/** FIX-SENTWEIGHT: an energy or AI story weighs this much more than another of the same importance (once for both). */
export const THEME_FACTOR = 1.5;
const CONFIDENCE = { medium: 3, high: 10 } as const;

export function specFactor(flags: string[]): number {
  if (flags.includes('sponsored')) return SPEC.sponsored;
  if (flags.includes('speculative') || flags.includes('recap')) return SPEC.speculative;
  return 1;
}

/** FIX-SENTWEIGHT: the theme's factor (energy, AI). */
export function themeFactor(flags: string[]): number {
  return flags.includes('energy') || flags.includes('ai') ? THEME_FACTOR : 1;
}

export function confidenceFor(weight: number): Confidence {
  if (weight < CONFIDENCE.medium) return 'low';
  if (weight < CONFIDENCE.high) return 'medium';
  return 'high';
}

export function toIndex(raw: number, weight: number, p: IndexParams): number {
  return Math.round(indexValue(raw, weight, p) * 10) / 10;
}

/** The index before its rounding to 0.1 (FD-WHYPLAIN: one item's effect is often a tenth of a point). */
export function indexValue(raw: number, weight: number, p: IndexParams): number {
  const shrunk = weight > 0 ? (raw * weight) / (weight + p.shrinkK) : 0;
  return 50 + 50 * Math.tanh(p.gamma * shrunk);
}

/**
 * FIX-CARRY: the news pulled, by how few they are, towards where the day started (`prior`, the day before's; 0 =
 * neutral without one): (raw × W + prior × K) ÷ (W + K). Without news: where the day started.
 */
export function newsSide(news: { raw: number; weight: number }, p: IndexParams, prior = 0): number {
  return news.weight > 0 ? (news.raw * news.weight + prior * p.shrinkK) / (news.weight + p.shrinkK) : prior;
}

/**
 * FIX-NEWSSHRINK (the user: „crypto are 44,7 acum, tot nu e corect”): the value pulled: the news by how few they are
 * (`newsSide`: towards the day before's, FIX-CARRY), then the markets' reactions as they are (a price is not an
 * uncertain story), each with its weight. Without reactions it is the news' side; without news, the reactions alone
 * (their shadow is the day before's).
 */
export function shrunkWith(news: { raw: number; weight: number }, reactions: { s: number; w: number }[], p: IndexParams, prior = 0): number {
  const newsShrunk = newsSide(news, p, prior);
  const wm = reactions.reduce((a, r) => a + (r.w > 0 ? r.w : 0), 0);
  if (!(wm > 0)) return newsShrunk;
  return (Math.max(0, news.weight) * newsShrunk + reactions.reduce((a, r) => a + (r.w > 0 ? r.s * r.w : 0), 0)) / (Math.max(0, news.weight) + wm);
}

/** The index's value from a pulled raw value (unrounded). */
export const valueOfShrunk = (shrunk: number, p: IndexParams): number => 50 + 50 * Math.tanh(p.gamma * shrunk);

/** Scales sources so none exceeds `cap` of the total (waterfall), when ≥ 4 sources contribute. */
export function capSourceShares(weights: Map<string, number>, cap: number): Map<string, number> {
  const out = new Map(weights);
  const active = [...out.values()].filter((w) => w > 0).length;
  if (active < 4 || cap <= 0 || cap >= 1) return out;
  for (let iter = 0; iter < 10; iter++) {
    const total = [...out.values()].reduce((a, b) => a + b, 0);
    if (total <= 0) return out;
    const limit = cap * total;
    const over = [...out.entries()].filter(([, w]) => w > limit * (1 + 1e-9));
    if (over.length === 0) break;
    // Solve for the cap level L so that every source above it is clipped and L = cap * newTotal.
    const sorted = [...out.values()].sort((a, b) => b - a);
    let clipped = 0;
    let L = limit;
    for (let k = 1; k <= sorted.length; k++) {
      const rest = sorted.slice(k).reduce((a, b) => a + b, 0);
      // k sources clipped to L: L = cap * (k * L + rest) → L = cap * rest / (1 - cap * k)
      const denom = 1 - cap * k;
      if (denom <= 0) break;
      const cand = (cap * rest) / denom;
      if ((sorted[k - 1] as number) > cand && (k === sorted.length || (sorted[k] as number) <= cand)) {
        L = cand;
        clipped = k;
        break;
      }
    }
    if (clipped === 0) break;
    for (const [k, w] of out) if (w > L) out.set(k, L);
  }
  return out;
}

interface Weighted {
  item: IndexItem;
  w: number;
  s: number;
  /** The terms of `w` besides the item's own relevance, importance and source weight (FD-INDEXWHY). */
  decay: number;
  clusterN: number;
  cluster: number;
  spec: number;
  theme: number;
  /** The source cap's factor on `w` (1 when the cap did not touch the source); set by `aggregate`. */
  cap: number;
}

function weigh(items: IndexItem[], asOf: number, p: IndexParams): Weighted[] {
  const clusterSize = new Map<string, number>();
  for (const it of items) clusterSize.set(it.clusterId, (clusterSize.get(it.clusterId) ?? 0) + 1);
  const halfLifeMs = p.halfLifeH * 3_600_000;
  return items.map((it) => {
    const age = Math.max(0, asOf - it.publishedAt);
    const decay = Math.pow(0.5, age / halfLifeMs);
    const n = clusterSize.get(it.clusterId) ?? 1;
    const spec = specFactor(it.flags);
    const theme = themeFactor(it.flags);
    // × theme: 1 for the others, so their weights stay the same to the last digit.
    const base = it.relevance * it.impact * it.sourceWeight * spec * theme * decay;
    // In this order (as before FD-INDEXWHY): the same weights to the last digit, so the history stays as it was.
    const w = (base * (1 + p.clusterBoost * Math.log2(n))) / n;
    const cluster = (1 + p.clusterBoost * Math.log2(n)) / n;
    return { item: it, w: Number.isFinite(w) && w > 0 ? w : 0, s: it.sentiment as number, decay, clusterN: n, cluster, spec, theme, cap: 1 };
  });
}

function aggregate(rows: Weighted[], p: IndexParams): { raw: number; weight: number; rows: Weighted[]; bySource: Map<string, number>; capped: Map<string, number> } {
  const bySource = new Map<string, number>();
  for (const r of rows) bySource.set(r.item.sourceId, (bySource.get(r.item.sourceId) ?? 0) + r.w);
  const capped = capSourceShares(bySource, p.sourceCap);
  const scaled = rows.map((r) => {
    const orig = bySource.get(r.item.sourceId) ?? 0;
    // A source weighing nothing has nothing to cap (its items weigh 0 either way): its factor stays 1.
    const factor = orig > 0 ? (capped.get(r.item.sourceId) ?? 0) / orig : 1;
    return { ...r, w: r.w * factor, cap: factor };
  });
  const W = scaled.reduce((a, r) => a + r.w, 0);
  const raw = W > 0 ? scaled.reduce((a, r) => a + r.w * r.s, 0) / W : 0;
  return { raw, weight: W, rows: scaled, bySource, capped };
}

type Counts = IndexResult['counts'];

/** The day's items as the index takes them: in the window up to `asOf`; the irrelevant left out, the unscored waiting. */
function select(allItems: IndexItem[], window: { start: number; end: number }, asOf: number): { counts: Counts; eligible: IndexItem[] } {
  const inWindow = allItems.filter((it) => it.publishedAt >= window.start && it.publishedAt < window.end && it.publishedAt <= asOf);
  const counts = { positive: 0, neutral: 0, negative: 0, pending: 0, excluded: 0 };
  const eligible: IndexItem[] = [];
  for (const it of inWindow) {
    if (it.relevance <= 0) {
      counts.excluded++;
      continue;
    }
    if (it.sentiment === null || !Number.isFinite(it.sentiment)) {
      counts.pending++;
      continue;
    }
    if (it.sentiment > LABEL_T) counts.positive++;
    else if (it.sentiment < -LABEL_T) counts.negative++;
    else counts.neutral++;
    eligible.push(it);
  }
  return { counts, eligible };
}

const round1 = (v: number) => Math.round(v * 10) / 10;

/** Each part from its news, pulled towards the day before's (FIX-CARRY; neutral without one, as `toIndex`). */
function breakdownOf(weighted: Weighted[], p: IndexParams, prior: IndexPrior | null, cats: readonly SourceCategory[] = ['crypto', 'macro', 'geopolitics', 'stocks']): Record<SourceCategory, SubIndex> {
  const breakdown = {} as Record<SourceCategory, SubIndex>;
  for (const cat of cats) {
    const sub = aggregate(
      weighted.filter((r) => r.item.category === cat),
      p,
    );
    const from = prior?.parts[cat];
    const carry = newsSide(sub, p, from ?? 0);
    breakdown[cat] = { index: round1(valueOfShrunk(carry, p)), raw: sub.raw, weight: sub.weight, count: sub.rows.length, carry, ...(from !== undefined ? { prior: round1(valueOfShrunk(from, p)) } : {}) };
  }
  return breakdown;
}

/** A weighted mean with one more item (`s` weighing `w`). */
const plus = (m: { raw: number; weight: number }, s: number, w: number) => ({ raw: m.weight + w > 0 ? (m.raw * m.weight + s * w) / (m.weight + w) : 0, weight: m.weight + w });

/** The markets' reactions at a moment: the US stock market's, and crypto's (FD-MARKETMOVE). */
interface Points {
  stocks: MarketPoint | null;
  crypto: MarketPoint | null;
}

const pointsAt = (tape: MarketTape | null, t: number, p: IndexParams): Points => ({ stocks: marketAt(tape, t, p), crypto: cryptoAt(tape, t, p) });

/**
 * FD-MARKETMOVE: each market's reaction into its part (stocks, crypto) and the day; FIX-MARKETFIRST: also before the
 * part's first news (the part is then the reaction alone). Its weight makes it `share` of the part's (at least as much
 * as `shrinkK` of news).
 */
function mixMarkets(
  total: { raw: number; weight: number },
  breakdown: Record<SourceCategory, SubIndex>,
  points: Points,
  p: IndexParams,
  prior: IndexPrior | null,
): { total: { raw: number; weight: number; shrunk: number }; breakdown: Record<SourceCategory, SubIndex>; market: MarketPart | null; crypto: MarketPart | null } {
  let day = total;
  const reactions: { s: number; w: number }[] = [];
  const parts = { ...breakdown };
  const out: Record<'stocks' | 'crypto', MarketPart | null> = { stocks: null, crypto: null };
  for (const area of ['stocks', 'crypto'] as const) {
    const point = points[area];
    const sub = parts[area];
    // FIX-MARKETFIRST (the user: „nu înțeleg de ce contează că avem știri sau nu când acum avem și alți factori care
    // contribuie la scor”): the reaction enters also before the part's first news of the day (the part is then the
    // reaction alone), so the day starts in the shadow of the one before.
    if (!point || !sub) continue;
    // FIX-CRYPTOMOVE: a move within a normal day weighs nothing, but is said (the part stays its news').
    const weight = point.share > 0 ? (point.share / (1 - point.share)) * Math.max(sub.weight, p.shrinkK) : 0;
    const mixed = plus(sub, point.sentiment, weight);
    day = plus(day, point.sentiment, weight);
    reactions.push({ s: point.sentiment, w: weight });
    // FIX-NEWSSHRINK: only the part's news are pulled by how few they are (towards the day before's, FIX-CARRY), not the reaction.
    const partValue = valueOfShrunk(shrunkWith(sub, [{ s: point.sentiment, w: weight }], p, prior?.parts[area] ?? 0), p);
    parts[area] = { ...sub, index: round1(partValue), raw: mixed.raw, weight: mixed.weight, market: true };
    out[area] = { ...point, news: sub.index, newsCount: sub.count, weight, dayShare: 0 };
  }
  for (const m of [out.stocks, out.crypto]) if (m) m.dayShare = day.weight > 0 ? m.weight / day.weight : 0;
  return { total: { ...day, shrunk: shrunkWith(total, reactions, p, prior?.day ?? 0) }, breakdown: parts, market: out.stocks, crypto: out.crypto };
}

/**
 * The index of the items (news alone) and with the markets' reactions at `asOf`. `partsOnly`: of the parts only those
 * a reaction needs (`effects`, a hundred times over).
 */
function evaluate(allItems: IndexItem[], window: { start: number; end: number }, asOf: number, p: IndexParams, points: Points, prior: IndexPrior | null, partsOnly = false) {
  const { counts, eligible } = select(allItems, window, asOf);
  const weighted = weigh(eligible, asOf, p);
  const news = aggregate(weighted, p);
  const cats = (['stocks', 'crypto'] as const).filter((c) => points[c] !== null);
  const parts = partsOnly ? breakdownOf(weighted, p, prior, cats) : breakdownOf(weighted, p, prior);
  const mixed = mixMarkets({ raw: news.raw, weight: news.weight }, parts, points, p, prior);
  return { counts, eligible, news, ...mixed };
}

/** FIX-CARRY: `prior`: where the day's news start, the day before's (null: neutral, as before). */
export function computeIndex(allItems: IndexItem[], window: { start: number; end: number }, asOf: number, p: IndexParams = DEFAULT_INDEX_PARAMS, tape: MarketTape | null = null, prior: IndexPrior | null = null): IndexResult {
  const { counts, news: total, total: mixed, breakdown, market, crypto } = evaluate(allItems, window, asOf, p, pointsAt(tape, asOf, p), prior);

  // The news' contributions to their own mean (the drivers): the market's reaction is not one of them.
  const contributions = total.rows
    .filter((r) => r.w > 0 && r.s !== 0)
    .map((r) => ({
      id: r.item.id,
      title: r.item.title,
      url: r.item.url,
      source: r.item.sourceName,
      sentiment: r.s,
      contribution: total.weight > 0 ? (r.w * r.s) / total.weight : 0,
      publishedAt: r.item.publishedAt,
      category: r.item.category,
    }));
  const positive = contributions
    .filter((c) => c.contribution > 0)
    .sort((a, b) => b.contribution - a.contribution)
    .slice(0, 5);
  const negative = contributions
    .filter((c) => c.contribution < 0)
    .sort((a, b) => a.contribution - b.contribution)
    .slice(0, 5);

  return {
    index: Math.round(valueOfShrunk(mixed.shrunk, p) * 10) / 10,
    raw: mixed.raw,
    weight: mixed.weight,
    confidence: confidenceFor(mixed.weight),
    counts,
    breakdown,
    drivers: { positive, negative },
    market,
    crypto,
    carry: newsSide(total, p, prior?.day ?? 0),
    prior: prior?.day !== undefined ? round1(valueOfShrunk(prior.day, p)) : null,
  };
}

/** The rules besides `IndexParams` (FD-INDEXWHY: shown with the explanation). */
export const INDEX_RULES = { labelT: LABEL_T, confidence: CONFIDENCE, spec: SPEC, theme: THEME_FACTOR, market: MARKET_RULES } as const;

export interface ExplainItem {
  id: string;
  title: string;
  url: string | null;
  source: string;
  category: SourceCategory;
  publishedAt: number;
  flags: string[];
  sentiment: number;
  relevance: number;
  impact: number;
  sourceWeight: number;
  spec: number;
  /** FIX-SENTWEIGHT: the theme's factor (1 without one). */
  theme: number;
  decay: number;
  clusterN: number;
  cluster: number;
  cap: number;
  /** relevance × impact × sourceWeight × spec × theme × decay × cluster × cap. */
  weight: number;
  /** weight ÷ the day's total weight. */
  share: number;
  /** weight × sentiment ÷ the total weight: the item's part of the weighted mean (they add up to `raw`). */
  contribution: number;
}

export interface IndexExplain {
  counts: Counts;
  /**
   * The news alone: their weighted mean and weight (step 3); `items` are shares and contributions of it. `shrunk`: the
   * mean pulled by how few they are (FIX-NEWSSHRINK: the news only, never the markets' reactions) towards `prior`, the
   * day before's (FIX-CARRY, raw scale; null: neutral).
   */
  news: { raw: number; weight: number; shrunk: number; prior: number | null };
  /** With the market's reaction (FD-MARKETMOVE; the news' when it has none). `value`: the index before rounding. */
  total: { raw: number; weight: number; shrunk: number; index: number; value: number; confidence: Confidence };
  breakdown: Record<SourceCategory, SubIndex>;
  /** FD-MARKETMOVE: the markets' reactions, as in `IndexResult`. */
  market: MarketPart | null;
  crypto: MarketPart | null;
  /** Each source with items today: their weight before (`base`) and after the cap; heaviest first. */
  sources: { id: string; name: string; sourceWeight: number; count: number; base: number; weight: number }[];
  /** At least 4 sources weigh: the cap applies (it may still touch none). */
  capActive: boolean;
  /** Every item that counts, heaviest first. */
  items: ExplainItem[];
}

/** FD-INDEXWHY: `computeIndex` step by step, from the same selection, weighing and cap (the same numbers). */
export function explainIndex(allItems: IndexItem[], window: { start: number; end: number }, asOf: number, p: IndexParams = DEFAULT_INDEX_PARAMS, tape: MarketTape | null = null, prior: IndexPrior | null = null): IndexExplain {
  const { counts, eligible, news: total, total: mixed, breakdown, market, crypto } = evaluate(allItems, window, asOf, p, pointsAt(tape, asOf, p), prior);
  const W = total.weight;
  const shrunk = mixed.shrunk;
  const names = new Map(eligible.map((it) => [it.sourceId, it.sourceName]));
  const sourceWeights = new Map(eligible.map((it) => [it.sourceId, it.sourceWeight]));
  const sourceCount = new Map<string, number>();
  for (const it of eligible) sourceCount.set(it.sourceId, (sourceCount.get(it.sourceId) ?? 0) + 1);
  const sources = [...total.bySource.keys()]
    .map((id) => ({ id, name: names.get(id) ?? id, sourceWeight: sourceWeights.get(id) ?? 1, count: sourceCount.get(id) ?? 0, base: total.bySource.get(id) ?? 0, weight: total.capped.get(id) ?? 0 }))
    .sort((a, b) => b.weight - a.weight || b.base - a.base || a.name.localeCompare(b.name));
  const items = total.rows
    .map((r) => ({
      id: r.item.id,
      title: r.item.title,
      url: r.item.url,
      source: r.item.sourceName,
      category: r.item.category,
      publishedAt: r.item.publishedAt,
      flags: r.item.flags,
      sentiment: r.s,
      relevance: r.item.relevance,
      impact: r.item.impact,
      sourceWeight: r.item.sourceWeight,
      spec: r.spec,
      theme: r.theme,
      decay: r.decay,
      clusterN: r.clusterN,
      cluster: r.cluster,
      cap: r.cap,
      weight: r.w,
      share: W > 0 ? r.w / W : 0,
      contribution: W > 0 ? (r.w * r.s) / W : 0,
    }))
    .sort((a, b) => b.weight - a.weight || b.publishedAt - a.publishedAt || a.id.localeCompare(b.id));
  return {
    counts,
    news: { raw: total.raw, weight: W, shrunk: newsSide(total, p, prior?.day ?? 0), prior: prior?.day ?? null },
    total: { raw: mixed.raw, weight: mixed.weight, shrunk, index: Math.round(valueOfShrunk(shrunk, p) * 10) / 10, value: valueOfShrunk(shrunk, p), confidence: confidenceFor(mixed.weight) },
    breakdown,
    market,
    crypto,
    sources,
    capActive: [...total.bySource.values()].filter((w) => w > 0).length >= 4,
    items,
  };
}

/**
 * FD-WHYPLAIN: how much each of these items moved the index: the index computed again without it (the same selection,
 * weighing, cap, market reaction and pull towards neutral), unrounded. `effect` = the index − `without`.
 */
export function effects(allItems: IndexItem[], window: { start: number; end: number }, asOf: number, ids: string[], p: IndexParams = DEFAULT_INDEX_PARAMS, tape: MarketTape | null = null, prior: IndexPrior | null = null): Map<string, { without: number; effect: number }> {
  const points = pointsAt(tape, asOf, p);
  const valueOf = (items: IndexItem[]) => {
    return valueOfShrunk(evaluate(items, window, asOf, p, points, prior, true).total.shrunk, p);
  };
  const full = valueOf(allItems);
  const out = new Map<string, { without: number; effect: number }>();
  for (const id of ids) {
    const without = valueOf(allItems.filter((it) => it.id !== id));
    out.set(id, { without, effect: full - without });
  }
  return out;
}

/** Index at the end of each elapsed hour of the window (plus `asOf` for a partial last hour), each with the market's reaction of that hour. */
export function intradaySeries(items: IndexItem[], window: { start: number; end: number }, asOf: number, p: IndexParams = DEFAULT_INDEX_PARAMS, tape: MarketTape | null = null, prior: IndexPrior | null = null): { t: number; index: number; count: number }[] {
  const out: { t: number; index: number; count: number }[] = [];
  const last = Math.min(asOf, window.end);
  // FIX-MARKETFIRST: the day's start too, where the markets' reactions already put it (FIX-CARRY: and the day before's news).
  const first = computeIndex(items, window, window.start, p, tape, prior);
  out.push({ t: window.start, index: first.index, count: 0 });
  for (let t = window.start + 3_600_000; t <= last; t += 3_600_000) {
    const r = computeIndex(items, window, t, p, tape, prior);
    out.push({ t, index: r.index, count: r.counts.positive + r.counts.neutral + r.counts.negative });
  }
  if ((out.at(-1) as { t: number }).t < last) {
    const r = computeIndex(items, window, last, p, tape, prior);
    out.push({ t: last, index: r.index, count: r.counts.positive + r.counts.neutral + r.counts.negative });
  }
  return out;
}
