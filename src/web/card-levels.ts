import type { ScanRow } from '../shared/api-types.ts';

/** One TP / SL level of an Azi card (FIX-CARDROWS): its own row, the side written on it. */
export interface CardLevel {
  key: string;
  label: string;
  value: number;
  tone: 'bull' | 'bear';
}

/**
 * The card's levels, one per row: the LONG's TP and SL first, then the SHORT's (FD-SLINGSHOT34: the two sides are
 * independent, either may be missing).
 */
export function cardLevels(r: Pick<ScanRow, 'atr' | 'atrShort'>): CardLevel[] {
  return [r.atr, r.atrShort].flatMap((a) => {
    if (!a) return [];
    const side = a.side === 'short' ? 'SHORT' : 'LONG';
    return [
      { key: `${a.side}-tp`, label: `${side} TP`, value: a.tp, tone: 'bull' as const },
      { key: `${a.side}-sl`, label: `${side} SL`, value: a.sl, tone: 'bear' as const },
    ];
  });
}

/** FD-VWAPSIG: a VWAP card's levels, always the three of them (the card keeps its height when a signal comes or ends). */
export interface VwapLevel {
  key: string;
  label: string;
  value: number;
  tone: 'bull' | 'bear' | 'neutral';
}

export function vwapLevels(v: { upper: number; vwap: number; lower: number }): VwapLevel[] {
  return [
    { key: 'upper', label: 'Banda de sus', value: v.upper, tone: 'bull' },
    { key: 'vwap', label: 'VWAP', value: v.vwap, tone: 'neutral' },
    { key: 'lower', label: 'Banda de jos', value: v.lower, tone: 'bear' },
  ];
}

/** FD-VWAPSIG: the distance from VWAP in bands, signed ("+0,8σ", "−1,2σ"). */
export function sigmaText(sigma: number): string {
  const n = new Intl.NumberFormat('ro-RO', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(Math.abs(sigma));
  return `${sigma < 0 && n !== '0,0' ? '−' : '+'}${n}σ`;
}

/** FD-VWAPSIG: a VWAP row's errors as the card says them (an exchange's or CNBC's own message as it is). */
export function vwapErrorText(error: string | undefined): { text: string; quiet: boolean } {
  if (error === 'VWAP_NO_VOLUME') return { text: 'VWAP are nevoie de volum; simbolul nu are.', quiet: true };
  if (error === 'VWAP_DAILY') return { text: 'VWAP-ul de sesiune nu are semnale pe 1d: alege un timeframe de cel mult 4h.', quiet: true };
  return { text: error ?? 'eroare', quiet: false };
}

/**
 * FD-VWAPSIG: when a VWAP signal was: its time today („10:31”, in the user's time zone), else its day and time
 * („01 dec., 15:42”): on 1 minute the hour is what matters.
 */
export function vwapWhen(t: number, now: number, tz: string, time: (ts: number, tz: string) => string, dateTime: (ts: number, tz: string) => string): string {
  const day = (x: number) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(x);
  return day(t) === day(now) ? time(t, tz) : dateTime(t, tz);
}
