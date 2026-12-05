// FD-LAYOUTPROFILES §3–§5: the profiles of the Charts screen, each account's, one row each: saved as, replaced (its
// name too), saved, renamed (never over another), deleted; at most 20; one a newer Sentiq saved reads as null.
import { describe, expect, it } from 'vitest';
import { testDb } from '../test/db.ts';
import { ValidationError } from '../settings.ts';
import { ConflictError, NotFoundError } from '../http/errors.ts';
import { ProfileService } from './profiles.ts';
import { PROFILE_MAX, type ProfileLayout } from '../../shared/layout-profiles.ts';

const own = { charts: { showPositions: true, showLma: true, showSlingshot: true, slingshotHidden: false, lmaHidden: false, showVwap: false, vwapHidden: false, legendCollapsed: false, lmaPane: 0.25, paneOrder: [] }, studies: [] };
const one = (symbol: string): ProfileLayout => ({ id: '1-1', cells: [{ symbol, tf: '1h', own }], active: 0 });
const two: ProfileLayout = { id: '2-1', cells: [{ symbol: 'BTC/USDT', tf: '5m', own }, { symbol: 'stock:AAPL', tf: '1d', own }], active: 1 };

describe('the layout profiles', () => {
  it('saved as, listed by name, replaced only when asked, saved, renamed, deleted; another account sees none of them', async () => {
    const db = await testDb();
    const s = new ProfileService(db, () => 1000);
    await db.run("INSERT INTO users(email, name, role, created_at) VALUES (N'ana@example.com', N'Ana', N'user', 1)");
    const a = await s.create(1, 'Scalp', two, false);
    const b = await s.create(1, 'ălt', one('ETH/USDT'), false);
    expect(b.profiles.map((p) => p.name)).toEqual(['ălt', 'Scalp']);
    expect(b.profiles.find((p) => p.id === a.id)?.layout).toEqual(two);
    // The same name (another case): refused, or replaced with its new name, in the same row.
    await expect(s.create(1, 'SCALP', one('SOL/USDT'), false)).rejects.toEqual(new ConflictError('Există deja profilul „Scalp”.'));
    const r = await s.create(1, 'SCALP', one('SOL/USDT'), true);
    expect(r.id).toBe(a.id);
    expect(r.profiles.find((p) => p.id === a.id)).toMatchObject({ name: 'SCALP', layout: one('SOL/USDT') });
    // „Salvează”: the charts, the name kept.
    const saved = await s.save(1, a.id, two);
    expect(saved.profiles.find((p) => p.id === a.id)).toMatchObject({ name: 'SCALP', layout: two });
    // Renamed: never over another's name; its own name in another case is fine.
    await expect(s.rename(1, a.id, 'ĂLT')).rejects.toEqual(new ConflictError('Există deja profilul „ălt”.'));
    expect((await s.rename(1, a.id, 'scalp')).profiles.map((p) => p.name)).toEqual(['ălt', 'scalp']);
    // Ana's: none of the admin's, and she cannot reach them.
    expect((await s.list(2)).profiles).toEqual([]);
    await expect(s.save(2, a.id, two)).rejects.toBeInstanceOf(NotFoundError);
    await expect(s.rename(2, a.id, 'x')).rejects.toBeInstanceOf(NotFoundError);
    expect((await s.remove(2, a.id)).profiles).toEqual([]);
    expect((await s.list(1)).profiles).toHaveLength(2);
    // Deleted (twice is the same); gone, it can no longer be saved.
    expect((await s.remove(1, a.id)).profiles.map((p) => p.name)).toEqual(['ălt']);
    expect((await s.remove(1, a.id)).profiles).toHaveLength(1);
    await expect(s.save(1, a.id, two)).rejects.toEqual(new NotFoundError('Profilul nu mai există.'));
  });

  it('at most 20 (replacing one still works); a stored layout this version cannot read comes as null', async () => {
    const db = await testDb();
    const s = new ProfileService(db);
    for (let i = 0; i < PROFILE_MAX; i++) await s.create(1, `P${i}`, one('BTC/USDT'), false);
    await expect(s.create(1, 'Nou', one('BTC/USDT'), false)).rejects.toEqual(new ValidationError('Ai deja 20 de profiluri: șterge unul ca să salvezi altul.'));
    expect((await s.create(1, 'p3', two, true)).profiles).toHaveLength(PROFILE_MAX);
    await db.run("UPDATE chart_profiles SET data = N'{\"id\":\"10-1\",\"cells\":[],\"active\":0}' WHERE name = N'P4'");
    const list = (await s.list(1)).profiles;
    expect(list.find((p) => p.name === 'P4')?.layout).toBeNull();
    expect(list.find((p) => p.name === 'p3')?.layout).toEqual(two);
  });
});
