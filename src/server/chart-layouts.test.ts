// FD-CHARTOWN: the layouts of the Charts screen (each chart with its own indicators) are each account's, as TD-TVLAYOUT
// meant: a user saves theirs (no 403), the admin's are not theirs, and a bad chart's indicators are refused.
import { describe, expect, it } from 'vitest';
import { testDb } from './test/db.ts';
import { SecretBox } from './secrets/crypto.ts';
import { SettingsService, ValidationError } from './settings.ts';

const box = new SecretBox(Buffer.alloc(32, 7));
const rsi = { uid: 'rsi000001', id: 'rsi', inputs: {}, visible: true };

describe('the chart layouts, each account’s', () => {
  it('a user saves a layout with each chart’s indicators; the admin’s and the user’s stay apart', async () => {
    const db = await testDb();
    const settings = new SettingsService(db, box);
    await db.run("INSERT INTO users(email, name, role, created_at) VALUES (N'ana@example.com', N'Ana', N'user', 1)");
    const ana = {
      wide: {
        id: '2-1',
        cells: [
          { symbol: 'stock:ANT', tf: '1m', own: { charts: { showPositions: false }, studies: [rsi] } },
          { symbol: 'stock:ANT', tf: '5m', own: { charts: { showSlingshot: false }, studies: [] } },
        ],
        active: 0,
      },
    };
    const saved = await settings.updateFor(2, false, { chartLayouts: ana, charts: { showPositions: false }, studies: [rsi] });
    expect(saved.chartLayouts.wide.cells.map((c) => [c.tf, c.own?.charts.showPositions, c.own?.charts.showSlingshot, c.own?.studies.length])).toEqual([
      ['1m', false, true, 1],
      ['5m', true, false, 0],
    ]);
    await settings.updateFor(1, true, { chartLayouts: { wide: { id: '3-1', cells: [{ symbol: 'BTC/USDT', tf: '1h' }], active: 0 } } });
    expect((await settings.forUser(2)).chartLayouts.wide.id).toBe('2-1');
    expect((await settings.forUser(1)).chartLayouts.wide.id).toBe('3-1');
    // The global row does not carry them to anyone.
    expect((await settings.forUser(1)).chartLayouts.wide.cells[0]!.own).toBeUndefined();
    // A chart's indicators that do not parse are refused (the form shows why), the layout saved stays.
    const bad = { wide: { ...ana.wide, cells: [{ symbol: 'stock:ANT', tf: '1m', own: { charts: { lmaPane: 5 }, studies: [] } }] } };
    await expect(settings.updateFor(2, false, { chartLayouts: bad })).rejects.toBeInstanceOf(ValidationError);
    expect((await settings.forUser(2)).chartLayouts.wide.cells).toHaveLength(2);
  });

  it('stored, a chart’s indicators that no longer parse are dropped alone', async () => {
    const db = await testDb();
    const settings = new SettingsService(db, box);
    await db.run("INSERT INTO users(email, name, role, created_at) VALUES (N'bo@example.com', N'Bo', N'user', 1)");
    const stored = {
      chartLayouts: {
        wide: {
          id: '2-1',
          cells: [
            { symbol: 'stock:ANT', tf: '1m', own: { charts: { lmaPane: 5 }, studies: [] } },
            { symbol: 'stock:ANT', tf: '5m', own: { charts: {}, studies: [rsi] } },
          ],
          active: 1,
        },
      },
    };
    await db.run('INSERT INTO user_settings(user_id, value) VALUES (2, ?)', [JSON.stringify(stored)]);
    const l = (await settings.forUser(2)).chartLayouts.wide;
    expect(l.id).toBe('2-1');
    expect(l.cells.map((c) => c.tf)).toEqual(['1m', '5m']);
    expect(l.cells[0]!.own).toBeUndefined();
    expect(l.cells[1]!.own!.studies).toEqual([rsi]);
  });
});
