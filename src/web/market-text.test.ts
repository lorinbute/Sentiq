// FD-MARKETMOVE: the market's reaction in words on the Today card.
import { describe, expect, it } from 'vitest';
import type { MarketPart } from '../shared/api-types.ts';
import { zonedTimeToUtc } from '../shared/time.ts';
import { marketLine, marketShown, marketWhen, partShown, partSource, sharePct, signedPct } from './market-text.ts';

const TZ = 'Europe/Bucharest';
const part = (o: Partial<MarketPart> = {}): MarketPart => ({
  area: 'stocks',
  day: '2026-11-20',
  live: true,
  closedAt: null,
  indices: [
    { id: '^SPX', name: 'S&P 500', changePct: -1.999, typicalPct: 0.51, z: -3.92 },
    { id: '^NDX', name: 'Nasdaq 100', changePct: -3.738, typicalPct: 0.837, z: -4.46 },
  ],
  move: -4.19,
  threshold: 0,
  excess: -4.19,
  sentiment: -0.78,
  value: 7.59,
  strength: 0.74,
  decay: 1,
  share: 0.74,
  news: 40.3,
  newsCount: 12,
  weight: 120,
  dayShare: 0.68,
  ...o,
});

describe('the market reaction in words (FD-MARKETMOVE)', () => {
  it('during the session', () => {
    expect(marketLine(part(), TZ, zonedTimeToUtc('2026-11-20', TZ, 19))).toBe(
      'Piața acum: S&P 500 −2,00%, Nasdaq 100 −3,74%, de 3,9 și 4,5 ori mișcarea unei zile obișnuite. Reacția pieței (7.6) are 74% din scorul Acțiunilor; din știri singure ar fi 40.3.',
    );
  });

  it('after the close: today, or the day of the last session; its share falling', () => {
    const closedAt = zonedTimeToUtc('2026-11-19', 'America/New_York', 16);
    const m = part({ live: false, closedAt, decay: 0.17, share: 0.12, day: '2026-11-19' });
    expect(marketLine(m, TZ, zonedTimeToUtc('2026-11-19', TZ, 23, 30))).toMatch(/^La închiderea de azi: /);
    expect(marketLine(m, TZ, zonedTimeToUtc('2026-11-20', TZ, 9))).toMatch(/^La închiderea de joi, 19 noiembrie: .* mai are 12% din scorul Acțiunilor \(până la ședința următoare\); /);
  });

  it('crypto (FIX-CRYPTOMOVE): the coins of the lists by their mean, against a normal day of ±3%', () => {
    const coin = (id: string, changePct: number) => ({ id, name: id, changePct, typicalPct: 3, z: changePct / 3 });
    const list = [coin('BTC', -4.85), coin('ETH', -7.64), coin('SOL', -5.84), coin('INJ', -8.27)];
    const c = part({ area: 'crypto', from: 'lists', indices: list, move: -2.217, threshold: 1, excess: -1.217, value: 28, share: 0.45, news: 26 });
    const when = zonedTimeToUtc('2026-11-20', TZ, 19);
    expect(marketLine(c, TZ, when)).toBe(
      'Crypto în ultimele 24 de ore: media celor 4 monede din listele tale −6,65%, de 2,2 ori o zi obișnuită (±3%). Reacția pieței (28.0) are 45% din scorul Crypto; din știri singure ar fi 26.0.',
    );
    // A normal day: shown, weighing nothing.
    const calm = part({ area: 'crypto', from: 'lists', indices: [coin('BTC', 3.5), coin('INJ', -1.33)], move: 0.36, threshold: 1, excess: 0, value: 50, share: 0, weight: 0, news: 30.7 });
    expect(marketShown(calm)).toBe(true);
    expect(marketLine(calm, TZ, when)).toBe('Crypto în ultimele 24 de ore: media celor 2 monede din listele tale +1,09%, în limitele unei zile obișnuite (±3%): reacția pieței nu contează.');
    // Without coins of their own: BTC and ETH by name; one coin of their own by name.
    const dflt = part({ area: 'crypto', from: 'default', indices: [coin('BTC', 3.5), coin('ETH', 5.34)], move: 1.47, threshold: 1, excess: 0.47, value: 58, share: 0.24, news: 30.7 });
    expect(marketLine(dflt, TZ, when)).toMatch(/^Crypto în ultimele 24 de ore: BTC \+3,50%, ETH \+5,34%, media \+4,42%, de 1,5 ori o zi obișnuită \(±3%\)\. Reacția pieței \(58\.0\) are 24% /);
    expect(marketLine(part({ ...calm, indices: [coin('SOL', 2)] }), TZ, when)).toMatch(/^Crypto în ultimele 24 de ore: SOL \+2,00%, singura monedă din listele tale, în limitele/);
    // In the shadow of the day before: the move from its peak, and the plain 24 hours.
    const shade = part({ ...c, indices: [{ ...coin('BTC', -4.1), dayPct: 3.36 }, { ...coin('INJ', -2.12), dayPct: -2.12 }] });
    expect(marketLine(shade, TZ, when)).toMatch(/^Crypto în ultimele 24 de ore: media celor 2 monede din listele tale −3,11%, sub vârful ultimelor 7 zile \(în 24 h \+0,62%\), de 2,2 ori /);
  });

  it('FIX-STOCKSHADOW: the indices under the day before\'s peak; FIX-MARKETFIRST: a part without news yet', () => {
    const shade = part({
      indices: [
        { id: '^SPX', name: 'S&P 500', changePct: -6.81, dayPct: -3.7, typicalPct: 0.51, z: -13.3 },
        { id: '^NDX', name: 'Nasdaq 100', changePct: -9.8, dayPct: -5.61, typicalPct: 0.85, z: -11.5 },
      ],
    });
    expect(marketLine(shade, TZ, zonedTimeToUtc('2026-11-20', TZ, 19))).toMatch(
      /^Piața acum: S&P 500 −6,81%, Nasdaq 100 −9,80%, sub vârful ultimelor 7 zile \(de la închiderea anterioară: S&P 500 −3,70%, Nasdaq 100 −5,61%\), de 13,3 și 11,5 ori /,
    );
    expect(marketLine(part({ newsCount: 0 }), TZ, zonedTimeToUtc('2026-11-20', TZ, 19))).toMatch(/are 74% din scorul Acțiunilor; încă nicio știre azi\.$/);
    // FIX-EXTSCORE: the pre-market's, the after-hours' price; once silent, the after-hours of the day.
    expect(marketWhen(part({ live: true, session: 'pre' }), TZ, zonedTimeToUtc('2026-11-23', TZ, 11))).toBe('Pre-market acum');
    expect(marketWhen(part({ live: true, session: 'post' }), TZ, zonedTimeToUtc('2026-11-20', TZ, 23, 30))).toBe('After-hours acum');
    expect(marketWhen(part({ live: false, session: 'post', closedAt: zonedTimeToUtc('2026-11-20', TZ, 23) }), TZ, zonedTimeToUtc('2026-11-22', TZ, 12))).toMatch(/^La after-hours de vineri/);
    // FIX-HALFSHADOW: half the day's move, half the move from the peak.
    const half = part({
      indices: [
        { id: '^SPX', name: 'S&P 500', changePct: -0.34, dayPct: 4.13, peakPct: -4.81, typicalPct: 0.51, z: -0.67 },
        { id: '^NDX', name: 'Nasdaq 100', changePct: 0.77, dayPct: 6.42, peakPct: -4.88, typicalPct: 0.84, z: 0.92 },
      ],
    });
    expect(marketLine(half, TZ, zonedTimeToUtc('2026-11-23', TZ, 17))).toMatch(
      /^Piața acum: S&P 500 −0,34%, Nasdaq 100 \+0,77% \(jumătate ziua: \+4,13%, \+6,42%; jumătate de la vârful ultimelor 7 zile: −4,81%, −4,88%\), /,
    );
  });

  it('signs and shares; a reaction under 1% is not shown', () => {
    expect([signedPct(1.31), signedPct(-0.004), signedPct(0)]).toEqual(['+1,31%', '0,00%', '0,00%']);
    expect([sharePct(0.004), sharePct(0.735)]).toEqual(['sub 1%', '74%']);
    expect([marketShown(null), marketShown(part({ share: 0.004 })), marketShown(part())]).toEqual([false, false, true]);
  });
});

describe('a part on the card (FIX-MARKETFIRST, FIX-CARRY)', () => {
  it('its news, the market, the day before’s, or nothing yet', () => {
    const b = { index: 33.8, raw: 0, weight: 0, count: 0 };
    expect([partSource({ ...b, count: 12 }), partSource({ ...b, market: true }), partSource({ ...b, prior: 33.8 }), partSource(b)]).toEqual(['12 știri', 'reacția pieței', 'ca ieri', '0 știri']);
    expect([partShown({ ...b, count: 1 }), partShown({ ...b, market: true }), partShown({ ...b, prior: 33.8 }), partShown(b)]).toEqual([true, true, true, false]);
  });
});
