// FIX-CRYPTOMOVE: the crypto coins of the users' watch lists, whose moves make the crypto part's market reaction.
import type { Db } from '../db/database.ts';

/** A register row that is a coin (an older row has no kind: a coin). */
const CRYPTO = "(w.kind IS NULL OR w.kind NOT IN (N'stock', N'index'))";

/**
 * The crypto coins in each enabled user's lists (or one user's), each once, in the order of the lists. Only what is in
 * a list and in the register (the two agree, FD-WATCHLISTS §7).
 */
export async function cryptoWatch(db: Db, userId?: number): Promise<Map<number, string[]>> {
  const rows = await db.all<{ user_id: number; coin: string }>(
    `SELECT l.user_id, i.coin, MIN(l.position * 1000 + i.position) AS o
     FROM watch_list_items i
     JOIN watch_lists l ON l.id = i.list_id
     JOIN watchlist w ON w.user_id = l.user_id AND w.coin = i.coin
     JOIN users u ON u.id = l.user_id
     WHERE u.disabled_at IS NULL AND ${CRYPTO}${userId === undefined ? '' : ' AND l.user_id = ?'}
     GROUP BY l.user_id, i.coin
     ORDER BY l.user_id, o, i.coin`,
    userId === undefined ? [] : [userId],
  );
  const out = new Map<number, string[]>();
  for (const r of rows) {
    const list = out.get(r.user_id) ?? [];
    list.push(r.coin);
    out.set(r.user_id, list);
  }
  return out;
}

/** Every coin some user watches, each once. */
export async function watchedCoins(db: Db): Promise<string[]> {
  return [...new Set([...(await cryptoWatch(db)).values()].flat())];
}
