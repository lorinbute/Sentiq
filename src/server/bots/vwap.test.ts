// FIX-DAYCLOSE: „Doar în direcția zilei” on a share compares with yesterday's regular close, not the pre-market.
import { describe, expect, it } from 'vitest';
import type { Candle } from '../../shared/indicator/slingshot.ts';
import { SHARE_VWAP_ZONE, UTC_ZONE } from '../../shared/indicator/vwap.ts';
import { dayClose, runVwapStrategy } from '../../shared/indicator/vwap-strategy.ts';
import { regularSessionOf } from '../../shared/indicator/vwap-indicator.ts';
import { vwapCandidates } from './vwap.ts';

const MIN = 60_000;
const k = (t: number, c: number, h = c, l = c, o = c, v = 1): Candle => ({ t, o, h, l, c, v });
/** Yesterday's 15:59 close at 50, its after-hours at 200, today's pre-market at 300, then the session: a LONG on 09:40. */
function day(): Candle[] {
  const y = Date.UTC(2026, 11, 1, 20, 59);
  const open = Date.UTC(2026, 11, 2, 14, 30);
  // The pre-market with no volume: today's VWAP (from 04:00, FD-VWAPPRE) is the session's, only „yesterday” is looked at.
  const out = [k(y, 50), k(y + MIN, 200), k(open - 2 * MIN, 300, 300, 300, 300, 0), k(open - MIN, 300, 300, 300, 300, 0), k(open, 99, 114, 99)];
  for (let i = 1; i < 10; i++) out.push(k(open + i * MIN, 99));
  out.push(k(open + 10 * MIN, 100.2, 100.3, 99, 99));
  return out;
}

describe('the VWAP bot: yesterday\'s close', () => {
  it('a share: the last regular candle before the session (not the after-hours, not the pre-market)', () => {
    const cs = day();
    const v = runVwapStrategy({ candles: cs, closed: cs.length - 1, zone: SHARE_VWAP_ZONE, regular: regularSessionOf(SHARE_VWAP_ZONE) });
    const bar = cs.length - 1;
    expect(v.signals.at(-1)).toMatchObject({ side: 'long', bar });
    // Without the regular session: the candle before the day's start (04:00), the after-hours' 200.
    expect(dayClose(v, cs, bar)).toBe(200);
    expect(dayClose(v, cs, bar, regularSessionOf(SHARE_VWAP_ZONE))).toBe(50);
    const cfg = { direction: 'both' as const, dayTrend: true };
    // Above yesterday's 50: kept (with the pre-market's 300 it was refused).
    expect(vwapCandidates(v, cs, bar, cfg, 100.2, undefined, true, String, regularSessionOf(SHARE_VWAP_ZONE)).candidates).toHaveLength(1);
    expect(vwapCandidates(v, cs, bar, cfg, 100.2, undefined, true).refused).toHaveLength(1);
  });

  it('a coin: the candle before 00:00 UTC, every candle regular', () => {
    const t = Date.UTC(2026, 11, 2, 0, 0);
    const cs = [k(t - MIN, 70), k(t, 99, 114, 99), ...Array.from({ length: 9 }, (_, i) => k(t + (i + 1) * MIN, 99)), k(t + 10 * MIN, 100.2, 100.3, 99, 99)];
    const v = runVwapStrategy({ candles: cs, closed: cs.length - 1, zone: UTC_ZONE });
    expect(dayClose(v, cs, cs.length - 1, regularSessionOf(UTC_ZONE))).toBe(70);
  });
});
