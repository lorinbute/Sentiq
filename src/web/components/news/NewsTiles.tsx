// FD-NEWSMAG §1–§3: the news page's tiles: the day's main story, the grid's card and the headline with a small picture,
// with the metadata line under the title and the score in the top right corner. Geist only (the site's font).
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { clsx } from 'clsx';
import { Layers } from 'lucide-react';
import type { NewsItemDto } from '../../../shared/api-types.ts';
import { plainSymbol } from '../../../shared/indices.ts';
import type { MosaicCell, MosaicLayout, MosaicRow } from '../../../shared/news-mosaic.ts';
import { fmtTime } from '../../format.ts';
import { CoinLogo, TopicIcon } from '../icons.tsx';
import { CAT_LABEL, NewsCover, type CoverSize } from './NewsCover.tsx';
import { fmtScore } from '../ui.tsx';

/** Items first seen within this window carry the "nou" badge. */
export const NEW_MS = 15 * 60_000;
export { CAT_LABEL };
export const FLAG_LABEL: Record<string, string> = {
  sponsored: 'sponsorizat',
  speculative: 'speculativ',
  recap: 'rezumat',
  lowRelevance: 'relevanță scăzută',
};
/** FIX-SENTWEIGHT: the themes that weigh more in the sentiment (not a warning). */
export const THEME_LABEL: Record<string, string> = {
  energy: 'energie',
  ai: 'AI',
};

export const isLow = (item: NewsItemDto) => item.flags.includes('lowRelevance');
/** FD-NEWSMAG §2: the story's symbol: its first company (FD-NEWSKIND), else its first symbol. */
export const storySymbol = (item: NewsItemDto): string | null => item.stocks?.[0] ?? item.coins[0] ?? null;
const isStock = (item: NewsItemDto, symbol: string, stocks: ReadonlySet<string>) => (item.stocks ?? []).includes(symbol) || stocks.has(symbol);

/** The story's mark: its symbol's logo, else the icon of its topic in a gold-tinted square. */
export function NewsMark({ item, size, stocks }: { item: NewsItemDto; size: number; stocks: ReadonlySet<string> }) {
  const symbol = storySymbol(item);
  if (symbol) {
    const stock = isStock(item, symbol, stocks);
    return <CoinLogo coin={symbol} size={size} badge={stock} square={stock} />;
  }
  return <TopicIcon title={item.title} summary={item.summary} category={item.category} coins={[]} size={Math.round(size * 0.62)} tinted box={size} />;
}

const Dot = ({ first }: { first?: boolean }) => (
  <span className={clsx('text-faint/60', first ? 'pr-1.5' : 'px-1.5')} aria-hidden>
    ·
  </span>
);

/**
 * FD-NEWSMAG §2: the metadata line: the mark, the ticker, the time (`date`: the whole date, on the story's page), the
 * source, the category, „+N surse”, „nou”, the flags. One line; what does not fit ends in „…”.
 */
export function NewsMeta({
  item,
  tz,
  stocks,
  size = 18,
  date,
  className,
  children,
}: {
  item: NewsItemDto;
  tz: string;
  stocks: ReadonlySet<string>;
  size?: number;
  date?: string;
  className?: string;
  children?: ReactNode;
}) {
  const symbol = storySymbol(item);
  const fresh = Date.now() - item.fetchedAt < NEW_MS;
  return (
    <div className={clsx('flex min-w-0 items-center gap-1.5 text-[12.5px] leading-5 text-muted', className)}>
      <NewsMark item={item} size={size} stocks={stocks} />
      <span className="min-w-0 flex-1 truncate">
        {symbol && <span className="font-semibold text-text">{plainSymbol(symbol)}</span>}
        <Dot first={!symbol} />
        <span className="tabular-nums">{date ?? fmtTime(item.publishedAt, tz)}</span>
        <Dot />
        {item.source.name}
        <Dot />
        {CAT_LABEL[item.category] ?? item.category}
        {item.related.length > 0 && (
          <span className="ml-2 text-link">
            <Layers size={12} className="mr-1 inline align-[-1px]" aria-hidden />+{item.related.length} {item.related.length === 1 ? 'sursă' : 'surse'}
          </span>
        )}
        {/* inline-block: cut at the line's end, it goes whole (never half a badge). */}
        {fresh && <span className="ml-2 inline-block rounded-[5px] bg-accent/15 px-1.5 font-semibold text-accent">nou</span>}
        {item.flags.map((f) =>
          THEME_LABEL[f] ? (
            <span key={f} className="ml-2 text-accent" title="Știrile despre energie și AI cântăresc de 1,5 ori mai mult în sentiment.">
              {THEME_LABEL[f]}
            </span>
          ) : (
            <span key={f} className="ml-2 text-warn">
              {FLAG_LABEL[f] ?? f}
            </span>
          ),
        )}
      </span>
      {children}
    </div>
  );
}

export type ScoreSize = 'lg' | 'md' | 'sm';
const tone = (s: number) => (s > 0.2 ? 'bull' : s < -0.2 ? 'bear' : 'neutral');

/**
 * FD-NEWSMAG §3: the score: the number large, under it a bar centred on zero; „în analiză” with three dots without one.
 * Over a picture on a dark blurred ground ringed in the score's colour (`onImage`), else straight on the tile.
 */
export function ScoreBadge({ score, size, onImage, className }: { score: number | null; size: ScoreSize; onImage: boolean; className?: string }) {
  const t = score === null ? 'pending' : tone(score);
  const meter = { lg: 68, md: 46, sm: 38 }[size];
  const half = meter / 2;
  const len = score === null ? 0 : Math.min(half, Math.abs(score) * half);
  const color = t === 'bull' ? 'text-bull' : t === 'bear' ? 'text-bear' : t === 'neutral' ? (onImage ? 'text-[#c3c9d4]' : 'text-muted') : 'text-muted';
  const fill = t === 'bull' ? 'bg-bull' : t === 'bear' ? 'bg-bear' : onImage ? 'bg-[#c3c9d4]' : 'bg-muted';
  return (
    <div
      className={clsx(
        'flex shrink-0 flex-col items-end',
        size === 'lg' ? 'gap-[7px]' : 'gap-[5px]',
        onImage && [
          'absolute z-[2] backdrop-blur-[14px]',
          'bg-[rgb(7_9_14/0.72)]',
          t === 'bull' ? 'shadow-[inset_0_0_0_1px_rgb(61_220_151/0.45)]' : t === 'bear' ? 'shadow-[inset_0_0_0_1px_rgb(255_93_93/0.45)]' : 'shadow-[inset_0_0_0_1px_rgb(255_255_255/0.1)]',
          size === 'lg' ? 'top-4 right-4 rounded-[14px] px-3.5 pt-2.5 pb-[11px]' : 'top-3 right-3 rounded-[11px] px-2.5 pt-[7px] pb-2',
        ],
        className,
      )}
      title={score === null ? 'Scorul se calculează' : `Sentiment ${score.toFixed(2)}`}
    >
      {score === null ? (
        <>
          <span className={clsx('text-[14px] leading-none font-medium', onImage ? 'text-[#c3c9d4]' : 'text-muted')}>în analiză</span>
          <span className="flex gap-[3px]" aria-hidden>
            {[0, 1, 2].map((i) => (
              <i key={i} className={clsx('block size-1 rounded-full opacity-70', onImage ? 'bg-[#c3c9d4]' : 'bg-muted')} />
            ))}
          </span>
        </>
      ) : (
        <>
          <b className={clsx('leading-none font-bold tracking-[-0.01em] tabular-nums', color, { lg: 'text-[32px]', md: 'text-[20px]', sm: 'text-[17px]' }[size])}>{fmtScore(score)}</b>
          <span className={clsx('relative block rounded-[2px] bg-[rgb(141_150_168/0.28)]', size === 'lg' ? 'h-1' : 'h-[3px]')} style={{ width: meter }} aria-hidden>
            <span
              className={clsx('absolute top-0 h-full rounded-[2px]', fill)}
              style={{
                left: score >= 0 ? half : half - len,
                width: Math.max(2, len),
              }}
            />
          </span>
        </>
      )}
    </div>
  );
}

/**
 * The story's picture in its reserved place, over the story's cover (FD-NEWSMAG §1.1): the cover shows until the picture
 * has loaded (it fades in), and stays for a story without one or one that does not load. Never an empty ground.
 */
export function Picture({ item, stocks, cover, className, children }: { item: NewsItemDto; stocks: ReadonlySet<string>; cover: CoverSize; className?: string; children?: ReactNode }) {
  const [failed, setFailed] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<string | null>(null);
  const ok = item.image && failed !== item.image;
  return (
    <div className={clsx('relative shrink-0 overflow-hidden bg-panel-3', className)}>
      <NewsCover item={item} size={cover} stocks={stocks} />
      {ok && (
        <img
          src={item.image!}
          alt=""
          loading="lazy"
          decoding="async"
          className={clsx('absolute inset-0 size-full object-cover transition-opacity duration-200', loaded === item.image ? 'opacity-100' : 'opacity-0')}
          onLoad={() => setLoaded(item.image)}
          onError={() => setFailed(item.image)}
        />
      )}
      {children}
    </div>
  );
}

const FROM_LIST = { fromList: true };
const titleTone = (item: NewsItemDto) => (isLow(item) ? 'font-normal text-muted' : 'font-semibold text-text');

function Summary({ text, lines, className }: { text: string; lines: 2 | 3; className?: string }) {
  if (!text) return null;
  return <p className={clsx('text-muted', lines === 2 ? 'line-clamp-2' : 'line-clamp-3', className)}>{text}</p>;
}

interface TileProps {
  cell: MosaicCell<NewsItemDto>;
  tz: string;
  stocks: ReadonlySet<string>;
  layout: MosaicLayout;
}

const TILE =
  'group flex min-w-0 overflow-hidden rounded-[16px] border border-line bg-panel text-text no-underline shadow-[var(--panel-shadow)] transition-colors hover:border-accent-dim hover:no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';

/**
 * One tile: all of it opens the story (FD-NEWSMAG §5). The day's main story (picture or cover large, the title, the
 * metadata, the summary) and the grid's card (picture or cover 16:9 on top, then the same, smaller).
 */
export function NewsTile({ cell, tz, stocks, layout }: TileProps) {
  const { item, kind } = cell;
  const phone = layout === 'phone';
  const score = item.sentiment ? item.sentiment.score : null;
  const to = `/news/${encodeURIComponent(item.id)}`;
  // „← Știri” on the story goes back to this list (as it was left).
  const nav = { to, state: FROM_LIST };
  const title = (cls: string, lines: 3 | 4 = 3) => (
    <h3 className={clsx(lines === 4 ? 'line-clamp-4' : 'line-clamp-3', 'tracking-[-0.015em] text-pretty transition-colors group-hover:text-accent', titleTone(item), cls)}>{item.title}</h3>
  );

  if (kind === 'lead') {
    return (
      <Link {...nav} className={clsx(TILE, 'h-full flex-col')}>
        <Picture item={item} stocks={stocks} cover="lg" className={phone ? 'aspect-video' : clsx('flex-1', layout === 'wide' ? 'min-h-[420px]' : 'min-h-[300px]')}>
          <ScoreBadge score={score} size="lg" onImage />
        </Picture>
        <div className={clsx('flex flex-col', phone ? 'gap-[9px] px-4 pt-4 pb-[18px]' : 'gap-3 px-[26px] pt-[22px] pb-6')}>
          {title(phone ? 'text-[24px] leading-[1.15]' : layout === 'wide' ? 'text-[34px] leading-[1.12]' : 'text-[28px] leading-[1.14]', 4)}
          <NewsMeta item={item} tz={tz} stocks={stocks} size={phone ? 16 : 18} />
          <Summary text={item.summary} lines={3} className={phone ? 'text-[14.5px] leading-[1.5]' : 'text-[15.5px] leading-[1.55]'} />
        </div>
      </Link>
    );
  }

  if (kind === 'card') {
    return (
      <Link {...nav} className={clsx(TILE, 'h-full flex-col')}>
        <Picture item={item} stocks={stocks} cover="md" className="aspect-video">
          <ScoreBadge score={score} size="md" onImage />
        </Picture>
        <div className="flex flex-1 flex-col gap-2 px-4 pt-3.5 pb-4">
          {title('text-[17.5px] leading-[1.25]')}
          <NewsMeta item={item} tz={tz} stocks={stocks} size={16} />
          <Summary text={item.summary} lines={2} className="text-[13.5px] leading-[1.5]" />
        </div>
      </Link>
    );
  }

  // A headline (beside the main story, and a phone's list): the small picture or cover first, the title the whole width
  // left, under it the metadata with the score at its end.
  return (
    <Link
      {...nav}
      className={clsx(
        'group flex min-w-0 flex-1 items-stretch gap-3.5 text-text no-underline hover:no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
        phone && clsx(TILE, 'p-3'),
      )}
    >
      <Picture item={item} stocks={stocks} cover="sm" className={clsx('self-start rounded-[10px]', phone ? 'h-[78px] w-[104px]' : 'h-[72px] w-[96px]')} />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <h3 className={clsx('line-clamp-3 text-[15px] leading-[1.3] tracking-[-0.01em] text-pretty transition-colors group-hover:text-accent', titleTone(item))}>{item.title}</h3>
        <div className="mt-auto flex min-w-0 items-end gap-2">
          <NewsMeta item={item} tz={tz} stocks={stocks} size={16} className="flex-1 text-[12px]" />
          <ScoreBadge score={score} size="sm" onImage={false} />
        </div>
      </div>
    </Link>
  );
}

const SPAN: Record<number, string> = {
  1: 'col-span-1',
  2: 'col-span-2',
  8: 'col-span-8',
  4: 'col-span-4',
};
const GRID: Record<number, string> = {
  1: 'grid-cols-1',
  3: 'grid-cols-3',
  4: 'grid-cols-4',
  12: 'grid-cols-12',
};

/**
 * A day's rows (FD-NEWSMAG §1): the opening (the main story, the newest headlines beside it as a list in one panel,
 * separated by hairlines), then the grid of equal cards, or a phone's list of headlines.
 */
export function MosaicRows({ rows, layout, tz, stocks }: { rows: MosaicRow<NewsItemDto>[]; layout: MosaicLayout; tz: string; stocks: ReadonlySet<string> }) {
  const phone = layout === 'phone';
  return (
    <div className={clsx('flex flex-col', phone ? 'gap-2.5' : 'gap-5')}>
      {rows.map((row) => (
        <div key={row.columns.map((c) => c.cells.map((x) => x.item.id).join('+')).join('|')} className={clsx('grid items-stretch', GRID[row.grid], phone ? 'gap-2.5' : 'gap-5')}>
          {row.columns.map((col) => {
            const key = col.cells.map((x) => x.item.id).join('+') || 'empty';
            // Beside the main story on a wide page: the newest headlines as a list in one panel, hairlines between.
            if (col.cells[0]?.kind === 'headline' && !phone) {
              return (
                <div key={key} className={clsx('panel flex min-w-0 flex-col rounded-[16px] px-4 py-2', SPAN[col.span])}>
                  <h2 className="pt-2 pb-1 text-[12px] font-semibold tracking-[0.1em] text-faint uppercase">Cele mai noi</h2>
                  {col.cells.map((cell, i) => (
                    <div key={cell.item.id} className={clsx('flex flex-1 items-center py-3', i > 0 && 'border-t border-line')}>
                      <NewsTile cell={cell} tz={tz} stocks={stocks} layout={layout} />
                    </div>
                  ))}
                </div>
              );
            }
            // One tile, or (beside the main story on an iPad) cards stacked, sharing its height.
            return (
              <div key={key} className={clsx('flex min-w-0 flex-col gap-5', SPAN[col.span])}>
                {col.cells.map((cell) => (
                  <div key={cell.item.id} className="flex min-w-0 flex-1 flex-col">
                    <NewsTile cell={cell} tz={tz} stocks={stocks} layout={layout} />
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
