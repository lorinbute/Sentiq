// FD-ETOROCRYPTO, TD-ETOROCRYPTO §1: a coin of a chart and its instrument at eToro. eToro's crypto symbol is the coin's
// ticker (BTC, ETH…), with three differences from the exchanges (its own list, 4 Dec 2026): IOTA is MIOTA, LUNA (Terra 2)
// is LUNA2, and four coins are traded „in millions” (SHIBxM, PEPExM, BONKxM, FLOKIxM: one eToro unit is 1 000 000 coins,
// its price 1 000 000 times a coin's). Sentiq works in coins, as the chart: the scale is applied where eToro is spoken to.

/** The coins eToro names otherwise (the chart's name → eToro's). */
export const ETORO_COIN_ALIASES: Readonly<Record<string, string>> = { IOTA: 'MIOTA', LUNA: 'LUNA2' };
/** Coins per eToro unit of an instrument „in millions” (its symbol ends in `xM`). */
export const XM_SCALE = 1_000_000;
/** The quotes eToro's USD price stands for (a coin's chart in USDT is the same coin in dollars). */
const USD_QUOTES = new Set(['USDT', 'USDC', 'USD']);

/** A chart's coin: „BTC/USDT”, „BTC/USDT:USDT”, „btc/usd” → BTC; another quote (ETH/BTC, BTC/EUR) or no pair → null. */
export function chartCoin(symbol: string): string | null {
  const [pair = ''] = symbol.trim().toUpperCase().split(':');
  const [coin, quote] = pair.split('/');
  if (!coin || !quote || !USD_QUOTES.has(quote) || !/^[A-Z0-9]{1,20}$/.test(coin)) return null;
  return coin;
}

/** eToro's symbols a coin may have, in this order: its eToro name (an alias or itself), then „in millions”. Upper case. */
export function etoroCandidates(coin: string): string[] {
  const c = coin.toUpperCase();
  return [ETORO_COIN_ALIASES[c] ?? c, `${c}XM`];
}

/** An eToro crypto symbol as the chart's coin, with the coins per eToro unit (1, or 1 000 000 „in millions”). */
export function coinOfEtoro(symbolFull: string): { coin: string; scale: number } {
  const s = symbolFull.toUpperCase();
  if (/^[A-Z0-9]+XM$/.test(s) && s.length > 2) return { coin: s.slice(0, -2), scale: XM_SCALE };
  const alias = Object.entries(ETORO_COIN_ALIASES).find(([, e]) => e === s);
  return { coin: alias ? alias[0] : s, scale: 1 };
}
