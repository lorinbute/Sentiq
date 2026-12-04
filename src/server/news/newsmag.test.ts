// FD-NEWSMAG: a story's picture (feed, page, generic ones), the article's text, the public-address guard.
import { describe, expect, it } from 'vitest';
import { testDb } from '../test/db.ts';
import { isPrivateIp, publicUrl } from '../net/public-url.ts';
import { readArticle } from './article-reader.ts';
import { CoinDetector } from './coins.ts';
import { ingestItems, newsId } from './ingest.ts';
import { imagePath, pageImage, upgradeImage, usableImage } from './news-image.ts';
import { imageType, NewsMedia, type PageGet } from './news-media.ts';
import { parseFeed, type ParsedItem } from './parser.ts';
import { newsQuerySchema, queryNews } from './query.ts';
import { seedSources } from './sources.ts';

const rss = (item: string) => `<?xml version="1.0"?><rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>T</title><item><title>A story about markets</title><link>https://example.com/a</link>${item}</item></channel></rss>`;

describe('FD-NEWSMAG §4: the picture a feed gives', () => {
  it('takes the widest media:content picture, skipping videos and thumbnails under 300 px', () => {
    const [it] = parseFeed(
      rss(`<media:content url="https://img.example.com/s.jpg" medium="image" width="140"/>
           <media:content url="https://img.example.com/v.mp4" type="video/mp4" width="1920"/>
           <media:content url="https://img.example.com/l.jpg" medium="image" width="1200"/>
           <media:content url="https://img.example.com/m.jpg" medium="image" width="600"/>`),
    );
    expect(it!.image).toBe('https://img.example.com/l.jpg');
  });

  it('falls back to media:thumbnail (BBC at 976 px), an image enclosure, then the first <img> of the content', () => {
    expect(parseFeed(rss('<media:thumbnail url="https://ichef.bbci.co.uk/ace/standard/240/cpsprodpb/abc/live/x.jpg" width="240"/>'))[0]!.image).toBeNull();
    expect(parseFeed(rss('<media:thumbnail url="https://ichef.bbci.co.uk/ace/standard/240/cpsprodpb/abc/live/x.jpg"/>'))[0]!.image).toBe(
      'https://ichef.bbci.co.uk/ace/standard/976/cpsprodpb/abc/live/x.jpg',
    );
    expect(parseFeed(rss('<enclosure url="https://cdn.example.com/p.png" type="image/png" length="1"/>'))[0]!.image).toBe('https://cdn.example.com/p.png');
    expect(parseFeed(rss('<enclosure url="https://cdn.example.com/p.mp3" type="audio/mpeg" length="1"/>'))[0]!.image).toBeNull();
    const html = '<![CDATA[<p><img src="https://feeds.feedburner.com/~r/x/~4/abc" width="1" height="1"/><img src="/img/story.webp" width="800"/> Text</p>]]>';
    expect(parseFeed(rss(`<content:encoded>${html}</content:encoded>`))[0]!.image).toBe('https://example.com/img/story.webp');
    expect(parseFeed(rss('<description>No picture</description>'))[0]!.image).toBeNull();
  });

  it('refuses pixels, data: and non-http addresses', () => {
    expect(usableImage('data:image/png;base64,AAAA')).toBeNull();
    expect(usableImage('javascript:alert(1)')).toBeNull();
    expect(usableImage('https://stats.wp.com/b.gif?x=1')).toBeNull();
    expect(usableImage('https://example.com/tracking/pixel.gif')).toBeNull();
    expect(usableImage('https://example.com/a.jpg', '299')).toBeNull();
    expect(usableImage('https://example.com/a.jpg', '300')).toBe('https://example.com/a.jpg');
    expect(usableImage('https://example.com/a.jpg?x=1&amp;y=2')).toBe('https://example.com/a.jpg?x=1&y=2');
    expect(upgradeImage('https://ichef.bbci.co.uk/news/240/cpsprodpb/x.jpg')).toBe('https://ichef.bbci.co.uk/news/976/cpsprodpb/x.jpg');
  });

  it('versions the path a client loads it from by the picture', () => {
    expect(imagePath('abc', null)).toBeNull();
    expect(imagePath('abc', 'https://a/1.jpg')).toMatch(/^\/api\/news\/abc\/image\?v=[0-9a-f]{8}$/);
    expect(imagePath('abc', 'https://a/1.jpg')).not.toBe(imagePath('abc', 'https://a/2.jpg'));
  });
});

describe('FD-NEWSMAG §4: the preview picture of a page', () => {
  it('og:image:secure_url, og:image, twitter:image, then JSON-LD; one declared narrower than 300 px does not count', () => {
    const head = (meta: string, body = '') => `<html><head>${meta}</head><body>${body}</body></html>`;
    expect(pageImage(head('<meta property="og:image" content="https://a.com/og.jpg"><meta property="og:image:secure_url" content="https://a.com/s.jpg">'), 'https://a.com/x')).toBe('https://a.com/s.jpg');
    expect(pageImage(head('<meta content="/og.jpg" property="og:image">'), 'https://a.com/x/y')).toBe('https://a.com/og.jpg');
    expect(pageImage(head('<meta property="og:image" content="https://a.com/og.jpg"><meta property="og:image:width" content="200"><meta name="twitter:image" content="https://a.com/tw.jpg">'), 'https://a.com/')).toBe('https://a.com/tw.jpg');
    const ld = '<script type="application/ld+json">{"@context":"https://schema.org","@type":"NewsArticle","image":{"@type":"ImageObject","url":"https://a.com/ld.jpg","width":1200}}</script>';
    expect(pageImage(head(ld), 'https://a.com/')).toBe('https://a.com/ld.jpg');
    expect(pageImage(head('<meta property="og:title" content="x">'), 'https://a.com/')).toBeNull();
    // Only the head counts: a picture in the body's markup is not the page's preview.
    expect(pageImage(head('', '<meta property="og:image" content="https://a.com/late.jpg">'), 'https://a.com/')).toBeNull();
  });
});

const para = (n: number, words = 30) => Array.from({ length: words }, (_, i) => `word${n}x${i}`).join(' ') + '.';

describe('FD-NEWSMAG §5: the article text of a page', () => {
  it('reads the article container whole (all its groups), without menus, related boxes, captions or sign-ups', () => {
    const html = `<html><body><header><nav><p>${para(90)}</p></nav></header>
      <div class="ArticleBody-articleBody">
        <div class="group"><p>${para(1)}</p><p>${para(2)}</p></div>
        <figure><img src="x.jpg"><figcaption>${para(91)}</figcaption></figure>
        <div class="group"><h2>The next part</h2><p>${para(3)} <a href="/x">a link</a> inside.</p><blockquote><p>${para(4)}</p></blockquote>
          <ul><li>${para(5, 8)}</li><li><a href="/other">${para(92, 8)}</a></li></ul>
          <div class="related-stories"><p>${para(93)}</p></div>
          <p>Sign up for free newsletters and get more CNBC delivered to your inbox</p>
          <p>Got a confidential news tip? We want to hear from you.</p></div>
        <h3>Related stories</h3>
      </div>
      <aside><p>${para(94)}</p></aside><footer><p>© 2026 Somebody. All Rights Reserved.</p></footer></body></html>`;
    const r = readArticle(html);
    expect(r.state).toBe('full');
    expect(r.blocks.map((b) => b.kind)).toEqual(['p', 'p', 'h', 'p', 'quote', 'li']);
    expect(r.blocks[0]!.text).toBe(para(1));
    expect(r.blocks[3]!.text).toBe(`${para(3)} a link inside.`);
    expect(JSON.stringify(r.blocks)).not.toMatch(/word9[0-4]x/);
  });

  it('ends a paragraph at the next one when the page leaves out </p>, and mends spaces before punctuation', () => {
    const html = `<article><p>${para(1)}<p>${para(2)} <b>bold</b> , then ( more ) .</article>`;
    const r = readArticle(html);
    expect(r.blocks.map((b) => b.text)).toEqual([para(1), `${para(2)} bold, then (more).`]);
  });

  it('says paywall when the page marks the article for subscribers, unreadable when too little text', () => {
    const ld = '<script type="application/ld+json">{"@type":"NewsArticle","isAccessibleForFree":"False","hasPart":{"@type":"WebPageElement","isAccessibleForFree":false}}</script>';
    expect(readArticle(`<html><head>${ld}</head><body><article><p>${para(1)}</p><p>${para(2)}</p></article></body></html>`).state).toBe('paywall');
    expect(readArticle(`<article><p>${para(1, 10)}</p></article>`)).toEqual({ state: 'unreadable', blocks: [] });
    expect(readArticle('<html><title>Just a moment...</title></html>').state).toBe('unreadable');
  });

  it("prefers the JSON-LD articleBody when it is longer than what the markup gives", () => {
    const body = [para(1), para(2), para(3)].join('\n\n');
    const html = `<script type="application/ld+json">${JSON.stringify({ '@type': 'NewsArticle', articleBody: body })}</script><div id="app"><p>${para(1, 20)}</p></div>`;
    expect(readArticle(html).blocks.map((b) => b.text)).toEqual([para(1), para(2), para(3)]);
  });

  it('skips scripts and styles, even with tags in their text', () => {
    const html = `<article><script>var s = "<p>${para(9)}</p>";</script><style>p{}</style><p>${para(1)}</p><p>${para(2)}</p></article>`;
    expect(readArticle(html).blocks.map((b) => b.text)).toEqual([para(1), para(2)]);
  });
});

describe('TD-NEWSMAG §5: only public internet addresses', () => {
  it('knows the private, loopback, link-local and special ranges, v4 and v6', () => {
    for (const ip of ['10.1.2.3', '127.0.0.1', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.168.1.1', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', '::', 'fe80::1', 'fd00::1', 'fc12::1', '::ffff:10.0.0.1', '::ffff:7f00:1', '64:ff9b::10.0.0.1', '64:ff9b::7f00:1', 'ff02::1'])
      expect(isPrivateIp(ip), ip).toBe(true);
    for (const ip of ['8.8.8.8', '172.32.0.1', '151.101.1.1', '2606:4700::1111', '::ffff:8.8.8.8', '64:ff9b::808:808']) expect(isPrivateIp(ip), ip).toBe(false);
  });

  it('refuses other schemes, ports, credentials, internal names and names that resolve inside', async () => {
    const resolve = async (h: string) => (h === 'inside.example' ? ['10.0.0.5'] : h === 'mixed.example' ? ['8.8.8.8', '192.168.0.2'] : ['93.184.216.34']);
    await expect(publicUrl('https://news.example/a', resolve)).resolves.toBeInstanceOf(URL);
    for (const u of ['file:///etc/passwd', 'ftp://news.example/', 'https://news.example:8443/', 'https://u:p@news.example/', 'http://localhost/', 'http://127.0.0.1/', 'http://[::1]/', 'https://inside.example/', 'https://mixed.example/', 'http://169.254.169.254/latest'])
      await expect(publicUrl(u, resolve), u).rejects.toThrow();
  });
});

describe('TD-NEWSMAG §5: the picture served through Sentiq', () => {
  it('knows a picture by its first bytes, never SVG or HTML', () => {
    const pad = (b: number[]) => new Uint8Array([...b, ...new Array(16).fill(0)]);
    expect(imageType(pad([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(imageType(pad([0x89, 0x50, 0x4e, 0x47]))).toBe('image/png');
    expect(imageType(new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
    expect(imageType(new TextEncoder().encode('\0\0\0\x20ftypavif\0\0'))).toBe('image/avif');
    expect(imageType(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeNull();
    expect(imageType(new TextEncoder().encode('<!doctype html><html>'))).toBeNull();
  });
});

describe('FD-NEWSMAG on the database', () => {
  const det = new CoinDetector([]);
  const now = Date.parse('2026-12-04T12:00:00Z');
  const mk = (title: string, link: string, image: string | null): ParsedItem => ({ guid: null, link, title, summary: 'Summary of the story.', publishedAt: now - 3_600_000, image });

  it('stores the feed picture, drops a source’s generic one (3 stories), and lists each story with its path', async () => {
    const db = await testDb();
    await seedSources(db);
    const src = { id: 'cnbc-top', category: 'stocks' as const };
    await ingestItems(db, src, [mk('Apple shares climb on record services revenue', 'https://e.com/1', 'https://img.e.com/apple.jpg')], det, now);
    await ingestItems(db, src, [mk('Oil slides as OPEC weighs larger output increase', 'https://e.com/2', 'https://img.e.com/generic.jpg'), mk('Bank stocks fall after stress test results disappoint', 'https://e.com/3', 'https://img.e.com/generic.jpg')], det, now);
    const row = (link: string) => db.get<{ image_url: string | null; image_checked_at: number | null }>('SELECT image_url, image_checked_at FROM news WHERE id = ?', [newsId('cnbc-top', { guid: null, link, title: '' })]);
    expect(await row('https://e.com/1')).toEqual({ image_url: 'https://img.e.com/apple.jpg', image_checked_at: now });
    expect((await row('https://e.com/2'))!.image_url).toBe('https://img.e.com/generic.jpg');
    // The third story with the same picture: generic, taken off all three.
    await ingestItems(db, src, [mk('Gold rises to a three-week high on weaker dollar', 'https://e.com/4', 'https://img.e.com/generic.jpg')], det, now);
    expect((await row('https://e.com/2'))!.image_url).toBeNull();
    expect((await row('https://e.com/3'))!.image_url).toBeNull();
    expect(await row('https://e.com/4')).toEqual({ image_url: null, image_checked_at: null });
    const page = await queryNews(db, newsQuerySchema.parse({}), 'UTC', 1, now);
    const apple = page.items.find((i) => i.title.startsWith('Apple'))!;
    expect(apple.image).toBe(imagePath(apple.id, 'https://img.e.com/apple.jpg'));
    expect(page.items.find((i) => i.title.startsWith('Gold'))!.image).toBeNull();
    // One story by its id, whenever it was published.
    const one = await queryNews(db, newsQuerySchema.parse({ id: apple.id }), 'UTC', 1, now + 30 * 86_400_000);
    expect(one.items.map((i) => i.id)).toEqual([apple.id]);
  });

  it('news.images: the page’s preview picture for stories without one, once; a refusing site is paused', async () => {
    const db = await testDb();
    await seedSources(db);
    const src = { id: 'cnbc-top', category: 'stocks' as const };
    await ingestItems(db, src, [mk('Apple shares climb on record services revenue', 'https://good.example/1', null), mk('Tesla deliveries beat estimates in the quarter', 'https://shut.example/2', null), mk('Nvidia unveils a new data center chip lineup', 'https://shut.example/3', null)], det, now);
    const asked: string[] = [];
    const page: PageGet = async (url) => {
      asked.push(url);
      if (url.endsWith('/robots.txt')) return { status: 404, body: '' };
      if (url.startsWith('https://shut.example')) return { status: 403, body: '' };
      return { status: 200, body: '<html><head><meta property="og:image" content="https://good.example/og.jpg"></head><body></body></html>' };
    };
    const media = new NewsMedia(db, { info() {}, warn() {}, error() {} }, page, async () => ({ status: 404, type: '', bytes: new Uint8Array(0) }), () => now);
    expect(await media.fillImages()).toBe(1);
    expect((await db.get<{ image_url: string }>('SELECT image_url FROM news WHERE id = ?', [newsId('cnbc-top', { guid: null, link: 'https://good.example/1', title: '' })]))!.image_url).toBe('https://good.example/og.jpg');
    // shut.example refused once: its other story was not asked for.
    expect(asked.filter((u) => u.startsWith('https://shut.example/') && !u.endsWith('robots.txt'))).toHaveLength(1);
    const left = await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM news WHERE image_checked_at IS NULL');
    expect(left!.n).toBe(0);
    asked.length = 0;
    expect(await media.fillImages()).toBe(0);
    expect(asked).toEqual([]);
    // The picture refused by its site (404): the story loses it.
    const id = newsId('cnbc-top', { guid: null, link: 'https://good.example/1', title: '' });
    expect(await media.image(id)).toBeNull();
    expect((await db.get<{ image_url: string | null }>('SELECT image_url FROM news WHERE id = ?', [id]))!.image_url).toBeNull();
  });

  it('the article: read once and kept, blocked / unreadable / no link said so', async () => {
    const db = await testDb();
    await seedSources(db);
    const src = { id: 'cnbc-top', category: 'stocks' as const };
    await ingestItems(db, src, [mk('Apple shares climb on record services revenue', 'https://good.example/1', null), mk('Tesla deliveries beat estimates in the quarter', 'https://shut.example/2', null)], det, now);
    let reads = 0;
    const page: PageGet = async (url) => {
      reads++;
      if (url.startsWith('https://shut.example')) return { status: 403, body: '' };
      return { status: 200, body: `<article><p>${para(1)}</p><p>${para(2)}</p></article>` };
    };
    const media = new NewsMedia(db, { info() {}, warn() {}, error() {} }, page, async () => ({ status: 404, type: '', bytes: new Uint8Array(0) }), () => now);
    const good = newsId('cnbc-top', { guid: null, link: 'https://good.example/1', title: '' });
    const [a, b] = await Promise.all([media.article(good), media.article(good)]);
    expect(a).toEqual({ state: 'full', blocks: [{ kind: 'p', text: para(1) }, { kind: 'p', text: para(2) }], site: 'good.example', url: 'https://good.example/1' });
    expect(b).toBe(a);
    await media.article(good);
    expect(reads).toBe(1);
    expect((await media.article(newsId('cnbc-top', { guid: null, link: 'https://shut.example/2', title: '' })))!.state).toBe('blocked');
    expect(await media.article('nope')).toBeNull();
  });
});
