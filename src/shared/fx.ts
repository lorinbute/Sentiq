// FD-NOFX (2 Dec 2026, the user: „scoate forex complet din aplicație, scoate commodities complet din aplicație. rămân doar
// acțiuni și crypto”): forex pairs and commodities are out of Sentiq (no list, chart, bot, order or AI advice on them).
// What is left reads a symbol's form for the history (FD-FXCOMMODITIES' trades in the journal stay, an account may
// still hold a pair it opened elsewhere): its kind (a banknote or a gem, never initials that pass for a coin or a share)
// and its rate's decimals (EUR/USD 1,0845 moves on the fourth).

/** A pair's or a commodity's symbol as the charts wrote it: "EUR/USD", "XAU/USD", "HG1", "URALS/USD". Upper case only. */
const FX_SYMBOL_RE = /^[A-Z0-9]{1,10}(\/[A-Z]{3})?$/;

/** What a symbol is of: the part before "/" ("XAU" of "XAU/USD"). */
const fxBase = (symbol: string): string => symbol.split('/')[0] ?? symbol;

/** The commodities the charts had, by their base. */
const COMMODITIES = new Set(['XAU', 'GAU', 'XAG', 'XAGG', 'XPT', 'XPD', 'HG1', 'WTI', 'XBR', 'URALS']);

/**
 * The currencies (ISO 4217, the offshore yuan CNH and the codes replaced since): a forex pair is two of them. A share shown with its currency
 * ("AAPL/USD", as the trades pages show one) or a coin ("BTC/USD") is therefore never taken for a pair.
 */
const FIAT = new Set(
  (
    'AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BHD BIF BMD BND BOB BRL BSD BTN BWP BYN BZD CAD CDF CHF CLP CNY CNH COP CRC CUP CVE CZK ' +
    'DJF DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GNF GTQ GYD HKD HNL HTG HUF IDR ILS INR IQD IRR ISK JMD JOD JPY KES KGS KHR KMF KPW ' +
    'KRW KWD KYD KZT LAK LBP LKR LRD LSL LYD MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD OMR PAB PEN PGK PHP PKR ' +
    'PLN PYG QAR RON RSD RUB RWF SAR SBD SCR SDG SEK SGD SHP SLE SLL SOS SRD SSP STN SVC SYP SZL THB TJS TMT TND TOP TRY TTD TWD TZS UAH UGX USD UYU ' +
    'UZS VES VND VUV WST XAF XCD XOF XPF YER ZAR ZMW ZWL ' +
    // Codes replaced since, which a data catalog may still list (a pair of them is still a pair, never a share).
    'BYR CUC CYP EEK GHC HRK LTL LVL MRO MTL ROL SIT SKK STD TRL VEB VEF XDR ZMK ZWD'
  ).split(' '),
);

/**
 * A symbol's kind from its form alone: a commodity by its base (gold, silver, oil…, and copper's "HG1"), a forex pair
 * when both sides are currencies ("EUR/USD"); anything else not one of them (null).
 */
export function fxKindOf(symbol: string): 'forex' | 'commodity' | null {
  const s = symbol.toUpperCase();
  if (s === 'HG1') return 'commodity';
  if (!FX_SYMBOL_RE.test(s) || !s.includes('/')) return null;
  if (COMMODITIES.has(fxBase(s))) return 'commodity';
  const [b, q] = s.split('/');
  return b && q && b !== q && FIAT.has(b) && FIAT.has(q) ? 'forex' : null;
}

/** The chart's form of an account's compact one (EURUSD → EUR/USD, XAUUSD → XAU/USD, HG1); null: not one. */
export function fxFromCompact(compact: string): string | null {
  const s = compact.toUpperCase();
  if (s === 'HG1') return s;
  if (!/^[A-Z]{6,8}$/.test(s)) return null;
  const q = s.slice(-3);
  const b = s.slice(0, -3);
  const td = `${b}/${q}`;
  return fxKindOf(td) ? td : null;
}

/**
 * FIX-DECIMALS: a forex pair or a commodity in any of its forms (the chart's EUR/USD, an account's EURUSD, a broker row's
 * EURUSD/USD): its rate keeps four decimals under 10.
 */
export const isFxRate = (symbol: string): boolean => fxKindOf(symbol) !== null || fxFromCompact(symbol) !== null || fxFromCompact(symbol.split('/')[0] ?? '') !== null;
