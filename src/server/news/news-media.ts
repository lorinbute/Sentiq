// FD-NEWSMAG §4–§5 (TD-NEWSMAG §3, §5, §6): a story's picture read from its page when the feed gives none, the picture
// served through this server, and the article's text read when it is opened (kept in memory only, never stored).
import type { Db } from '../db/database.ts';
import type { Logger } from '../log.ts';
import { fetchText, HttpError, publicBytes } from '../net/http.ts';
import { readArticle, type ArticleBlock } from './article-reader.ts';
import { genericImages } from './ingest.ts';
import { pageImage } from './news-image.ts';
import { isBlocked, parseRobots, siteOf } from './page-reader.ts';

export interface Fetched {
  status: number;
  body: string;
}
/** A GET of a page: its status and text (a refusal is an answer, never thrown); `status` 0: no answer. */
export type PageGet = (url: string, maxBytes: number, timeoutMs: number) => Promise<Fetched>;
export type BytesGet = typeof publicBytes;

const ACCEPT_HTML = 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8';

export const publicPage: PageGet = async (url, maxBytes, timeoutMs) => {
  try {
    const r = await fetchText(url, { publicOnly: true, maxBytes, timeoutMs, headers: { Accept: ACCEPT_HTML, 'Accept-Language': 'en-US,en;q=0.8' } });
    return { status: r.status, body: r.body };
  } catch (err) {
    if (err instanceof HttpError) return { status: err.status, body: '' };
    return { status: 0, body: '' };
  }
};

export interface ArticleDto {
  state: 'full' | 'paywall' | 'blocked' | 'unreadable' | 'nolink';
  blocks: ArticleBlock[];
  /** The site the text is read from ("cnbc.com"); null without a link. */
  site: string | null;
  url: string | null;
}

const HOUR = 3_600_000;
/** How far back stories get their page's picture looked for. */
export const IMAGE_WINDOW_MS = 48 * HOUR;
/** Stories looked at per run of `news.images`. */
const IMAGES_PER_RUN = 12;
/** A site that refuses automatic readers is left alone this long. */
const SITE_PAUSE_MS = 6 * HOUR;
const ROBOTS_TTL_MS = 6 * HOUR;
const REFUSED = new Set([401, 403, 429, 451]);

const ARTICLE_TTL_MS = 30 * 60_000;
const ARTICLE_FAIL_TTL_MS = 10 * 60_000;
const ARTICLES_KEPT = 200;
const IMAGE_CACHE_BYTES = 48 * 1024 * 1024;

/** The picture's type by its first bytes (never by what the site says): the kinds a browser shows, never SVG. */
export function imageType(b: Uint8Array): string | null {
  if (b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'image/gif';
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  if (ascii(4, 8) === 'ftyp' && /^avi[fs]$/.test(ascii(8, 12))) return 'image/avif';
  return null;
}

const siteName = (url: string): string | null => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
};

export class NewsMedia {
  /** Sites that refused automatic readers, until when. */
  private readonly paused = new Map<string, number>();
  private readonly robots = new Map<string, { at: number; disallowed: (path: string) => boolean }>();
  private readonly articles = new Map<string, { until: number; value: ArticleDto }>();
  private readonly reading = new Map<string, Promise<ArticleDto | null>>();
  private readonly pictures = new Map<string, { type: string; bytes: Uint8Array }>();
  private pictureBytes = 0;
  private readonly loading = new Map<string, Promise<{ type: string; bytes: Uint8Array } | null>>();

  private readonly db: Db;
  private readonly log: Logger;
  private readonly page: PageGet;
  private readonly bytes: BytesGet;
  private readonly now: () => number;

  constructor(db: Db, log: Logger, page: PageGet = publicPage, bytes: BytesGet = publicBytes, now: () => number = Date.now) {
    this.db = db;
    this.log = log;
    this.page = page;
    this.bytes = bytes;
    this.now = now;
  }

  private isPaused(site: string): boolean {
    const until = this.paused.get(site);
    if (until === undefined) return false;
    if (until > this.now()) return true;
    this.paused.delete(site);
    return false;
  }

  /** Whether robots.txt lets every reader read the page; null: the site's server did not say (asked again later). */
  private async robotsAllow(url: URL): Promise<boolean | null> {
    const kept = this.robots.get(url.origin);
    if (kept && this.now() - kept.at < ROBOTS_TTL_MS) return !kept.disallowed(url.pathname + url.search);
    const r = await this.page(`${url.origin}/robots.txt`, 512 * 1024, 10_000);
    if (r.status === 0 || r.status >= 500) return null;
    const disallowed = r.status === 200 ? parseRobots(r.body).disallowed : () => false;
    this.robots.set(url.origin, { at: this.now(), disallowed });
    return !disallowed(url.pathname + url.search);
  }

  /** Saves a picture found for a story, unless the source shows it on many (generic) or the story got one meanwhile. */
  private async savePicture(id: string, sourceId: string, image: string | null): Promise<void> {
    const now = this.now();
    let keep = image;
    if (keep && (await genericImages(this.db, sourceId, new Map([[keep, 1]]), now)).has(keep)) keep = null;
    if (keep) await this.db.run('UPDATE news SET image_url = ?, image_checked_at = ? WHERE id = ? AND image_url IS NULL', [keep, now, id]);
    else await this.db.run('UPDATE news SET image_checked_at = ? WHERE id = ? AND image_checked_at IS NULL', [now, id]);
  }

  /**
   * TD-NEWSMAG §3 (job `news.images`): the newest stories of the last 48 hours without a picture and not looked at yet:
   * their page's preview picture. Two at a time, one per site; robots.txt is asked; a site that refuses is paused.
   */
  async fillImages(signal?: AbortSignal): Promise<number> {
    const now = this.now();
    const rows = await this.db.all<{ id: string; url: string; source_id: string }>(
      `SELECT TOP (${IMAGES_PER_RUN}) n.id, n.url, n.source_id FROM news n JOIN sources s ON s.id = n.source_id
       WHERE s.enabled = 1 AND n.published_at >= ? AND n.url IS NOT NULL AND n.image_url IS NULL AND n.image_checked_at IS NULL
       ORDER BY n.published_at DESC, n.id DESC`,
      [now - IMAGE_WINDOW_MS],
    );
    const bySite = new Map<string, typeof rows>();
    for (const r of rows) {
      let site: string;
      try {
        site = siteOf(new URL(r.url).hostname);
      } catch {
        await this.savePicture(r.id, r.source_id, null);
        continue;
      }
      bySite.set(site, [...(bySite.get(site) ?? []), r]);
    }
    const queues = [...bySite.entries()];
    let found = 0;
    const worker = async () => {
      for (let q = queues.shift(); q; q = queues.shift()) {
        const [site, items] = q;
        for (const r of items) {
          if (signal?.aborted) return;
          if (this.isPaused(site)) {
            await this.savePicture(r.id, r.source_id, null);
            continue;
          }
          const url = new URL(r.url);
          const allowed = await this.robotsAllow(url);
          if (allowed === null) this.paused.set(site, this.now() + SITE_PAUSE_MS);
          if (!allowed) {
            await this.savePicture(r.id, r.source_id, null);
            continue;
          }
          const p = await this.page(r.url, 3 * 1024 * 1024, 12_000);
          if (REFUSED.has(p.status) || (p.status === 200 && isBlocked(p.status, p.body))) this.paused.set(site, this.now() + SITE_PAUSE_MS);
          const image = p.status === 200 && !isBlocked(p.status, p.body) ? pageImage(p.body, r.url) : null;
          await this.savePicture(r.id, r.source_id, image);
          if (image) found++;
        }
      }
    };
    await Promise.all([worker(), worker()]);
    return found;
  }

  /** TD-NEWSMAG §5: a story's picture, through this server; null when it has none or its site refuses it. */
  async image(id: string): Promise<{ type: string; bytes: Uint8Array } | null> {
    const row = await this.db.get<{ image_url: string | null }>('SELECT n.image_url FROM news n JOIN sources s ON s.id = n.source_id WHERE n.id = ? AND s.enabled = 1', [id]);
    const url = row?.image_url;
    if (!url) return null;
    const kept = this.pictures.get(url);
    if (kept) {
      // Most recently used last.
      this.pictures.delete(url);
      this.pictures.set(url, kept);
      return kept;
    }
    let p = this.loading.get(url);
    if (!p) {
      p = this.download(id, url).finally(() => this.loading.delete(url));
      this.loading.set(url, p);
    }
    return p;
  }

  private async download(id: string, url: string): Promise<{ type: string; bytes: Uint8Array } | null> {
    const drop = async () => {
      await this.db.run('UPDATE news SET image_url = NULL, image_checked_at = ? WHERE image_url = ? AND id = ?', [this.now(), url, id]);
      return null;
    };
    let got: Awaited<ReturnType<BytesGet>>;
    try {
      got = await this.bytes(url, { headers: { Accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8' } });
    } catch (err) {
      // A private address or a picture too large never works: dropped; a timeout may pass.
      if (err instanceof HttpError && (err.code === 'PRIVATE' || err.code === 'TOO_LARGE')) return drop();
      return null;
    }
    if (got.status >= 400 && got.status < 500) return drop();
    if (got.status !== 200) return null;
    const type = imageType(got.bytes);
    if (!type) return drop();
    const picture = { type, bytes: got.bytes };
    this.pictures.set(url, picture);
    this.pictureBytes += got.bytes.byteLength;
    for (const [k, v] of this.pictures) {
      if (this.pictureBytes <= IMAGE_CACHE_BYTES) break;
      this.pictures.delete(k);
      this.pictureBytes -= v.bytes.byteLength;
    }
    return picture;
  }

  /**
   * TD-NEWSMAG §6: the article's text, read from its page now (kept in memory 30 minutes; one that could not be read,
   * 10); null: no such story.
   */
  async article(id: string, fresh = false): Promise<ArticleDto | null> {
    const kept = this.articles.get(id);
    // „Reîncearcă” (`fresh`) reads a text that could not be read again; a whole one stays.
    if (kept && kept.until > this.now() && !(fresh && kept.value.state !== 'full')) return kept.value;
    let p = this.reading.get(id);
    if (!p) {
      p = this.read(id).finally(() => this.reading.delete(id));
      this.reading.set(id, p);
    }
    return p;
  }

  private async read(id: string): Promise<ArticleDto | null> {
    const row = await this.db.get<{ url: string | null; source_id: string; image_url: string | null; image_checked_at: number | null }>(
      'SELECT n.url, n.source_id, n.image_url, n.image_checked_at FROM news n JOIN sources s ON s.id = n.source_id WHERE n.id = ? AND s.enabled = 1',
      [id],
    );
    if (!row) return null;
    if (!row.url) return { state: 'nolink', blocks: [], site: null, url: null };
    const base = { site: siteName(row.url), url: row.url };
    const p = await this.page(row.url, 4 * 1024 * 1024, 12_000);
    let value: ArticleDto;
    if (REFUSED.has(p.status) || isBlocked(p.status, p.body)) value = { state: 'blocked', blocks: [], ...base };
    else if (p.status !== 200) value = { state: 'unreadable', blocks: [], ...base };
    else {
      const r = readArticle(p.body);
      value = { state: r.state, blocks: r.blocks, ...base };
      // The page is here: a story without a picture takes its preview picture (as `news.images` would).
      if (row.image_url === null && row.image_checked_at === null) {
        await this.savePicture(id, row.source_id, pageImage(p.body, row.url)).catch((err: unknown) => this.log.warn(`news image ${id}: ${(err as Error).message}`));
      }
    }
    this.articles.delete(id);
    this.articles.set(id, { until: this.now() + (value.state === 'full' ? ARTICLE_TTL_MS : ARTICLE_FAIL_TTL_MS), value });
    while (this.articles.size > ARTICLES_KEPT) this.articles.delete(this.articles.keys().next().value as string);
    return value;
  }
}
