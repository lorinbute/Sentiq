// FD-MARKETMOVE: the markets' reactions in words, as the Today card and "Cum s-a calculat?" tell them. The index values
// as on the card ("7.6"); the other numbers in the page's (Romanian) style.
import type { MarketPart, SubIndex } from '../shared/api-types.ts';
import { dayKey } from '../shared/time.ts';
import { fmtNum, fmtWeekday } from './format.ts';

/** "−2,00%", "+1,31%", "0,00%". */
export const signedPct = (v: number): string => `${v > 0.004 ? '+' : v < -0.004 ? '−' : ''}${fmtNum(Math.abs(v), 2, 2)}%`;

/** A share in whole percents ("74%"), "sub 1%" below. */
export const sharePct = (v: number): string => (v < 0.005 ? 'sub 1%' : `${Math.round(v * 100)}%`);

/**
 * The reaction is worth showing: at least 1% of its part. FIX-CRYPTOMOVE: crypto's always, also within a normal day
 * (then it says it does not count).
 */
export const marketShown = (m: MarketPart | null | undefined): m is MarketPart => Boolean(m && (m.area === 'crypto' || m.share >= 0.005));

/**
 * A part has a value: its news, the market's reaction (FIX-MARKETFIRST) or, without either yet, the day before's
 * (FIX-CARRY); "—" only without any of them (the first day).
 */
export const partShown = (b: SubIndex): boolean => b.count > 0 || Boolean(b.market) || b.prior !== undefined;

/** Where a part's value comes from, on the card: "12 știri", "reacția pieței", "ca ieri" (FIX-CARRY), "0 știri". */
export const partSource = (b: SubIndex): string => (b.count > 0 ? `${b.count} știri` : b.market ? 'reacția pieței' : b.prior !== undefined ? 'ca ieri' : '0 știri');

/** FIX-CRYPTOMOVE: a crypto move within a normal day (±3%): the reaction weighs nothing. */
export const withinNormal = (m: MarketPart): boolean => m.area === 'crypto' && !(m.share > 0);

/** FIX-CRYPTOMOVE: the coins' mean move, in percent. */
export const coinsMean = (m: MarketPart): number => (m.indices.length ? m.indices.reduce((a, i) => a + i.changePct, 0) / m.indices.length : 0);

/** FIX-CRYPTOMOVE, FIX-STOCKSHADOW: an index or a coin under the day before's peak (its move is from there). */
export const underPeak = (i: MarketPart['indices'][number]): boolean => i.dayPct !== undefined && Math.abs(i.dayPct - i.changePct) > 0.005;

/** Some index or coin is in the shadow of the day before. */
export const shadowed = (m: MarketPart): boolean => m.indices.some(underPeak);

/** FIX-CRYPTOMOVE: the coins' mean move over the plain 24 hours, in percent. */
export const coinsDayMean = (m: MarketPart): number => (m.indices.length ? m.indices.reduce((a, i) => a + (i.dayPct ?? i.changePct), 0) / m.indices.length : 0);

/**
 * FIX-CRYPTOMOVE: ", sub vârful ultimelor 7 zile (în 24 h −0,10%)" when it is there; FIX-STOCKSHADOW: the indices', ", sub vârful
 * ultimelor 7 zile (de la închiderea anterioară: S&P 500 −3,70%, Nasdaq 100 −5,61%)" (FIX-SHADOW7).
 */
const shadowNote = (m: MarketPart): string => {
  if (!shadowed(m)) return '';
  if (m.area === 'crypto') return `, sub vârful ultimelor 7 zile (în 24 h ${signedPct(coinsDayMean(m))})`;
  // FIX-HALFSHADOW: half the day's move, half the move from the peak (" (jumătate ziua: +4,13%, +6,42%; jumătate de la
  // vârful ultimelor 7 zile: −4,81%, −4,88%)").
  if (m.indices.some((i) => i.peakPct !== undefined))
    return ` (jumătate ziua: ${m.indices.map((i) => signedPct(i.dayPct ?? i.changePct)).join(', ')}; jumătate de la vârful ultimelor 7 zile: ${m.indices.map((i) => signedPct(i.peakPct ?? i.dayPct ?? i.changePct)).join(', ')})`;
  return `, sub vârful ultimelor 7 zile (de la închiderea anterioară: ${m.indices.map((i) => `${i.name} ${signedPct(i.dayPct ?? i.changePct)}`).join(', ')})`;
};

/** FIX-CRYPTOMOVE: a crypto normal day ("±3%"). */
export const normalDay = (m: MarketPart): string => `±${fmtNum(m.indices[0]?.typicalPct ?? 3, 2)}%`;

/** The part's name as the sentence needs it: "Acțiunilor", "Crypto". */
export const partOf = (m: MarketPart): string => (m.area === 'crypto' ? 'Crypto' : 'Acțiunilor');

/**
 * Stocks: "Piața acum" while the session is on; then "La închiderea de azi" / "La închiderea de joi, 19 noiembrie".
 * FIX-EXTSCORE: "Pre-market acum" / "After-hours acum"; once silent, "La after-hours de vineri, 20 noiembrie".
 * Crypto (never closed): "Crypto în ultimele 24 de ore".
 */
export function marketWhen(m: MarketPart, tz: string, now: number): string {
  if (m.area === 'crypto') return 'Crypto în ultimele 24 de ore';
  if (m.live || m.closedAt === null) return m.session === 'pre' ? 'Pre-market acum' : m.session === 'post' ? 'After-hours acum' : 'Piața acum';
  const when = dayKey(m.closedAt, tz) === dayKey(now, tz) ? 'de azi' : `de ${fmtWeekday(m.closedAt, tz)}`;
  return `${m.session === 'pre' ? 'La pre-market' : m.session === 'post' ? 'La after-hours' : 'La închiderea'} ${when}`;
}

/**
 * "S&P 500 −2,00%, Nasdaq 100 −3,74%". FIX-CRYPTOMOVE: crypto's coins by their mean, "media celor 10 monede din listele
 * tale +2,07%" ("BTC +3,50%, ETH +5,33%, media +4,42%" without coins of the user's).
 */
export function marketMoves(m: MarketPart): string {
  if (m.area !== 'crypto') return `${m.indices.map((i) => `${i.name} ${signedPct(i.changePct)}`).join(', ')}${shadowNote(m)}`;
  const mean = signedPct(coinsMean(m));
  if (m.from !== 'lists') return `${m.indices.map((i) => `${i.name} ${signedPct(i.changePct)}`).join(', ')}, media ${mean}${shadowNote(m)}`;
  const only = m.indices.length === 1 ? m.indices[0] : undefined;
  return only ? `${only.name} ${mean}${shadowNote(m)}, singura monedă din listele tale` : `media celor ${m.indices.length} monede din listele tale ${mean}${shadowNote(m)}`;
}

/**
 * "de 3,9 și 4,5 ori mișcarea unei zile obișnuite" (how rare, whichever the direction). FIX-CRYPTOMOVE: crypto by the
 * coins' mean, "de 2,2 ori o zi obișnuită (±3%)" or "în limitele unei zile obișnuite (±3%)".
 */
export function marketRarity(m: MarketPart): string {
  if (m.area === 'crypto') return withinNormal(m) ? `în limitele unei zile obișnuite (${normalDay(m)})` : `de ${fmtNum(Math.abs(m.move), 1, 1)} ori o zi obișnuită (${normalDay(m)})`;
  const zs = m.indices.map((i) => fmtNum(Math.abs(i.z), 1, 1));
  const list = zs.length > 1 ? `${zs.slice(0, -1).join(', ')} și ${zs.at(-1)}` : (zs[0] ?? '0');
  return `de ${list} ori mișcarea unei zile obișnuite`;
}

/** The Today card's line under the four parts, one per market. */
export function marketLine(m: MarketPart, tz: string, now: number): string {
  if (withinNormal(m)) return `${marketWhen(m, tz, now)}: ${marketMoves(m)}, ${marketRarity(m)}: reacția pieței nu contează.`;
  const share = sharePct(m.share);
  return (
    `${marketWhen(m, tz, now)}: ${marketMoves(m)}, ${marketRarity(m)}. ` +
    `Reacția pieței (${m.value.toFixed(1)}) ${m.live ? 'are' : 'mai are'} ${share} din scorul ${partOf(m)}${m.live ? '' : ' (până la ședința următoare)'}; ` +
    // FIX-MARKETFIRST: before the part's first news, the part is the reaction alone.
    (m.newsCount === 0 ? 'încă nicio știre azi.' : `din știri singure ar fi ${m.news.toFixed(1)}.`)
  );
}
