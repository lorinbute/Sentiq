// FIX-CRYPTOMOVE: the crypto coins of the users' watch lists, for the crypto part's market reaction.
import { describe, expect, it } from 'vitest';
import { testDb } from '../test/db.ts';
import { WatchlistService } from './service.ts';
import { cryptoWatch, watchedCoins } from './crypto.ts';

describe("the coins of the users' watch lists (FIX-CRYPTOMOVE)", () => {
  it('only coins, each once, in the order of the lists; a disabled user has none', async () => {
    const db = await testDb();
    await db.run("INSERT INTO users(email, name, role, created_at) VALUES (N'ana@example.com', N'Ana', N'user', 1), (N'dan@example.com', N'Dan', N'user', 1)");
    const w = new WatchlistService(db, () => 1_000);
    const first = await w.firstListId(2);
    await w.add(2, first, { kind: 'crypto', coin: 'SOL', quote: 'USDT', aliases: [] });
    await w.add(2, first, { kind: 'stock', coin: 'NVDA', name: 'NVIDIA' });
    await w.add(2, first, { kind: 'index', coin: '^SPX' });
    const second = (await w.create(2, 'Alte')).id;
    await w.add(2, second, { kind: 'crypto', coin: 'RENDER', quote: 'USDT', aliases: [] });
    // In two lists: once.
    await w.add(2, second, { kind: 'crypto', coin: 'SOL', quote: 'USDT', aliases: [] });
    const third = await w.firstListId(3);
    await w.add(3, third, { kind: 'crypto', coin: 'JUP', quote: 'USDT', aliases: [] });
    expect((await cryptoWatch(db, 2)).get(2)).toEqual(['SOL', 'RENDER']);
    expect([...(await cryptoWatch(db)).keys()].sort()).toEqual([2, 3]);
    expect((await watchedCoins(db)).sort()).toEqual(['JUP', 'RENDER', 'SOL']);
    await db.run('UPDATE users SET disabled_at = 5 WHERE id = 3');
    expect((await watchedCoins(db)).sort()).toEqual(['RENDER', 'SOL']);
    // Taken out of every list: gone.
    await w.removeEverywhere(2, 'SOL');
    expect((await cryptoWatch(db, 2)).get(2)).toEqual(['RENDER']);
  });
});
