// News listing with filters (FD §2.2). Filters affect only what is shown, never the daily sentiment.
import { stocksOf, type SymbolKinds } from './symbol-kinds.ts';
import { imagePath } from './news-image.ts';
import type { FilterIndexId } from '../../shared/stock-indices.ts';
import { stockScopeSql, type StockScope } from './stock-scope.ts';
import { z } from 'zod';
import { addDays, dayBounds, dayKey } from '../../shared/time.ts';
import type { Db } from '../db/database.ts';
import { BIN, CI } from '../db/schema.ts';

export const newsQuerySchema = z.object({
  range: z.enum(['24h', 'today', 'yesterday', '7d']).default('24h'),
  coins: z
    .string()
    .optional()
    .transform((s) => (s ? s.split(',').map((c) => c.trim().toUpperCase()).filter((c) => /^\^?[A-Z0-9][A-Z0-9.-]{0,14}$/.test(c)) : [])),
  favorites: z
    .enum(['0', '1', 'true', 'false'])
    .optional()
    .transform((v) => v === '1' || v === 'true'),
  // FD-MACRORULES: "other", the news about none of the categories.
  category: z.enum(['crypto', 'macro', 'geopolitics', 'stocks', 'other']).optional(),
  source: z.string().max(80).optional(),
  sentiment: z.enum(['positive', 'neutral', 'negative', 'pending']).optional(),
  q: z.string().trim().max(100).optional(),
  /** One story by its id (GET /api/news/:id), the other filters left out. */
  id: z.string().max(64).optional(),
  cursor: z
    .string()
    .regex(/^\d+:[0-9a-f]{40}$/)
    .optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export type NewsQuery = z.infer<typeof newsQuerySchema>;

export interface NewsItemDto {
  id: string;
  title: string;
  summary: string;
  url: string | null;
  source: { id: string; name: string };
  category: string;
  publishedAt: number;
  /** When Sentiq first saw the item (drives the "nou" badge). */
  fetchedAt: number;
  coins: string[];
  /** FD-NEWSKIND: the symbols of `coins` that are companies' stocks (the others: coins, or an index with "^"). */
  stocks: string[];
  relevance: number;
  /** The importance the daily index uses (FD-IMPACT §1): the engine's (Claude) when it gave one, else the keywords'. */
  impact: number;
  impactSource: 'ai' | 'rules';
  /** The importance by keywords (shown next to Claude's when they differ). */
  ruleImpact: number;
  flags: string[];
  /** `reason`: the user's AI's reason for its score (FD-WHYPLAIN §3), null otherwise. */
  sentiment: { score: number; label: string; engine: string; meta: unknown; reason: string | null } | null;
  clusterId: string;
  related: { id: string; title: string; url: string | null; source: string; publishedAt: number }[];
  /** FD-NEWSMAG §4: where the client loads the story's picture (through Sentiq); one of its story's others' if it has none. */
  image: string | null;
}

export interface NewsPage {
  items: NewsItemDto[];
  nextCursor: string | null;
  range: { from: number; to: number };
  favorites: string[];
  /** FD-INDEXNEWS: the indices the stock news are limited to (null: all). */
  stockScope: { indices: FilterIndexId[] } | null;
}

interface Row {
  id: string;
  title: string;
  summary: string;
  url: string | null;
  source_id: string;
  source_name: string;
  category: string;
  published_at: number;
  fetched_at: number;
  relevance: number;
  impact: number;
  sentiment_impact: number | null;
  flags: string;
  sentiment: number | null;
  sentiment_label: string | null;
  sentiment_engine: string | null;
  sentiment_meta: string | null;
  sentiment_reason: string | null;
  cluster_id: string;
  coins: string | null;
  image_url: string | null;
}

const safeJson = (s: string | null, fallback: unknown): unknown => {
  if (!s) return fallback;
  try {
    return JSON.parse(s);
  } catch {
    return fallback;
  }
};

export function rangeBounds(range: NewsQuery['range'], tz: string, now: number): { from: number; to: number } {
  switch (range) {
    case 'today':
      return { from: dayBounds(dayKey(now, tz), tz).start, to: now + 5 * 60_000 };
    case 'yesterday': {
      const b = dayBounds(addDays(dayKey(now, tz), -1), tz);
      return { from: b.start, to: b.end };
    }
    case '7d':
      return { from: now - 7 * 86_400_000, to: now + 5 * 60_000 };
    default:
      return { from: now - 86_400_000, to: now + 5 * 60_000 };
  }
}

// T-SQL's LIKE also reads `[` as the start of a character class (TD-AZURE §4).
const escapeLike = (s: string) => s.replace(/[\\%_[]/g, (m) => `\\${m}`);

/**
 * `userId`: whose favourites the "favourites only" filter uses (FD-USERS §2); the news themselves are common. `ownAi`:
 * the user's own AI scores the news (FD-AIKEYS), so its score is shown (and filtered on) where it gave one.
 */
export async function queryNews(
  db: Db,
  q: NewsQuery,
  tz: string,
  userId: number,
  now = Date.now(),
  ownAi = false,
  stock: StockScope | null = null,
  known: Omit<SymbolKinds, 'watch'> = { members: null, isCoin: () => true },
): Promise<NewsPage> {
  const { from, to } = rangeBounds(q.range, tz, now);
  const one = q.id !== undefined;
  const watched = await db.all<{ coin: string; kind: string }>('SELECT coin, kind FROM watchlist WHERE user_id = ? ORDER BY position, coin', [userId]);
  const favorites = watched.map((r) => r.coin);
  // FD-NEWSKIND: which symbols are companies', the user's own favourites first.
  const kinds: SymbolKinds = { ...known, watch: new Map(watched.map((r) => [r.coin, r.kind])) };
  let coins = q.coins;
  if (q.favorites) coins = coins.length ? coins.filter((c) => favorites.includes(c)) : favorites;
  // The score shown: the user's AI's where it gave one (a.score), else the common one.
  const own = (col: string, common: string) => (ownAi ? `COALESCE(a.${col}, n.${common})` : `n.${common}`);
  // GET /api/news/:id (FD-NEWSMAG §5): one story, whenever it was published.
  const where: string[] = one ? ['s.enabled = 1', 'n.id = ?'] : ['s.enabled = 1', 'n.published_at >= ?', 'n.published_at < ?'];
  const params: (string | number)[] = one ? [q.id as string] : [from, to];
  const stockScope = stock ? { indices: stock.indices } : null;
  if (q.favorites && coins.length === 0) return { items: [], nextCursor: null, range: { from, to }, favorites, stockScope };
  if (coins.length) {
    where.push(`n.id IN (SELECT news_id FROM news_coins WHERE coin IN (SELECT value COLLATE ${BIN} FROM OPENJSON(?)))`);
    params.push(JSON.stringify(coins));
  }
  if (q.category) {
    where.push('n.category = ?');
    params.push(q.category);
  }
  if (stock) {
    const f = stockScopeSql(stock);
    where.push(f.sql);
    params.push(f.param);
  }
  if (q.source) {
    where.push('n.source_id = ?');
    params.push(q.source);
  }
  if (q.sentiment === 'pending') where.push(ownAi ? 'a.score IS NULL AND n.sentiment_engine IS NULL' : 'n.sentiment_engine IS NULL');
  else if (q.sentiment) {
    where.push(`${own('label', 'sentiment_label')} = ?`);
    params.push(q.sentiment);
  }
  if (q.q) {
    // Case-insensitive, as SQLite's LIKE was (the columns compare exactly otherwise).
    where.push(`(n.title COLLATE ${CI} LIKE ? ESCAPE '\\' OR n.summary COLLATE ${CI} LIKE ? ESCAPE '\\')`);
    const like = `%${escapeLike(q.q)}%`;
    params.push(like, like);
  }
  if (q.cursor) {
    const [t, id] = q.cursor.split(':') as [string, string];
    where.push('(n.published_at < ? OR (n.published_at = ? AND n.id < ?))');
    params.push(Number(t), Number(t), id);
  }
  // An AI score carries no rule details: its meta is empty.
  const rows = await db.all<Row>(
    `SELECT TOP (?) n.id, n.title, n.summary, n.url, n.source_id, s.name AS source_name, n.category, n.published_at, n.fetched_at, n.relevance, n.impact,
            ${own('impact', 'sentiment_impact')} AS sentiment_impact, n.flags,
            ${own('score', 'sentiment')} AS sentiment, ${own('label', 'sentiment_label')} AS sentiment_label,
            ${ownAi ? 'CASE WHEN a.score IS NOT NULL THEN a.engine ELSE n.sentiment_engine END' : 'n.sentiment_engine'} AS sentiment_engine,
            ${ownAi ? 'CASE WHEN a.score IS NOT NULL THEN NULL ELSE n.sentiment_meta END' : 'n.sentiment_meta'} AS sentiment_meta,
            ${ownAi ? 'CASE WHEN a.score IS NOT NULL THEN a.reason END' : 'NULL'} AS sentiment_reason, n.cluster_id, n.image_url,
            (SELECT STRING_AGG(coin, ',') FROM news_coins c WHERE c.news_id = n.id AND c.coin NOT LIKE N'#%') AS coins
     FROM news n JOIN sources s ON s.id = n.source_id${ownAi ? ' LEFT JOIN news_ai_scores a ON a.news_id = n.id AND a.user_id = ?' : ''}
     WHERE ${where.join(' AND ')}
     ORDER BY n.published_at DESC, n.id DESC`,
    [q.limit + 1, ...(ownAi ? [userId] : []), ...params],
  );
  const hasMore = rows.length > q.limit;
  const page = rows.slice(0, q.limit);

  // Group the page by story: keep the newest item, attach the others (from any source) as `related`.
  const clusterIds = [...new Set(page.map((r) => r.cluster_id))];
  const members = new Map<string, NewsItemDto['related']>();
  /** A picture of each story (its newest one with a picture): for an item without its own. */
  const pictures = new Map<string, string>();
  if (clusterIds.length) {
    const all = await db.all<{ id: string; title: string; url: string | null; source_name: string; published_at: number; cluster_id: string; image_url: string | null }>(
      `SELECT n.id, n.title, n.url, s.name AS source_name, n.published_at, n.cluster_id, n.image_url
       FROM news n JOIN sources s ON s.id = n.source_id
       WHERE s.enabled = 1 AND n.cluster_id IN (SELECT value COLLATE ${BIN} FROM OPENJSON(?))
       ORDER BY n.published_at DESC, n.id DESC`,
      [JSON.stringify(clusterIds)],
    );
    for (const m of all) {
      const list = members.get(m.cluster_id) ?? [];
      list.push({ id: m.id, title: m.title, url: m.url, source: m.source_name, publishedAt: m.published_at });
      members.set(m.cluster_id, list);
      if (m.image_url && !pictures.has(m.cluster_id)) pictures.set(m.cluster_id, imagePath(m.id, m.image_url)!);
    }
  }
  const seen = new Set<string>();
  const items: NewsItemDto[] = [];
  for (const r of page) {
    if (seen.has(r.cluster_id)) continue;
    seen.add(r.cluster_id);
    items.push({
      id: r.id,
      title: r.title,
      summary: r.summary,
      url: r.url,
      source: { id: r.source_id, name: r.source_name },
      category: r.category,
      publishedAt: r.published_at,
      fetchedAt: r.fetched_at,
      coins: r.coins ? r.coins.split(',').sort() : [],
      stocks: r.coins ? stocksOf(r.coins.split(',').sort(), kinds) : [],
      relevance: r.relevance,
      impact: r.sentiment_impact ?? r.impact,
      impactSource: r.sentiment_impact !== null ? 'ai' : 'rules',
      ruleImpact: r.impact,
      flags: safeJson(r.flags, []) as string[],
      sentiment:
        r.sentiment_engine !== null && r.sentiment !== null
          ? { score: r.sentiment, label: r.sentiment_label ?? 'neutral', engine: r.sentiment_engine, meta: safeJson(r.sentiment_meta, null), reason: r.sentiment_reason }
          : null,
      clusterId: r.cluster_id,
      related: (members.get(r.cluster_id) ?? []).filter((m) => m.id !== r.id),
      image: imagePath(r.id, r.image_url) ?? pictures.get(r.cluster_id) ?? null,
    });
  }
  const last = page.at(-1);
  return { items, nextCursor: hasMore && last ? `${last.published_at}:${last.id}` : null, range: { from, to }, favorites, stockScope };
}
