// Relevant icons for everything the UI lists (FD-ICONS): coin logos, news topics, calendar events, Slingshot
// alerts and signal outcomes. Purely decorative for screen readers: the text next to them says it all.
import { fxKindOf } from '../../shared/fx.ts';
import { useState } from 'react';
import { clsx } from 'clsx';
import { Droplet } from 'lucide-react';
import {
  Activity,
  ArrowDownToLine,
  ArrowUpFromLine,
  Ban,
  Banknote,
  Bitcoin,
  Blocks,
  BriefcaseBusiness,
  Building2,
  CalendarDays,
  CalendarOff,
  ChartCandlestick,
  ChartNoAxesCombined,
  ChartPie,
  CircleCheck,
  CircleDollarSign,
  CircleX,
  Cpu,
  Crosshair,
  Factory,
  Fuel,
  Gavel,
  Gem,
  Globe,
  House,
  Landmark,
  Newspaper,
  OctagonX,
  Percent,
  ScrollText,
  ShieldAlert,
  Ship,
  ShoppingCart,
  Smile,
  Star,
  Swords,
  Target,
  TrendingDown,
  TrendingUp,
  type LucideIcon,
  Vote,
} from 'lucide-react';
import { coinHue, eventKind, newsTopic, type EventKind, type NewsTopic } from '../icons.ts';

/** Logos that failed once in this page (a coin's ticker, a stock's "s:" ticker): initials from then on, not asked again. */
const failedLogos = new Set<string>();

const COIN_TICKER = /^[A-Z0-9]{1,15}$/;
/** A stock's ticker as TradingView writes it (AAPL, BRK.B): the server's rule for its logo (FD-STOCKLOGOS). */
const STOCK_TICKER = /^[A-Z][A-Z0-9]*(?:\.[A-Z0-9]+)?$/;

/**
 * A symbol's real logo, or a badge with its initials in a stable colour. A coin: its logo (/api/logo/SYM, round); `badge`
 * keeps it to initials. `square`, a stock: the company's logo (FD-STOCKLOGOS, /api/logo/s/SYM, a rounded square), never
 * the logo of a coin that happens to share the ticker (FD-SENTIQ §4).
 */
export function CoinLogo({ coin, size = 20, className, badge = false, square = false }: { coin: string; size?: number; className?: string; badge?: boolean; square?: boolean }) {
  const sym = coin.toUpperCase();
  const [failedNow, setFailedNow] = useState<string | null>(null);
  const key = square ? `s:${sym}` : sym;
  const valid = sym.length <= 15 && (square ? STOCK_TICKER : COIN_TICKER).test(sym);
  // FD-NOFX: forex and commodities are out of Sentiq; a past trade's pair or commodity in the history (EURUSD, gold)
  // keeps its banknote or gem in a square, never initials that could pass for a coin or a share.
  const fxKind = fxKindOf(sym);
  if (fxKind) {
    const hue = coinHue(sym);
    const Glyph = fxKind === 'forex' ? Banknote : /^(WTI|XBR|URALS)/.test(sym) ? Droplet : Gem;
    return (
      <span
        className={clsx('inline-flex shrink-0 items-center justify-center rounded-[28%]', className)}
        style={{ width: size, height: size, background: `hsl(${hue} 40% 24%)`, color: `hsl(${hue} 75% 78%)` }}
        aria-hidden
      >
        <Glyph size={Math.round(size * 0.62)} strokeWidth={2.2} />
      </span>
    );
  }
  // An index (FD-INDICES, id "^SPX"): a chart in a square, never initials that could pass for a coin or a share.
  if (sym.startsWith('^')) {
    const hue = coinHue(sym);
    return (
      <span
        className={clsx('inline-flex shrink-0 items-center justify-center rounded-[28%]', className)}
        style={{ width: size, height: size, background: `hsl(${hue} 40% 24%)`, color: `hsl(${hue} 75% 78%)` }}
        aria-hidden
      >
        <ChartNoAxesCombined size={Math.round(size * 0.62)} strokeWidth={2.4} />
      </span>
    );
  }
  if ((badge && !square) || !valid || failedNow === key || failedLogos.has(key)) {
    const hue = coinHue(sym);
    return (
      <span
        className={clsx('inline-flex shrink-0 items-center justify-center font-bold', square ? 'rounded-[28%]' : 'rounded-full', className)}
        style={{ width: size, height: size, fontSize: Math.max(7, Math.round(size * (sym.length > 2 ? 0.34 : 0.42))), background: `hsl(${hue} 40% 24%)`, color: `hsl(${hue} 75% 78%)` }}
        aria-hidden
      >
        {sym.slice(0, sym.length > 2 ? 3 : 2)}
      </span>
    );
  }
  return (
    <img
      src={square ? `/api/logo/s/${encodeURIComponent(sym)}` : `/api/logo/${sym}`}
      alt=""
      width={size}
      height={size}
      // Its size held (the base style's `height: auto` let a flex row stretch it, as a calendar cell did).
      style={{ width: size, height: size }}
      loading="lazy"
      decoding="async"
      className={clsx('shrink-0', square ? 'rounded-[28%]' : 'rounded-full', className)}
      onError={() => {
        failedLogos.add(key);
        setFailedNow(key);
      }}
    />
  );
}

const TOPIC_ICON: Record<Exclude<NewsTopic, 'coin'>, [LucideIcon, string]> = {
  hack: [ShieldAlert, 'text-bear'],
  'central-bank': [Landmark, 'text-accent'],
  inflation: [Percent, 'text-warn'],
  jobs: [BriefcaseBusiness, 'text-link'],
  etf: [ChartPie, 'text-link'],
  stablecoin: [CircleDollarSign, 'text-bull'],
  regulation: [Gavel, 'text-muted'],
  energy: [Fuel, 'text-warn'],
  war: [Swords, 'text-bear'],
  growth: [Factory, 'text-link'],
  gold: [Gem, 'text-accent'],
  bonds: [ScrollText, 'text-muted'],
  fx: [Banknote, 'text-bull'],
  politics: [Vote, 'text-muted'],
  earnings: [ChartCandlestick, 'text-link'],
  ai: [Cpu, 'text-link'],
  defi: [Blocks, 'text-accent'],
  crypto: [Bitcoin, 'text-accent'],
  macro: [ChartNoAxesCombined, 'text-muted'],
  geopolitics: [Globe, 'text-muted'],
  other: [Newspaper, 'text-muted'],
};

export const TOPIC_LABEL: Record<NewsTopic, string> = {
  hack: 'hack sau fraudă',
  'central-bank': 'bănci centrale și dobânzi',
  inflation: 'inflație',
  jobs: 'piața muncii',
  etf: 'ETF-uri și fonduri',
  stablecoin: 'stablecoin',
  regulation: 'reglementare și justiție',
  energy: 'petrol și energie',
  war: 'conflict',
  growth: 'economie',
  gold: 'metale prețioase',
  bonds: 'obligațiuni și randamente',
  fx: 'dolar și valute',
  politics: 'politică',
  earnings: 'acțiuni și rezultate',
  ai: 'AI și tehnologie',
  defi: 'DeFi și rețele',
  coin: 'monedă',
  crypto: 'crypto',
  macro: 'macro',
  geopolitics: 'geopolitică',
  other: 'altele',
};

/**
 * The icon of a news item: the coin's logo for a story about a coin, otherwise its topic in a small tile
 * (`boxed`) or bare.
 */
/** FD-NEWSMAG §1.1: the icon of a story's topic (its cover's), by its words, without its symbols. */
export function topicIconOf(title: string, summary: string | null | undefined, category: string): LucideIcon {
  const topic = newsTopic(title, summary, category, []);
  return TOPIC_ICON[topic === 'coin' ? 'crypto' : topic][0];
}

export function TopicIcon({
  title,
  summary,
  category,
  coins,
  size = 16,
  boxed = false,
  tinted = false,
  box: boxSize,
  stocks,
}: {
  title: string;
  summary?: string | null;
  category?: string;
  coins?: readonly string[];
  size?: number;
  boxed?: boolean;
  /** FD-NEWSMAG §2: the topic's icon in gold on a gold-tinted square of `box` pixels (the news magazine's mark). */
  tinted?: boolean;
  box?: number;
  /** Watchlist stocks: their tag shows the company badge instead of a coin logo. */
  stocks?: ReadonlySet<string>;
}) {
  const list = coins ?? [];
  const topic = newsTopic(title, summary, category ?? 'macro', list);
  const box = boxed ? Math.round(size * 1.9) : size;
  if (topic === 'coin' && list[0]) {
    return (
      <span className="inline-flex shrink-0 items-center justify-center" style={{ width: box, height: box }} title={stocks?.has(list[0]) ? 'acțiune' : list[0].startsWith('^') ? 'indice' : TOPIC_LABEL.coin} aria-hidden>
        <CoinLogo coin={list[0]} size={boxed ? Math.round(size * 1.5) : size} badge={stocks?.has(list[0])} square={stocks?.has(list[0])} />
      </span>
    );
  }
  const [Icon, tone] = TOPIC_ICON[topic === 'coin' ? 'crypto' : topic];
  if (tinted) {
    const side = boxSize ?? Math.round(size * 1.6);
    return (
      <span className="inline-flex shrink-0 items-center justify-center rounded-[28%] bg-accent/12 text-accent" style={{ width: side, height: side }} title={TOPIC_LABEL[topic === 'coin' ? 'crypto' : topic]} aria-hidden>
        <Icon size={size} strokeWidth={2.2} aria-hidden />
      </span>
    );
  }
  return (
    <span
      className={clsx('inline-flex shrink-0 items-center justify-center', boxed && 'rounded-[9px] bg-panel-2', tone)}
      style={{ width: box, height: box }}
      title={TOPIC_LABEL[topic]}
      aria-hidden
    >
      <Icon size={size} strokeWidth={1.9} aria-hidden />
    </span>
  );
}

const EVENT_ICON: Record<EventKind, LucideIcon> = {
  inflation: Percent,
  jobs: BriefcaseBusiness,
  growth: ChartNoAxesCombined,
  manufacturing: Factory,
  retail: ShoppingCart,
  housing: House,
  'central-bank': Landmark,
  sentiment: Smile,
  trade: Ship,
  energy: Fuel,
  holiday: CalendarOff,
  custom: Star,
  earnings: Building2,
  other: CalendarDays,
};

export const EVENT_LABEL: Record<EventKind, string> = {
  inflation: 'inflație',
  jobs: 'piața muncii',
  growth: 'creștere economică',
  manufacturing: 'producție',
  retail: 'consum',
  housing: 'imobiliare',
  'central-bank': 'bancă centrală',
  sentiment: 'încredere',
  trade: 'comerț exterior',
  energy: 'energie',
  holiday: 'sărbătoare',
  custom: 'eveniment personal',
  earnings: 'rezultatele unei companii',
  other: 'eveniment',
};

/**
 * An event's icon by its kind; FD-STOCKLOGOS: a company's results (`source` earn, `symbol` its ticker: the event's
 * currency) with the company's logo.
 */
export function EventIcon({ title, impact, source, symbol, size = 15, className }: { title: string; impact: string; source: string; symbol?: string; size?: number; className?: string }) {
  if (source === 'earn' && symbol) {
    return (
      <span className={clsx('inline-flex shrink-0', className)} aria-hidden>
        <CoinLogo coin={symbol} size={size} badge square />
      </span>
    );
  }
  const kind = eventKind(title, impact, source);
  const Icon = EVENT_ICON[kind];
  return (
    <span className={clsx('inline-flex shrink-0', className)} title={EVENT_LABEL[kind]} aria-hidden>
      <Icon size={size} strokeWidth={1.9} aria-hidden />
    </span>
  );
}

const ALERT_ICON: Record<string, [LucideIcon, string]> = {
  longSignal: [TrendingUp, 'text-bull'],
  takeProfitSignal: [Target, 'text-bull'],
  atrTakeProfit: [Crosshair, 'text-bull'],
  atrStopLoss: [OctagonX, 'text-bear'],
  msBullish: [ArrowUpFromLine, 'text-bull'],
  msBearish: [ArrowDownToLine, 'text-bear'],
  // FD-SLINGSHOT34: the SHORT side's; a short's take profit is a gain, so green like the long's.
  shortSignal: [TrendingDown, 'text-bear'],
  shortTakeProfitSignal: [Target, 'text-bull'],
  shortAtrTakeProfit: [Crosshair, 'text-bull'],
  shortAtrStopLoss: [OctagonX, 'text-bear'],
};

export function AlertIcon({ type, size = 15 }: { type: string; size?: number }) {
  const [Icon, tone] = ALERT_ICON[type] ?? [Activity, 'text-muted'];
  return <Icon size={size} strokeWidth={1.9} className={clsx('shrink-0', tone)} aria-hidden />;
}

const OUTCOME_ICON: Record<string, [LucideIcon, string]> = {
  tp: [CircleCheck, 'text-bull'],
  sl: [CircleX, 'text-bear'],
  invalidated: [Ban, 'text-bear'],
  active: [Activity, 'text-text'],
};

export function OutcomeIcon({ outcome, size = 14 }: { outcome: string; size?: number }) {
  const [Icon, tone] = OUTCOME_ICON[outcome] ?? [Activity, 'text-muted'];
  return <Icon size={size} strokeWidth={2} className={clsx('inline shrink-0 align-[-2px]', tone)} aria-hidden />;
}
