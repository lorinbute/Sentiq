// FIX-SETCACHE: a settings read that started before a save does not keep what it read in the cache (30 s); the next
// read gets the saved values. On a fake database in memory, one read held where it is until released.
import { describe, expect, it } from 'vitest';
import type { Db } from './db/database.ts';
import { SecretBox } from './secrets/crypto.ts';
import { SettingsService } from './settings.ts';

type Kind = 'user' | 'global';

/** The `settings` and `user_settings` rows; `hold` keeps the next read of a kind until released. */
class FakeDb {
  readonly settings = new Map<string, string>();
  readonly users = new Map<number, string>();
  reads = 0;
  private held: { kind: Kind; started: () => void; release: Promise<void> } | null = null;

  /** The next read of `kind` waits (with what it read) until `release()`. */
  holdNext(kind: Kind): { started: Promise<void>; release: () => void } {
    let release!: () => void;
    let started!: () => void;
    const startedP = new Promise<void>((r) => (started = r));
    this.held = { kind, started, release: new Promise<void>((r) => (release = r)) };
    return { started: startedP, release };
  }

  async get<T>(sql: string, params: unknown[] = []): Promise<T | undefined> {
    this.reads++;
    const kind: Kind | null = sql.includes('FROM user_settings') ? 'user' : sql.includes('FROM settings') ? 'global' : null;
    const value = kind === 'user' ? this.users.get(params[0] as number) : kind === 'global' ? this.settings.get(params[0] as string) : undefined;
    const row = (value === undefined ? undefined : { value }) as T | undefined;
    const h = this.held;
    if (h && h.kind === kind) {
      this.held = null;
      h.started();
      await h.release;
    }
    return row;
  }

  async run(sql: string, params: Record<string, unknown>): Promise<void> {
    if (sql.includes('user_settings')) this.users.set(params.u as number, params.v as string);
    else this.settings.set(params.k as string, params.v as string);
  }

  async all<T>(): Promise<T[]> {
    return [];
  }

  async tx<T>(fn: () => Promise<T>): Promise<T> {
    return fn();
  }
}

const setup = () => {
  const db = new FakeDb();
  const service = new SettingsService(db as unknown as Db, new SecretBox(Buffer.alloc(32, 9)), () => 1_000_000);
  return { db, service };
};

describe('FIX-SETCACHE: a read started before a save', () => {
  it('a user’s: it answers what it read; the next read (within the 30 s) has the saved values', async () => {
    const { db, service } = setup();
    const held = db.holdNext('user');
    const slow = service.forUser(7);
    await held.started;
    expect((await service.updateFor(7, false, { vwapInd: { nearBars: 45 } })).vwapInd.nearBars).toBe(45);
    held.release();
    expect((await slow).vwapInd.nearBars).toBe(30);
    expect((await service.forUser(7)).vwapInd.nearBars).toBe(45);
  });

  it('the global ones: an admin’s save over a held read; get() and every user’s read have the saved values', async () => {
    const { db, service } = setup();
    const held = db.holdNext('global');
    const slow = service.forUser(7);
    await held.started;
    await service.updateFor(1, true, { retentionDays: 120 });
    held.release();
    expect((await slow).retentionDays).toBe(90);
    expect((await service.get()).retentionDays).toBe(120);
    expect((await service.forUser(7)).retentionDays).toBe(120);
  });

  it('forget(user) over a held read: the next read is from the database', async () => {
    const { db, service } = setup();
    const held = db.holdNext('user');
    const slow = service.forUser(7);
    await held.started;
    db.users.set(7, JSON.stringify({ vwapInd: { nearBars: 50 } }));
    service.forget(7);
    held.release();
    await slow;
    expect((await service.forUser(7)).vwapInd.nearBars).toBe(50);
  });

  it('without writes the cache is used: one read of each row in the 30 s', async () => {
    const { db, service } = setup();
    await service.forUser(7);
    const after = db.reads;
    expect(after).toBe(2);
    await service.forUser(7);
    await service.get();
    expect(db.reads).toBe(after);
  });
});
