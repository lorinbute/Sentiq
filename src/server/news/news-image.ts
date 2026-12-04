// FD-NEWSMAG §4: a story's picture: the one its feed gives, else the preview picture of its page (og:image). Pure
// functions over the feed item / the page's text; the job that reads the pages is `NewsMedia.fillImages` (`news-media.ts`).
import { createHash } from 'node:crypto';
import { decode as decodeEntities } from 'he';
import { attributesOf } from './page-reader.ts';

/** Pictures narrower than this (when the source says how wide) are thumbnails: a tile would show them blurred. */
export const MIN_IMAGE_WIDTH = 300;

/** Addresses of tracking pixels and counters, never a story's picture. */
const PIXEL = /(?:\/pixel[./?]|[/._-](?:track|tracking|beacon|counter|spacer|blank)[./_?-]|feeds\.feedburner\.com\/~r\/|\/~ff\/|1x1|doubleclick\.net|\/b\/ss\/|stats\.wp\.com)/i;

/**
 * The picture's address if a tile may show it: http(s), not a pixel, not declared narrower than `MIN_IMAGE_WIDTH`.
 * Relative addresses are made absolute against `base` (a feed's link); BBC's 240 px thumbnails are taken at 976 px.
 */
export function usableImage(raw: string | null | undefined, width?: string | number | null, base?: string | null): string | null {
  if (!raw) return null;
  const src = decodeEntities(String(raw)).trim();
  if (!src || /^data:/i.test(src)) return null;
  let url: URL;
  try {
    url = base ? new URL(src, base) : new URL(src);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const w = width === null || width === undefined || width === '' ? NaN : Number(width);
  if (Number.isFinite(w) && w > 0 && w < MIN_IMAGE_WIDTH) return null;
  const s = upgradeImage(url.toString());
  if (PIXEL.test(s)) return null;
  return s;
}

/** A larger copy of a thumbnail where the site's addresses say how (BBC: …/standard/240/… → …/standard/976/…). */
export function upgradeImage(url: string): string {
  return url.replace(/^(https?:\/\/ichef\.bbci\.co\.uk\/(?:[a-z]+\/)*(?:standard|news)\/)(?:\d{2,3})(\/)/i, '$1976$2');
}

type Node = unknown;
const asArray = (v: Node): Node[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);
const attr = (o: Node, name: string): string | null => {
  if (!o || typeof o !== 'object') return null;
  const v = (o as Record<string, unknown>)[`@_${name}`];
  return typeof v === 'string' || typeof v === 'number' ? String(v) : null;
};
const isImageType = (t: string | null) => !t || /^image\//i.test(t);

/** The widest of a list of `media:*` elements that are pictures. */
function widest(nodes: Node[], kindOk: (n: Node) => boolean, base: string | null): string | null {
  let best: { url: string; w: number } | null = null;
  for (const n of nodes) {
    if (!kindOk(n)) continue;
    const url = usableImage(attr(n, 'url'), attr(n, 'width'), base);
    if (!url) continue;
    const w = Number(attr(n, 'width')) || 0;
    if (!best || w > best.w) best = { url, w };
  }
  return best?.url ?? null;
}

/** The first `<img>` of a piece of HTML that a tile may show. */
export function firstHtmlImage(html: string, base: string | null): string | null {
  for (const m of html.matchAll(/<img\b([^>]*)>/gi)) {
    const a = attributesOf(m[1] as string);
    const url = usableImage(a.src ?? a['data-src'], a.width, base);
    if (url) return url;
  }
  return null;
}

/**
 * The picture a feed item gives (its fast-xml-parser object): `media:content` (also in `media:group`), then
 * `media:thumbnail`, then an image enclosure (RSS `enclosure`, Atom `link rel="enclosure"`), then the first `<img>` of
 * its content / description.
 */
export function feedItemImage(it: Record<string, unknown>, html: string[], base: string | null): string | null {
  const group = asArray(it['media:group']);
  const contents = [...asArray(it['media:content']), ...group.flatMap((g) => asArray((g as Record<string, unknown>)?.['media:content']))];
  const isPicture = (n: Node) => {
    const medium = attr(n, 'medium');
    const type = attr(n, 'type');
    return medium ? medium.toLowerCase() === 'image' : isImageType(type) && !/\.(?:mp4|m3u8|mp3|webm|mov)(?:$|\?)/i.test(attr(n, 'url') ?? '');
  };
  const fromContent = widest(contents, isPicture, base);
  if (fromContent) return fromContent;
  const thumbs = [...asArray(it['media:thumbnail']), ...group.flatMap((g) => asArray((g as Record<string, unknown>)?.['media:thumbnail']))];
  const fromThumb = widest(thumbs, () => true, base);
  if (fromThumb) return fromThumb;
  for (const e of asArray(it.enclosure)) {
    const type = attr(e, 'type');
    if (type && /^image\//i.test(type)) {
      const url = usableImage(attr(e, 'url'), null, base);
      if (url) return url;
    }
  }
  for (const l of asArray(it.link)) {
    if (attr(l, 'rel') === 'enclosure' && /^image\//i.test(attr(l, 'type') ?? '')) {
      const url = usableImage(attr(l, 'href'), null, base);
      if (url) return url;
    }
  }
  for (const h of html) {
    const url = h ? firstHtmlImage(h, base) : null;
    if (url) return url;
  }
  return null;
}

/** The `<meta>` tags of a page's head (name / property → content), the first of each. */
function metaTags(html: string): Map<string, string> {
  const head = html.slice(0, Math.max(html.search(/<body[\s>]/i), 0) || 400_000);
  const out = new Map<string, string>();
  for (const m of head.matchAll(/<meta\b([^>]*)>/gi)) {
    const a = attributesOf(m[1] as string);
    const key = (a.property ?? a.name ?? a.itemprop ?? '').toLowerCase();
    if (key && a.content !== undefined && !out.has(key)) out.set(key, a.content);
  }
  return out;
}

/** The picture of a JSON-LD article: `image` as text, an `ImageObject`, or a list of either. */
function jsonLdImage(html: string, base: string): string | null {
  const pick = (v: unknown): string | null => {
    for (const x of asArray(v)) {
      if (typeof x === 'string') {
        const u = usableImage(x, null, base);
        if (u) return u;
      } else if (x && typeof x === 'object') {
        const o = x as Record<string, unknown>;
        const u = usableImage(typeof o.url === 'string' ? o.url : typeof o.contentUrl === 'string' ? o.contentUrl : null, o.width as string | number | null, base);
        if (u) return u;
      }
    }
    return null;
  };
  const visit = (node: unknown, depth: number): string | null => {
    if (depth > 5 || !node || typeof node !== 'object') return null;
    if (Array.isArray(node)) {
      for (const n of node) {
        const r = visit(n, depth + 1);
        if (r) return r;
      }
      return null;
    }
    const o = node as Record<string, unknown>;
    const types = asArray(o['@type']).map(String);
    if (types.some((t) => /Article|BlogPosting|ReportageNews/.test(t)) && o.image) return pick(o.image);
    return visit(o['@graph'], depth + 1);
  };
  for (const m of html.matchAll(/<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const r = visit(JSON.parse((m[1] as string).trim()), 0);
      if (r) return r;
    } catch {
      // A broken block: the next one may hold it.
    }
  }
  return null;
}

/**
 * The preview picture of an article's page: `og:image:secure_url`, `og:image`, `twitter:image`, then its JSON-LD's
 * picture. One the page declares narrower than `MIN_IMAGE_WIDTH` does not count.
 */
export function pageImage(html: string, base: string): string | null {
  const meta = metaTags(html);
  const ogWidth = meta.get('og:image:width') ?? null;
  for (const key of ['og:image:secure_url', 'og:image', 'og:image:url']) {
    const u = usableImage(meta.get(key), ogWidth, base);
    if (u) return u;
  }
  for (const key of ['twitter:image', 'twitter:image:src']) {
    const u = usableImage(meta.get(key), null, base);
    if (u) return u;
  }
  return jsonLdImage(html, base);
}

/** The address a client loads a story's picture from (through this server, FD-NEWSMAG §4), versioned by the picture. */
export function imagePath(newsId: string, imageUrl: string | null): string | null {
  if (!imageUrl) return null;
  const v = createHash('sha256').update(imageUrl).digest('hex').slice(0, 8);
  return `/api/news/${encodeURIComponent(newsId)}/image?v=${v}`;
}
