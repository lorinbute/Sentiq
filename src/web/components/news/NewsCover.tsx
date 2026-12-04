// FD-NEWSMAG §1.1: the cover of a story without a picture (or whose picture does not load), in the picture's place:
// its category's colour glowing from the top right over the dark ground, three soft curves drawn from the story's id,
// a faint grid, its symbol's logo or its topic's icon on a glass square with the category in small capitals (in the
// middle of the big one, in a card's bottom left corner), and (the big one, large and faint) its ticker in the corner. The same cover in the iOS app (NewsCover.swift).
import { useId, useMemo } from 'react';
import { clsx } from 'clsx';
import type { NewsItemDto } from '../../../shared/api-types.ts';
import { plainSymbol } from '../../../shared/indices.ts';
import { COVER_H, COVER_W, coverCurves, coverHue } from '../../../shared/news-cover.ts';
import { CoinLogo, topicIconOf } from '../icons.tsx';

/** The categories' names (the tiles' metadata, the story's page). */
export const CAT_LABEL: Record<string, string> = {
  crypto: 'Crypto',
  stocks: 'Acțiuni',
  macro: 'Macro',
  geopolitics: 'Geopolitică',
  other: 'Altele',
};
export type CoverSize = 'lg' | 'md' | 'sm';

const path = (points: [number, number][]) => points.map(([x, y], i) => `${i ? 'L' : 'M'}${x} ${y}`).join(' ');

export function NewsCover({ item, size, stocks }: { item: NewsItemDto; size: CoverSize; stocks: ReadonlySet<string> }) {
  const hue = coverHue(item.category);
  const curves = useMemo(() => coverCurves(item.id), [item.id]);
  const symbol = item.stocks?.[0] ?? item.coins[0] ?? null;
  const stock = symbol !== null && ((item.stocks ?? []).includes(symbol) || stocks.has(symbol));
  const Icon = topicIconOf(item.title, item.summary, item.category);
  const label = (CAT_LABEL[item.category] ?? item.category).toUpperCase();
  const mark = { lg: 76, md: 40, sm: 30 }[size];
  // An id of the page's own (a story's id may hold characters a url(#…) does not take).
  const gradient = useId();
  return (
    <div
      className="absolute inset-0 overflow-hidden"
      style={{
        background: `radial-gradient(120% 95% at 88% 0%, ${hue}59 0%, ${hue}00 62%), linear-gradient(160deg, #171c27 0%, #0b0e14 100%)`,
      }}
      aria-hidden
    >
      <svg className="absolute inset-0 size-full" viewBox={`0 0 ${COVER_W} ${COVER_H}`} preserveAspectRatio="none">
        <defs>
          <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor={hue} stopOpacity="0.22" />
            <stop offset="1" stopColor={hue} stopOpacity="0" />
          </linearGradient>
        </defs>
        {size !== 'sm' &&
          Array.from({ length: 9 }, (_, i) => <line key={`v${i}`} x1={(i + 1) * 32} y1="0" x2={(i + 1) * 32} y2={COVER_H} stroke="#fff" strokeOpacity="0.035" vectorEffect="non-scaling-stroke" />)}
        {size !== 'sm' &&
          Array.from({ length: 5 }, (_, i) => <line key={`h${i}`} x1="0" y1={(i + 1) * 30} x2={COVER_W} y2={(i + 1) * 30} stroke="#fff" strokeOpacity="0.035" vectorEffect="non-scaling-stroke" />)}
        <path d={`${path(curves[0]!.points)} L${COVER_W} ${COVER_H} L0 ${COVER_H} Z`} fill={`url(#${gradient})`} />
        {curves.map((c, i) => (
          <path key={i} d={path(c.points)} fill="none" stroke={hue} strokeOpacity={c.opacity} strokeWidth={c.width * (size === 'lg' ? 1.4 : 1)} vectorEffect="non-scaling-stroke" />
        ))}
      </svg>
      {size === 'lg' && symbol && (
        // As tall as 45 % of the cover at most (a phone's big one: never under the mark).
        <span className="pointer-events-none absolute inset-0 [container-type:size]">
          <span className="absolute right-3 -bottom-[0.18em] leading-none font-bold tracking-[-0.04em] text-white/[0.07] select-none" style={{ fontSize: 'min(128px, 45cqh)' }}>
            {plainSymbol(symbol)}
          </span>
        </span>
      )}
      {/* The big one: the mark and the category in the middle. A card: in the bottom left corner, as a kicker (the top
          right is the score's). A small picture: the mark alone. */}
      <div className={clsx('absolute inset-0 flex', size === 'md' ? 'items-end p-3.5' : 'items-center justify-center')}>
        <div className={clsx('flex items-center', size === 'md' ? 'flex-row gap-2.5' : 'flex-col gap-3')}>
          <span
            className="flex shrink-0 items-center justify-center rounded-[28%] bg-white/[0.08] shadow-[inset_0_0_0_1px_rgb(255_255_255/0.14),0_8px_24px_rgb(0_0_0/0.35)] backdrop-blur-md"
            style={{ width: mark, height: mark, color: hue }}
          >
            {symbol ? <CoinLogo coin={symbol} size={Math.round(mark * 0.6)} badge={stock} square={stock} /> : <Icon size={Math.round(mark * 0.5)} strokeWidth={2} />}
          </span>
          {size !== 'sm' && (
            <span className="text-[11.5px] leading-4 font-semibold tracking-[0.16em]" style={{ color: hue }}>
              {label}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
