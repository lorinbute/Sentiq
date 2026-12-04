// FD-TVLAYOUT §3: each user's drawings of a chart's symbol, one row per symbol (TD-TVLAYOUT). A save replaces the
// symbol's drawings; none left deletes its row.
import type { Db } from '../db/database.ts';
import { ValidationError } from '../settings.ts';
import { DRAWING_SYMBOLS_MAX, drawingSchema, type Drawing } from '../../shared/drawings.ts';

export interface DrawingsView {
  symbol: string;
  drawings: Drawing[];
  updatedAt: number | null;
}

/** The drawings as stored: those that still parse (a newer Sentiq's kind is left out, never the whole symbol). */
export function readDrawings(data: string): Drawing[] {
  let raw: unknown;
  try {
    raw = JSON.parse(data);
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((d) => {
    const r = drawingSchema.safeParse(d);
    return r.success ? [r.data] : [];
  });
}

export class DrawingService {
  private readonly db: Db;
  private readonly now: () => number;

  constructor(db: Db, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
  }

  async get(userId: number, symbol: string): Promise<DrawingsView> {
    const r = await this.db.get<{ data: string; updated_at: number }>('SELECT data, updated_at FROM chart_drawings WHERE user_id = ? AND symbol = ?', [userId, symbol]);
    return { symbol, drawings: r ? readDrawings(r.data) : [], updatedAt: r ? Number(r.updated_at) : null };
  }

  /** `drawings` already validated (`drawingsSchema`). */
  async put(userId: number, symbol: string, drawings: Drawing[]): Promise<DrawingsView> {
    const at = this.now();
    await this.db.tx(async () => {
      if (drawings.length === 0) {
        await this.db.run('DELETE FROM chart_drawings WHERE user_id = ? AND symbol = ?', [userId, symbol]);
        return;
      }
      const data = JSON.stringify(drawings);
      const r = await this.db.run('UPDATE chart_drawings SET data = ?, updated_at = ? WHERE user_id = ? AND symbol = ?', [data, at, userId, symbol]);
      if (r.changes > 0) return;
      const n = (await this.db.get<{ n: number }>('SELECT count(*) AS n FROM chart_drawings WHERE user_id = ?', [userId]))?.n ?? 0;
      if (n >= DRAWING_SYMBOLS_MAX) throw new ValidationError(`Ai desene pe ${DRAWING_SYMBOLS_MAX} de simboluri: șterge-le de pe unul ca să desenezi pe altul`);
      await this.db.run('INSERT INTO chart_drawings(user_id, symbol, data, updated_at) VALUES (?, ?, ?, ?)', [userId, symbol, data, at]);
    });
    return { symbol, drawings, updatedAt: drawings.length ? at : null };
  }
}
