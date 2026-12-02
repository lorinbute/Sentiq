/**
 * FD-VWAPSIG, FD-VWAPIND: the NYSE's early closes (13:00) by its rules, for a day whose candles cannot tell (CNBC's bars
 * go on in the after-hours): the day after Thanksgiving (the fourth Thursday of November), Christmas Eve and 3 July when
 * they fall Monday–Thursday (a Friday one is the holiday observed for a Saturday 25 Dec / 4 Jul, closed). `day`: the New
 * York date, YYYY-MM-DD. Shared by the server (the bots, the scanner) and the chart ([DE] VWAP).
 */
export function earlyCloseDay(day: string): boolean {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  if (m === 11) {
    const first = new Date(Date.UTC(y, 10, 1)).getUTCDay();
    const thanksgiving = 1 + ((4 - first + 7) % 7) + 21;
    return d === thanksgiving + 1;
  }
  if ((m === 12 && d === 24) || (m === 7 && d === 3)) return wd >= 1 && wd <= 4;
  return false;
}

/** A regular session's close on an early-close day, in New York minutes (13:00). */
export const EARLY_CLOSE_MIN = 13 * 60;
