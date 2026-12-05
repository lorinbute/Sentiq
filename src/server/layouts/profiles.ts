// FD-LAYOUTPROFILES §3–§5 (TD-LAYOUTPROFILES §3): each user's named profiles of the Charts screen, a row each in
// `chart_profiles`. Every change is one row's (saved, renamed, deleted) and answers with the whole list, sorted.
import type { Db } from '../db/database.ts';
import { ValidationError } from '../settings.ts';
import { ConflictError, NotFoundError } from '../http/errors.ts';
import {
  PROFILE_GONE,
  PROFILE_MAX,
  PROFILES_FULL,
  profileLayoutSchema,
  profileTaken,
  sameProfileName,
  sortedProfiles,
  type ProfileLayout,
  type ProfilesView,
  type ProfileView,
} from '../../shared/layout-profiles.ts';

/** A stored layout; one this Sentiq does not read (a newer one saved it): null, the profile can only be renamed or deleted. */
export function readProfileLayout(data: string): ProfileLayout | null {
  try {
    const r = profileLayoutSchema.safeParse(JSON.parse(data));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

type Row = { id: number; name: string; data: string; updated_at: number };

export class ProfileService {
  private readonly db: Db;
  private readonly now: () => number;

  constructor(db: Db, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
  }

  async list(userId: number): Promise<ProfilesView> {
    const rows = await this.db.all<Row>('SELECT id, name, data, updated_at FROM chart_profiles WHERE user_id = ?', [userId]);
    const profiles: ProfileView[] = rows.map((r) => ({ id: Number(r.id), name: r.name, layout: readProfileLayout(r.data), updatedAt: Number(r.updated_at) }));
    return { profiles: sortedProfiles(profiles) };
  }

  /** „Salvează ca…”: a new profile; the same name as another (any case) is refused, or with `replace` that one is replaced (its name too). */
  async create(userId: number, name: string, layout: ProfileLayout, replace: boolean): Promise<ProfilesView & { id: number }> {
    const at = this.now();
    const data = JSON.stringify(layout);
    const id = await this.db.tx(async () => {
      const rows = await this.db.all<{ id: number; name: string }>('SELECT id, name FROM chart_profiles WHERE user_id = ?', [userId]);
      const same = rows.find((r) => sameProfileName(r.name, name));
      if (same && !replace) throw new ConflictError(profileTaken(same.name));
      if (same) {
        await this.db.run('UPDATE chart_profiles SET name = ?, data = ?, updated_at = ? WHERE id = ? AND user_id = ?', [name, data, at, same.id, userId]);
        return Number(same.id);
      }
      if (rows.length >= PROFILE_MAX) throw new ValidationError(PROFILES_FULL);
      const r = await this.db.run('INSERT INTO chart_profiles(user_id, name, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', [userId, name, data, at, at]);
      return r.lastInsertRowid;
    });
    return { ...(await this.list(userId)), id };
  }

  /** „Salvează”: the profile's charts replaced, its name kept. */
  async save(userId: number, id: number, layout: ProfileLayout): Promise<ProfilesView> {
    const r = await this.db.run('UPDATE chart_profiles SET data = ?, updated_at = ? WHERE id = ? AND user_id = ?', [JSON.stringify(layout), this.now(), id, userId]);
    if (r.changes === 0) throw new NotFoundError(PROFILE_GONE);
    return this.list(userId);
  }

  /** „Redenumește”: never over another profile's name (that one would be lost). */
  async rename(userId: number, id: number, name: string): Promise<ProfilesView> {
    await this.db.tx(async () => {
      const rows = await this.db.all<{ id: number; name: string }>('SELECT id, name FROM chart_profiles WHERE user_id = ?', [userId]);
      if (!rows.some((r) => Number(r.id) === id)) throw new NotFoundError(PROFILE_GONE);
      const other = rows.find((r) => Number(r.id) !== id && sameProfileName(r.name, name));
      if (other) throw new ConflictError(profileTaken(other.name));
      await this.db.run('UPDATE chart_profiles SET name = ?, updated_at = ? WHERE id = ? AND user_id = ?', [name, this.now(), id, userId]);
    });
    return this.list(userId);
  }

  /** „Șterge”: gone already (another tab, another device) is the same. */
  async remove(userId: number, id: number): Promise<ProfilesView> {
    await this.db.run('DELETE FROM chart_profiles WHERE id = ? AND user_id = ?', [id, userId]);
    return this.list(userId);
  }
}
