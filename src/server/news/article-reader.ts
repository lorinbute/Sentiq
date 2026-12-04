// FD-NEWSMAG §5: the text of an article's page, as a reader mode shows it: its paragraphs, subheadings, quotes and lists,
// without the site's menus, adverts, newsletter boxes and links to other stories. A pure function over the page's text;
// one pass over its tags, no DOM.
import { decode as decodeEntities } from 'he';
import { attributesOf } from './page-reader.ts';

export type ArticleBlockKind = 'p' | 'h' | 'quote' | 'li';
export interface ArticleBlock {
  kind: ArticleBlockKind;
  text: string;
}
export interface ReadArticle {
  state: 'full' | 'paywall' | 'unreadable';
  blocks: ArticleBlock[];
}

/** Elements whose content is never text of the article. */
const RAW = new Set(['script', 'style', 'noscript', 'template', 'svg', 'iframe', 'object', 'canvas', 'video', 'audio', 'select', 'button', 'textarea']);
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
/** Parts of a page that are not the article: menus, its header and footer, side boxes, captions. */
const CHROME = new Set(['nav', 'header', 'footer', 'aside', 'menu', 'dialog', 'form', 'figure', 'figcaption']);
/** Class / id words of boxes inside an article that are not its text (related stories, sharing, sign-up boxes). */
const BOX_WORDS = /^(?:related|recommend\w*|newsletter|signup|subscribe|promo\w*|advert\w*|adslot|ad|ads|share|sharing|social|comments?|byline|caption|credit|breadcrumbs?|tags|paywall|trending|mostpopular|readmore|outbrain|taboola)$/;
/** Whether a class / id names such a box: one of its words starts with a box word ("related-stories", "ad", "social_share"). */
const isBox = (classes: string): boolean => classes.split(/\s+/).some((c) => BOX_WORDS.test((c.split(/[-_]/)[0] ?? '').toLowerCase()));
const BLOCKS: Record<string, ArticleBlockKind> = { p: 'p', h2: 'h', h3: 'h', h4: 'h', blockquote: 'quote', li: 'li' };

/** Lines a reader mode leaves out (sign-ups, credits, "read more", rights, the quotes' delay note). */
const JUNK =
  /^(?:sign up|subscribe|read more|read next|related|more from|click here|follow (?:us|me)|watch(?: now)?:|listen|download the|advertisement|sponsored|copyright|©|all rights reserved|data is (?:delayed|a real-time)|got a confidential news tip|share this|this (?:article|story) (?:was|has been|is)|image:|photo:|photograph:|source:|getty images|reuters graphics|(?:editing|reporting|writing) by |don't miss|see also|recommended)/i;
const JUNK_ANYWHERE = /(?:\bnewsletter\b|sign up (?:for|to)|©|all rights reserved|cookies? (?:policy|settings)|enable javascript)/i;

const MIN_PARAGRAPH = 25;
const MIN_TOTAL = 400;
const MAX_BLOCKS = 300;
const MAX_CHARS = 120_000;

const clean = (s: string): string =>
  decodeEntities(s)
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,;:!?%)\]”’»])/g, '$1')
    .replace(/([(\[“‘«])\s+/g, '$1')
    .trim();

function isJunk(b: ArticleBlock): boolean {
  if (JUNK.test(b.text)) return true;
  if (b.text.length < 220 && JUNK_ANYWHERE.test(b.text)) return true;
  if (b.kind === 'h') return b.text.length < 3 || b.text.length > 200;
  return b.text.length < MIN_PARAGRAPH;
}

/** Whether the page's JSON-LD says the article is for subscribers (`isAccessibleForFree: false`), and its `articleBody`. */
function jsonLd(html: string): { paywall: boolean; body: string } {
  let paywall = false;
  let body = '';
  const visit = (node: unknown, depth: number): void => {
    if (depth > 6 || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const n of node) visit(n, depth + 1);
      return;
    }
    const o = node as Record<string, unknown>;
    const free = o.isAccessibleForFree;
    if (free === false || (typeof free === 'string' && free.toLowerCase() === 'false')) paywall = true;
    if (typeof o.articleBody === 'string' && o.articleBody.length > body.length) body = o.articleBody;
    for (const k of ['@graph', 'hasPart', 'mainEntity', 'mainEntityOfPage']) if (k in o) visit(o[k], depth + 1);
  };
  for (const m of html.matchAll(/<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      visit(JSON.parse((m[1] as string).trim()), 0);
    } catch {
      // A broken block: the others still count.
    }
  }
  return { paywall, body };
}

interface Found extends ArticleBlock {
  /** The elements around the block, the innermost first. */
  chain: number[];
}

/**
 * The article's text: the blocks of its container (below), in the page's order, cleaned; the page's JSON-LD
 * `articleBody` when it is longer; `paywall` when the page says the article is for subscribers.
 */
export function readArticle(html: string): ReadArticle {
  const ld = jsonLd(html);
  if (ld.paywall) return { state: 'paywall', blocks: [] };
  const found: Found[] = [];
  const stack: { name: string; id: number; skip: boolean }[] = [];
  /** The blocks being read, the innermost last. */
  const open: { kind: ArticleBlockKind; buf: string[]; depth: number; skip: boolean; quote: boolean; linked: number }[] = [];
  const tag = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)\b([^>]*?)(\/?)>|<!--[\s\S]*?-->/g;
  const lower = html.toLowerCase();
  let ids = 0;
  let last = 0;
  /** Each element's tag and class ("div.group"): siblings of one kind are parts of one article. */
  const classOf = new Map<number, string>();
  const skipping = () => stack.length > 0 && stack[stack.length - 1]!.skip;
  const close = (b: (typeof open)[number]) => {
    const text = clean(b.buf.join(''));
    if (!text || b.skip) return;
    if (b.kind !== 'h' && b.linked >= 0.8 * text.replace(/\s+/g, '').length) return;
    const kind = b.quote && b.kind === 'p' ? 'quote' : b.kind;
    // The elements around it, not its own (one long paragraph is not a container).
    found.push({ kind, text, chain: stack.slice(0, b.depth - 1).map((e) => e.id).reverse() });
  };
  for (let m = tag.exec(html); m; m = tag.exec(html)) {
    const between = html.slice(last, m.index);
    if (open.length && between) {
      const b = open[open.length - 1]!;
      b.buf.push(between);
      // Text inside a link: a block that is only links is a list of other stories.
      if (stack.some((e) => e.name === 'a')) b.linked += between.replace(/\s+/g, '').length;
    }
    last = tag.lastIndex;
    if (!m[2]) continue; // a comment
    const closing = m[1] === '/';
    const name = m[2].toLowerCase();
    if (!closing && RAW.has(name)) {
      const end = lower.indexOf(`</${name}`, tag.lastIndex);
      tag.lastIndex = end < 0 ? html.length : end;
      last = tag.lastIndex;
      continue;
    }
    if (name === 'br' && open.length) open[open.length - 1]!.buf.push(' ');
    if (closing) {
      const at = stack.map((e) => e.name).lastIndexOf(name);
      if (at < 0) continue;
      // Blocks opened inside the closed element end with it.
      while (open.length && open[open.length - 1]!.depth > at) close(open.pop()!);
      stack.length = at;
      continue;
    }
    if (VOID.has(name) || m[4] === '/') continue;
    // A new paragraph ends an open one (HTML's implied </p>).
    if ((name === 'p' || /^h[1-6]$/.test(name) || name === 'div' || name === 'ul' || name === 'ol' || name === 'blockquote') && open.length && open[open.length - 1]!.kind === 'p') {
      const p = open.pop()!;
      close(p);
      stack.length = Math.min(stack.length, p.depth - 1);
    }
    const attrs = attributesOf(m[3] as string);
    const box = CHROME.has(name) || isBox(`${attrs.class ?? ''} ${attrs.id ?? ''}`) || attrs.hidden !== undefined || attrs['aria-hidden'] === 'true';
    const skip = skipping() || box;
    stack.push({ name, id: ++ids, skip });
    classOf.set(ids, `${name}.${attrs.class ?? ''}`);
    const kind = BLOCKS[name];
    if (kind) {
      if (kind === 'quote') continue; // its paragraphs are read as quotes
      // Text of an outer block so far stays with it; the inner block reads its own.
      open.push({ kind, buf: [], depth: stack.length, skip, quote: stack.some((e) => e.name === 'blockquote'), linked: 0 });
    }
  }
  while (open.length) close(open.pop()!);

  // The container (as reader modes find it): the element with the most paragraph text of its own, with those of its
  // siblings that hold paragraphs too (a page that splits its article in groups: "group", "group", …) and the headings
  // between them.
  const paragraphs = found.filter((b) => b.kind !== 'h' && b.text.length >= MIN_PARAGRAPH && !isJunk(b));
  const own = new Map<number, number>();
  const inside = new Map<number, number>();
  const parentOf = new Map<number, number | undefined>();
  for (const b of paragraphs) {
    const c = b.chain;
    if (c[0] !== undefined) own.set(c[0], (own.get(c[0]) ?? 0) + b.text.length);
    c.forEach((id, i) => {
      inside.set(id, (inside.get(id) ?? 0) + b.text.length);
      if (!parentOf.has(id)) parentOf.set(id, c[i + 1]);
    });
  }
  let top: number | null = null;
  for (const [id, n] of own) if (top === null || n > (own.get(top) ?? 0)) top = id;
  let blocks: ArticleBlock[] = [];
  if (top !== null) {
    const parent = parentOf.get(top);
    const included = new Set([top]);
    const topScore = own.get(top) ?? 0;
    if (parent !== undefined) {
      for (const [id, p] of parentOf) {
        if (p !== parent || id === top) continue;
        const sameKind = classOf.get(id) !== undefined && classOf.get(id) === classOf.get(top);
        if (sameKind || (inside.get(id) ?? 0) >= 0.2 * topScore) included.add(id);
      }
    }
    blocks = found
      .filter((b) => !isJunk(b) && (b.chain.some((id) => included.has(id)) || (parent !== undefined && b.chain[0] === parent && b.kind === 'h')))
      .map(({ kind, text }) => ({ kind, text }));
  }
  // Headings after the last paragraph close the article ("Related stories"): left out.
  while (blocks.length && blocks[blocks.length - 1]!.kind === 'h') blocks.pop();
  const length = (bs: ArticleBlock[]) => bs.reduce((n, b) => n + b.text.length, 0);
  const ldText = clean(ld.body.replace(/\n/g, ' \n '));
  if (ld.body && ldText.length > length(blocks)) {
    blocks = ld.body
      .split(/\n+/)
      .map((t) => ({ kind: 'p' as const, text: clean(t) }))
      .filter((b) => !isJunk(b));
  }
  const out: ArticleBlock[] = [];
  let chars = 0;
  for (const b of blocks) {
    if (out.length >= MAX_BLOCKS || chars + b.text.length > MAX_CHARS) break;
    // The same text twice in a row (a pull quote repeating its paragraph): once.
    if (out.length && out[out.length - 1]!.text === b.text) continue;
    out.push(b);
    chars += b.text.length;
  }
  if (chars < MIN_TOTAL || out.filter((b) => b.kind !== 'h').length < 2) return { state: 'unreadable', blocks: [] };
  return { state: 'full', blocks: out };
}
