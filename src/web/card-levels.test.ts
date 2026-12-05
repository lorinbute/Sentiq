import { describe, expect, it } from 'vitest';
import { cardLevels, sigmaText, vwapErrorText, vwapLevels, vwapWhen } from './card-levels.ts';

describe('FIX-CARDROWS: the TP / SL rows of an Azi card', () => {
  const long = { side: 'long' as const, tp: 66120.4, sl: 62980.1 };
  const short = { side: 'short' as const, tp: 61250.4, sl: 66862.2 };
  it('both sides: four rows, the LONG first, each with its side', () => {
    expect(cardLevels({ atr: long, atrShort: short }).map((l) => [l.label, l.value, l.tone])).toEqual([
      ['LONG TP', 66120.4, 'bull'],
      ['LONG SL', 62980.1, 'bear'],
      ['SHORT TP', 61250.4, 'bull'],
      ['SHORT SL', 66862.2, 'bear'],
    ]);
  });
  it('one side only: its two rows', () => {
    expect(cardLevels({ atr: long, atrShort: null }).map((l) => l.label)).toEqual(['LONG TP', 'LONG SL']);
    expect(cardLevels({ atr: null, atrShort: short }).map((l) => l.label)).toEqual(['SHORT TP', 'SHORT SL']);
    expect(cardLevels({ atr: undefined, atrShort: short }).map((l) => l.label)).toEqual(['SHORT TP', 'SHORT SL']);
  });
  it('no side: no row', () => {
    expect(cardLevels({ atr: null, atrShort: null })).toEqual([]);
  });
  it('the keys differ (React siblings)', () => {
    const keys = cardLevels({ atr: long, atrShort: short }).map((l) => l.key);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('FD-VWAPSIG: a VWAP card', () => {
  it('FD-VWAPCARD: always the three levels of the last signal, the entry plain, the take profit green, the stop loss red', () => {
    expect(vwapLevels({ entry: 100, tp: 106, sl: 98 })).toEqual([
      { key: 'entry', label: 'Intrare', value: 100, tone: 'neutral' },
      { key: 'tp', label: 'Take profit', value: 106, tone: 'bull' },
      { key: 'sl', label: 'Stop loss', value: 98, tone: 'bear' },
    ]);
    // Without a signal the rows stay (the card keeps its height), empty.
    expect(vwapLevels(null).map((l) => [l.label, l.value])).toEqual([
      ['Intrare', null],
      ['Take profit', null],
      ['Stop loss', null],
    ]);
  });

  it('the distance in bands, signed; −0,0 is +0,0', () => {
    expect(sigmaText(0.84)).toBe('+0,8σ');
    expect(sigmaText(-1.25)).toBe('−1,3σ');
    expect(sigmaText(-0.01)).toBe('+0,0σ');
  });

  it('the time of a signal today, the day and time of one before', () => {
    const tz = 'Europe/Bucharest';
    const now = Date.parse('2026-12-02T12:00:00Z');
    const time = (t: number) => `T${new Date(t).getUTCHours()}`;
    const dateTime = (t: number) => `D${new Date(t).getUTCDate()}`;
    expect(vwapWhen(Date.parse('2026-12-02T08:31:00Z'), now, tz, time, dateTime)).toBe('T8');
    expect(vwapWhen(Date.parse('2026-12-01T20:59:00Z'), now, tz, time, dateTime)).toBe('D1');
    // 23:30 UTC on 1 Dec is already 2 Dec in Bucharest.
    expect(vwapWhen(Date.parse('2026-12-01T23:30:00Z'), now, tz, time, dateTime)).toBe('T23');
  });

  it('the row’s errors in the card’s words', () => {
    expect(vwapErrorText('VWAP_NO_VOLUME')).toEqual({ text: 'VWAP are nevoie de volum; simbolul nu are.', quiet: true });
    expect(vwapErrorText('VWAP_DAILY').quiet).toBe(true);
    expect(vwapErrorText('CNBC: HTTP 503')).toEqual({ text: 'CNBC: HTTP 503', quiet: false });
  });
});
