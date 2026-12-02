// FIX-BOT5S: eToro counts the requests of a user key in a rolling minute (about 60 reads, 120 market-data reads, fewer
// writes). With the bots and the pages reading every 5 s, what several of them ask at once is read once: an account's
// portfolio (`/pnl`, its positions with their PnL and its orders) kept `ETORO_PNL_TTL_MS`, shared by the bots (the
// trader) and the pages (the broker's portfolio); the rates of every instrument asked lately read together, in one
// request (at most 100 ids), kept `ETORO_RATES_TTL_MS`.

import { createHash } from 'node:crypto';

/** The key a user key's reads are shared by (its environment and a hash of it: never the key itself). */
export const etoroShareKey = (env: 'real' | 'demo', userKey: string): string => `${env}|${createHash('sha256').update(userKey).digest('hex').slice(0, 24)}`;

/** An account's portfolio read is shared this long (the bots and the pages read every 5 s). */
export const ETORO_PNL_TTL_MS = 4_000;
/** The rates read together are kept this long. */
export const ETORO_RATES_TTL_MS = 4_000;
/** An instrument stays in the shared rates read while asked within this. */
const RATES_WANTED_MS = 2 * 60_000;
/** eToro's most instruments in one rates request. */
const RATES_MAX_IDS = 100;

const pnl = new Map<string, { at: number; value: Promise<unknown> }>();

/** A portfolio read shared by key (environment and user key): the same answer within `ETORO_PNL_TTL_MS`, one at a time. */
export function sharedPnl(key: string, load: () => Promise<unknown>, now = Date.now()): Promise<unknown> {
  const kept = pnl.get(key);
  if (kept && now - kept.at < ETORO_PNL_TTL_MS) return kept.value;
  const value = load();
  pnl.set(key, { at: now, value });
  // A failed read is not kept (the next one asks again).
  value.catch(() => {
    if (pnl.get(key)?.value === value) pnl.delete(key);
  });
  while (pnl.size > 200) pnl.delete(pnl.keys().next().value as string);
  return value;
}

/** FIX-BOT5S: after an order or a change, the next read asks eToro again. */
export function forgetPnl(key: string): void {
  pnl.delete(key);
}

export interface SharedRate {
  price: number | null;
  /** eToro's time of the rate (ms), null without one. */
  at: number | null;
}

const wanted = new Map<string, Map<number, number>>();
const rates = new Map<string, { at: number; rows: Promise<Map<number, SharedRate>> }>();

/**
 * An instrument's rate from one request for every instrument this key asked for lately (`read` takes the ids, at most
 * 100, and gives their rates).
 */
export async function sharedRate(key: string, id: number, read: (ids: number[]) => Promise<Map<number, SharedRate>>, now = Date.now()): Promise<SharedRate> {
  const mine = wanted.get(key) ?? new Map<number, number>();
  wanted.set(key, mine);
  const known = mine.has(id);
  mine.set(id, now);
  for (const [k, t] of mine) if (now - t > RATES_WANTED_MS) mine.delete(k);
  const kept = rates.get(key);
  if (known && kept && now - kept.at < ETORO_RATES_TTL_MS) {
    const got = (await kept.rows.catch(() => null))?.get(id);
    if (got) return got;
  }
  const ids = [...mine.keys()].slice(-RATES_MAX_IDS);
  if (!ids.includes(id)) ids[0] = id;
  const rows = read(ids);
  rates.set(key, { at: now, rows });
  rows.catch(() => {
    if (rates.get(key)?.rows === rows) rates.delete(key);
  });
  return (await rows).get(id) ?? { price: null, at: null };
}

/** Tests: nothing kept. */
export function resetEtoroShared(): void {
  pnl.clear();
  wanted.clear();
  rates.clear();
}
