import { describe, expect, it } from 'vitest';
import { defaultGrid, editForm, formOf, initialForm, localInput, marketPatch, numText, ratioOf, readNum, toInput, weightsTotal, withoutSymbol, zoneText, type BotSeed } from './bot-form.ts';

const seed: BotSeed = { kind: 'crypto', symbol: 'BTC/USDT', tf: '4h', price: 101.37, low: 93.12, high: 108.9 };
/** The form with an account chosen (FD-PAPER: a bot always trades on one, a Paper Trading profile for a simulation). */
const onAccount = (...a: Parameters<typeof initialForm>) => ({ ...initialForm(...a), accountId: 7 });

describe('the bot form (FD-BOT §1)', () => {
  it("starts from the chart: its symbol, timeframe, the last candles' range; an account to choose (FD-PAPER: no simulation)", () => {
    const g = initialForm(seed, 'grid');
    expect(g).toMatchObject({ strategy: 'grid', name: 'BTC/USDT · Grid', exec: 'real', accountId: null, market: 'spot', symbols: ['BTC/USDT'], tf: '4h', endAction: 'close', fee: '0,1' });
    expect(g.grid).toMatchObject({ lower: '93,12', upper: '108,9', grids: '10', spacing: 'arithmetic', direction: 'long', trigger: '' });
    expect(initialForm(seed, 'premium').endAction).toBe('finish');
    expect(initialForm({ ...seed, kind: 'stocks', symbol: 'AAPL' }, 'premium').market).toBe('stock');
    // Without a range: ±8% around the price.
    expect(defaultGrid({ ...seed, low: null, high: null })).toMatchObject({ lower: 93.26, upper: 109.48 });
  });

  it('reads the typed numbers: a comma, spaces, empty optional fields; says what is wrong in Romanian', () => {
    expect(readNum(' 1 234,5 ')).toBe(1234.5);
    expect(readNum('')).toBeNull();
    expect(readNum('abc')).toBeNaN();
    expect(numText(0.1 + 0.2)).toBe('0,3');
    const f = onAccount(seed, 'grid');
    const ok = toInput(f, Date.parse('2026-10-21T12:00:00Z'));
    expect(ok.error).toBeNull();
    expect(ok.input).toMatchObject({ strategy: 'grid', maxAmount: 1000, leverage: 1, fee: 0.1, startsAt: null, endsAt: null, grid: { lower: 93.12, upper: 108.9, grids: 10, trigger: null, stopBelow: null } });
    expect(toInput({ ...f, maxAmount: '' }).error).toBe('Suma maximă: lipsește.');
    expect(toInput({ ...f, grid: { ...f.grid, grids: 'zece' } }).error).toBe('Grilele: nu e un număr.');
    expect(toInput({ ...f, grid: { ...f.grid, lower: '120' } }).error).toBe('Limita de sus trebuie să fie peste cea de jos.');
    const p = onAccount(seed, 'premium');
    expect(toInput({ ...p, premium: { ...p.premium, weights: { ...p.premium.weights, area: '' } } }).error).toBe('Ponderea „Aria”: lipsește.');
    expect(toInput({ ...p, premium: { ...p.premium, cooldownMin: '' } }).error).toBe('Pauza după o pierdere: lipsește.');
  });

  it('a start in the past is now; the end must come after it; leverage on futures (FIX-PAPERLEV: on a Paper Trading profile everywhere)', () => {
    const now = Date.parse('2026-10-21T12:00:00Z');
    const f = onAccount(seed, 'dca');
    expect(toInput({ ...f, startsAt: localInput(now - 60_000) }, now).input?.startsAt).toBeNull();
    expect(toInput({ ...f, startsAt: localInput(now + 3_600_000) }, now).input?.startsAt).toBe(Math.floor((now + 3_600_000) / 60_000) * 60_000);
    expect(toInput({ ...f, startsAt: '' }, now).error).toBe('Începutul: alege data și ora.');
    expect(toInput({ ...f, startsAt: localInput(now + 7_200_000), endsAt: localInput(now + 3_600_000) }, now).error).toBe('Sfârșitul trebuie să fie după început.');
    expect(toInput({ ...f, leverage: '7' }, now).input?.leverage).toBe(1);
    expect(toInput({ ...f, ...marketPatch(f, 'futures'), leverage: '7' }, now).input?.leverage).toBe(7);
    // Spot starts at 1×, futures at 3×; on a profile, spot keeps its leverage and margin, and a short.
    expect(f.leverage).toBe('1');
    expect(marketPatch(f, 'futures')).toMatchObject({ market: 'futures', leverage: '3' });
    expect(toInput({ ...f, leverage: '7', marginMode: 'cross' }, now, true).input).toMatchObject({ market: 'spot', leverage: 7, marginMode: 'cross' });
    const p = onAccount(seed, 'premium');
    expect(marketPatch({ ...p, premium: { ...p.premium, direction: 'both' } }, 'spot', true)).toEqual({ market: 'spot' });
    expect(marketPatch({ ...p, premium: { ...p.premium, direction: 'both' } }, 'spot').premium?.direction).toBe('long');
  });

  it('leaving futures makes every strategy long; a bot read back gives the same settings', () => {
    const p = onAccount(seed, 'premium');
    const fut = { ...p, ...marketPatch(p, 'futures'), premium: { ...p.premium, direction: 'both' as const } };
    expect(toInput(fut).input).toMatchObject({ market: 'futures', premium: { direction: 'both' } });
    expect(toInput({ ...fut, ...marketPatch(fut, 'spot') }).input).toMatchObject({ market: 'spot', premium: { direction: 'long' } });
    const input = toInput(onAccount(seed, 'dca')).input!;
    const back = toInput(formOf(input)).input;
    expect(back).toEqual(input);
  });

  it('FD-BOTPCT: Slingshot by default; "Risc / câștig" is two percents from the entry, the ratio shown as 1:x', () => {
    const p = onAccount(seed, 'premium');
    expect(p.premium).toMatchObject({ levels: 'slingshot', slPct: '1', tpPct: '2' });
    for (const k of ['sl', 'tp', 'rrRisk', 'rrReward', 'minRr']) expect(k in p.premium).toBe(false);
    const pct = { ...p, premium: { ...p.premium, levels: 'percent' as const, slPct: '1,5', tpPct: '3' } };
    const input = toInput(pct).input!;
    expect(input).toMatchObject({ premium: { levels: 'percent', slPct: 1.5, tpPct: 3 } });
    expect(formOf(input).premium).toMatchObject({ slPct: '1,5', tpPct: '3' });
    expect(ratioOf('1', '2')).toBe('1:2');
    expect(ratioOf('1,5', '2')).toBe('1:1,33');
    expect(ratioOf('', '2')).toBe('—');
    expect(ratioOf('0', '2')).toBe('—');
    expect(toInput({ ...pct, premium: { ...pct.premium, tpPct: '' } }).error).toBe('Take profit-ul: lipsește.');
    // The percents hidden by "Slingshot", emptied or wrong before, do not block the save: a valid one stays, else the default.
    expect(toInput({ ...p, premium: { ...p.premium, slPct: '', tpPct: '0' } }).input).toMatchObject({ premium: { levels: 'slingshot', slPct: 1, tpPct: 2 } });
    expect(toInput({ ...p, premium: { ...p.premium, slPct: '3', tpPct: '4' } }).input).toMatchObject({ premium: { slPct: 3, tpPct: 4 } });
  });

  it('FD-BOTDIR: a threshold per side, 50 by default; the hidden one does not block the save; the sentence under them', () => {
    const p = onAccount(seed, 'premium');
    expect(p.premium).toMatchObject({ longMin: '50', shortMax: '50' });
    expect('minScore' in p.premium).toBe(false);
    // Long only: the short's threshold is hidden; emptied or wrong, its default; valid, kept.
    expect(toInput({ ...p, premium: { ...p.premium, shortMax: '' } }).input).toMatchObject({ premium: { longMin: 50, shortMax: 50 } });
    expect(toInput({ ...p, premium: { ...p.premium, shortMax: '2,5' } }).input).toMatchObject({ premium: { shortMax: 50 } });
    expect(toInput({ ...p, premium: { ...p.premium, shortMax: '30' } }).input).toMatchObject({ premium: { shortMax: 30 } });
    expect(toInput({ ...p, premium: { ...p.premium, longMin: '' } }).error).toBe('Scorul minim pentru long: lipsește.');
    const futures = { ...p, market: 'futures' as const, leverage: '3' };
    expect(toInput({ ...futures, premium: { ...p.premium, direction: 'short', longMin: 'x', shortMax: '40' } }).input).toMatchObject({ premium: { longMin: 50, shortMax: 40 } });
    expect(toInput({ ...futures, premium: { ...p.premium, direction: 'both', shortMax: '' } }).error).toBe('Scorul maxim pentru short: lipsește.');
    expect(toInput({ ...futures, premium: { ...p.premium, direction: 'both', shortMax: '101' } }).error).toBe('Scorul maxim pentru short: cel mult 100');
    const both = toInput({ ...futures, premium: { ...p.premium, direction: 'both', longMin: '39', shortMax: '61' } }).input!;
    expect(both).toMatchObject({ premium: { longMin: 39, shortMax: 61 } });
    expect(formOf(both).premium).toMatchObject({ longMin: '39', shortMax: '61' });
    expect(zoneText({ direction: 'long', longMin: '50', shortMax: '50' })).toBe('Long de la scorul 50 în sus.');
    expect(zoneText({ direction: 'short', longMin: '50', shortMax: '45' })).toBe('Short de la scorul 45 în jos.');
    expect(zoneText({ direction: 'both', longMin: '39', shortMax: '61' })).toBe('Long de la scorul 39 în sus, short de la 61 în jos: între 39 și 61 pot intra amândouă.');
    expect(zoneText({ direction: 'both', longMin: '55', shortMax: '45' })).toBe('Long de la scorul 55 în sus, short de la 45 în jos: peste 45 și sub 55, botul nu intră.');
    expect(zoneText({ direction: 'both', longMin: '50', shortMax: '50' })).toBe('Long de la scorul 50 în sus, short de la 50 în jos: la 50 pot intra amândouă.');
    expect(zoneText({ direction: 'both', longMin: '', shortMax: '2,5' })).toBe('Long de la scorul — în sus, short de la — în jos.');
    expect(zoneText({ direction: 'long', longMin: '101', shortMax: '50' })).toBe('Long de la scorul — în sus.');
  });

  it('FIX-AREASCORE, FIX-WEIGHTS100: off, the greyed thresholds and weights never block the save; the weights’ total', () => {
    const p = onAccount(seed, 'premium');
    expect(p.premium.areaVeto).toBe(true);
    const off = { ...p, premium: { ...p.premium, areaVeto: false, longMin: '', shortMax: '200', weights: { ...p.premium.weights, day: 'x' } } };
    expect(toInput(off).input).toMatchObject({ premium: { areaVeto: false, longMin: 50, shortMax: 50, weights: { day: 20 } } });
    // On, the same values are errors.
    expect(toInput({ ...off, premium: { ...off.premium, areaVeto: true } }).error).toContain('Scorul minim pentru long: lipsește.');
    expect(weightsTotal(p.premium.weights)).toBe(100);
    expect(weightsTotal({ ...p.premium.weights, day: '30' })).toBe(110);
    expect(weightsTotal({ ...p.premium.weights, day: '' })).toBeNull();
  });

  it('FD-BOTBREAKEVEN: „Ieși la prețul de intrare” off by default, 0,5%; off, the greyed percent never blocks the save; on, it is checked; read back the same', () => {
    const p = onAccount(seed, 'premium');
    expect(p.premium).toMatchObject({ exitAtEntry: false, exitAtEntryPct: '0,5' });
    expect(toInput(p).input).toMatchObject({ premium: { exitAtEntry: false, exitAtEntryPct: 0.5 } });
    expect(toInput({ ...p, premium: { ...p.premium, exitAtEntryPct: 'abc' } }).input).toMatchObject({ premium: { exitAtEntry: false, exitAtEntryPct: 0.5 } });
    expect(toInput({ ...p, premium: { ...p.premium, exitAtEntryPct: '0,8' } }).input).toMatchObject({ premium: { exitAtEntryPct: 0.8 } });
    const on = { ...p, premium: { ...p.premium, exitAtEntry: true, exitAtEntryPct: '0,7' } };
    const input = toInput(on).input!;
    expect(input).toMatchObject({ premium: { exitAtEntry: true, exitAtEntryPct: 0.7 } });
    expect(formOf(input).premium).toMatchObject({ exitAtEntry: true, exitAtEntryPct: '0,7' });
    expect(toInput({ ...on, premium: { ...on.premium, exitAtEntryPct: '' } }).error).toBe('Profitul după care iese la intrare: lipsește.');
    expect(toInput({ ...on, premium: { ...on.premium, exitAtEntryPct: 'abc' } }).error).toBe('Profitul după care iese la intrare: nu e un număr.');
    expect(toInput({ ...on, premium: { ...on.premium, exitAtEntryPct: '0,05' } }).error).toBe('Profitul după care iese la intrare: cel puțin 0,1');
    // "Risc / câștig": under the take profit; "Slingshot": its take profit differs from signal to signal, nothing to check.
    const pct = { ...on, premium: { ...on.premium, levels: 'percent' as const, slPct: '1', tpPct: '2', exitAtEntryPct: '2' } };
    expect(toInput(pct).error).toBe('Profitul după care iese la intrare (2%) trebuie să fie sub take profit (2%): altfel take profit-ul închide tranzacția înainte.');
    expect(toInput({ ...pct, premium: { ...pct.premium, exitAtEntryPct: '1,9' } }).error).toBeNull();
    expect(toInput({ ...pct, premium: { ...pct.premium, levels: 'slingshot' } }).error).toBeNull();
  });

  it('FD-NEWSWIN: the minutes before important economic news, named so in the errors; 0 turns it off', () => {
    const p = onAccount(seed, 'premium');
    expect(p.premium.newsWindowMin).toBe('60');
    expect(toInput({ ...p, premium: { ...p.premium, newsWindowMin: '' } }).error).toBe('Minutele dinaintea știrilor economice importante: lipsește.');
    expect(toInput({ ...p, premium: { ...p.premium, newsWindowMin: '721' } }).error).toBe('Minutele dinaintea știrilor economice importante: cel mult 720');
    expect(toInput({ ...p, premium: { ...p.premium, newsWindowMin: '0' } }).input).toMatchObject({ premium: { newsWindowMin: 0 } });
  });
});

describe('FD-BOTEDIT: the form of a bot being edited', () => {
  it("is the bot's settings; a scheduled bot keeps its start in the form, a started one has none to change", () => {
    const now = Date.parse('2026-11-10T09:00:00Z');
    const f = onAccount(seed, 'dca');
    const input = toInput({ ...f, startsAt: localInput(now + 3_600_000) }, now).input!;
    expect(editForm({ input, status: 'scheduled', startsAt: input.startsAt! }, now).startsAt).toBe(localInput(now + 3_600_000));
    expect(editForm({ input: { ...input, startsAt: now - 60_000 }, status: 'running', startsAt: now - 60_000 }, now).startsAt).toBeNull();
    // A start that passed while the form was closed: now.
    expect(editForm({ input, status: 'scheduled', startsAt: now - 1 }, now).startsAt).toBeNull();
    expect(editForm({ input, status: 'running', startsAt: input.startsAt! }, now)).toEqual(formOf(input));
  });

  it('a symbol taken out leaves „Tranzacții deschise odată” as typed (FIX-BOTBUDGET: a maximum)', () => {
    const p = onAccount(seed, 'premium');
    const three = { ...p, symbols: ['BTC/USDT', 'ETH/USDT', 'SOL/USDT'], premium: { ...p.premium, maxOpen: '3' } };
    expect(withoutSymbol(three, 'ETH/USDT')).toEqual({ symbols: ['BTC/USDT', 'SOL/USDT'] });
    // The last one: nothing to bring down to (the form says a symbol is missing).
    expect(withoutSymbol({ ...p, symbols: ['BTC/USDT'] }, 'BTC/USDT')).toEqual({ symbols: [] });
  });
});

describe('FIX-BOTMARGIN: the margin of a futures bot', () => {
  it('Isolated by default; Cross when chosen, read back the same; off futures always Isolated', () => {
    const f = onAccount(seed, 'premium');
    expect(f.marginMode).toBe('isolated');
    const fut = { ...f, ...marketPatch(f, 'futures') };
    expect(toInput(fut).input?.marginMode).toBe('isolated');
    const cross = toInput({ ...fut, marginMode: 'cross' }).input!;
    expect(cross.marginMode).toBe('cross');
    expect(formOf(cross).marginMode).toBe('cross');
    expect(toInput(formOf(cross)).input).toEqual(cross);
    // Back to spot with Cross left in the form: nothing to choose there.
    expect(toInput({ ...fut, marginMode: 'cross', ...marketPatch(fut, 'spot') }).input).toMatchObject({ market: 'spot', marginMode: 'isolated' });
  });
});

describe('FD-VWAPBOT: the VWAP bot in the form', () => {
  it('starts on 1m when the chart’s timeframe has no session VWAP; its settings read; the hidden percents kept valid', () => {
    const v = { ...initialForm({ ...seed, tf: '1d' }, 'vwap'), accountId: 7 };
    expect(v).toMatchObject({ strategy: 'vwap', name: 'BTC/USDT · VWAP', tf: '1m' });
    expect(initialForm(seed, 'vwap').tf).toBe('4h');
    const r = toInput(v, Date.parse('2026-12-02T12:00:00Z'));
    expect(r.error).toBeNull();
    expect(r.input).toMatchObject({ strategy: 'vwap', tf: '1m', vwap: { levels: 'vwap', afterBand: false, dayTrend: false, weights: { day: 20, area: 30, general: 15, symbol: 15, vwap: 20 } } });
    // With „VWAP” the percents are not shown: a wrong one does not block the save.
    expect(toInput({ ...v, vwap: { ...v.vwap, slPct: 'x', tpPct: '' } }).error).toBeNull();
    // With „Risc / câștig” they are read; with „Ieșire după bandă” the take profit's is not.
    expect(toInput({ ...v, vwap: { ...v.vwap, levels: 'percent', tpPct: '' } }).error).toBe('Take profit-ul: lipsește.');
    expect(toInput({ ...v, vwap: { ...v.vwap, levels: 'percent', afterBand: true, tpPct: '' } }).error).toBeNull();
    expect(toInput({ ...v, tf: '1d' }).error).toBe('VWAP-ul de sesiune: alege un timeframe de cel mult 4h (pe 1d are o singură lumânare pe zi).');
    expect(weightsTotal(v.vwap.weights)).toBe(100);
    expect(weightsTotal({ ...v.vwap.weights, vwap: '30' })).toBe(110);
  });

  it('an existing VWAP bot’s form, and a copy of it', () => {
    const v = { ...initialForm(seed, 'vwap'), accountId: 7 };
    const input = toInput({ ...v, vwap: { ...v.vwap, afterBand: true, dayTrend: true } }).input!;
    const f = formOf(input);
    expect(f.strategy).toBe('vwap');
    expect(f.vwap).toMatchObject({ afterBand: true, dayTrend: true, levels: 'vwap' });
    expect(toInput(f).input).toEqual(input);
  });
});
