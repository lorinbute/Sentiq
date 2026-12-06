// What a Slingshot Premium decision reads besides the chart (FD-BOT §6): the day's index, the area's, the last 7 days',
// the symbol's own news, the high-impact events ahead; and the AI's look at all of it, when the user wants it.
import { z } from 'zod';
import type { BotAiVerdict, BotArea, BotScore, BotSide } from '../../shared/bot.ts';
import { isUsdQuote, WEIGHT_RO } from '../../shared/bot.ts';
import type { Timeframe } from '../../shared/time.ts';
import type { AiService } from '../ai/service.ts';
import { aiErrorLine, describeAiError } from '../ai/types.ts';
import type { CalendarService } from '../calendar/service.ts';
import type { CalendarEvent } from '../calendar/merge.ts';
import type { Logger } from '../log.ts';
import { computeIndex, confidenceFor } from '../sentiment/daily-index.ts';
import type { DailySentimentService } from '../sentiment/daily.ts';
import type { ScoreInputs } from './score.ts';

const HOUR = 3_600_000;

export interface MarketMood {
  day: ScoreInputs['day'];
  area: ScoreInputs['area'];
  general: number | null;
  /** The day's strongest reasons, both ways (titles), for the AI. */
  drivers: string[];
}

/** The day, the area and the last 7 days, as the user sees them (their AI's scores, their time zone). */
export async function readMood(daily: DailySentimentService, userId: number, tz: string, area: BotArea, now: number): Promise<MarketMood> {
  const scope = await daily.scopeFor(userId);
  const today = await daily.today(tz, now, scope);
  const sub = today.breakdown[area === 'stocks' ? 'stocks' : 'crypto'];
  const history = await daily.history(7, tz, now, scope);
  const counted = today.counts.positive + today.counts.neutral + today.counts.negative;
  // FIX-MARKETFIRST: the day and the area have a value also without news, from the markets' reactions; FIX-CARRY:
  // without either, the day before's.
  const markets = today.market !== null || today.crypto !== null;
  return {
    day: counted > 0 || markets || today.prior !== null ? { index: today.index, confidence: today.confidence } : null,
    area: sub && (sub.count > 0 || sub.market || sub.prior !== undefined) ? { index: sub.index, count: sub.count, ...(sub.market ? { market: true } : {}) } : null,
    general: history.length ? history.reduce((a, h) => a + h.index, 0) / history.length : null,
    drivers: [...today.drivers.positive.slice(0, 4), ...today.drivers.negative.slice(0, 4)].map((d) => `${d.sentiment >= 0 ? '+' : '−'} ${d.title}`),
  };
}

export interface SymbolNews {
  score: ScoreInputs['symbol'];
  /** The most important headlines of the last 24 h, with their score (−1…+1). */
  headlines: { title: string; sentiment: number | null }[];
}

/** The symbol's own news of the last 24 h, as one index (the day's formula). */
export async function readSymbolNews(daily: DailySentimentService, userId: number, coin: string, now: number): Promise<SymbolNews> {
  const scope = await daily.scopeFor(userId);
  const items = await daily.coinItems(coin, now - 24 * HOUR, now + 1, scope);
  const r = computeIndex(items, { start: now - 24 * HOUR, end: now + 1 }, now);
  const count = r.counts.positive + r.counts.neutral + r.counts.negative;
  const headlines = items
    .filter((i) => i.relevance > 0)
    .sort((a, b) => b.impact - a.impact || b.publishedAt - a.publishedAt)
    .slice(0, 10)
    .map((i) => ({ title: i.title, sentiment: i.sentiment }));
  return { score: count > 0 ? { index: r.index, confidence: confidenceFor(r.weight), count } : null, headlines };
}

/** High-impact US events from `from` to `to` (FD-BOT §6: the dollar's moves both coins and shares). */
export async function highImpact(calendar: CalendarService, userId: number, from: number, to: number): Promise<CalendarEvent[]> {
  const events = await calendar.query({ userId, from, to, impacts: ['High'], currencies: ['USD'], earnings: false });
  return events.filter((e) => !e.allDay && e.impact === 'High' && e.ts >= from && e.ts < to);
}

const verdictSchema = z.object({
  decision: z.enum(['enter', 'skip']),
  confidence: z.number().int().min(0).max(100),
  reason: z.string().min(1).max(600),
  risks: z.array(z.string().max(200)).max(5),
  /**
   * FIX-BOTBUDGET: the trade's amount (its margin), within the bounds given; the bot brings it within them. Required:
   * OpenAI's strict structured output takes no optional field.
   */
  amount: z.number().nonnegative(),
});

const SYSTEM = `Ești gestionarul de risc al unui bot de tranzacționare. Botul a primit un semnal Slingshot (confirmat sau încă în formare) și regulile lui l-au aprobat. Tu decizi dacă intră acum sau nu.

Reguli:
- Răspunzi doar „enter” (intră) sau „skip” (nu intra), cu încrederea 0–100.
- Un motiv concret pentru „skip”: știrile simbolului contrazic semnalul, un eveniment important e foarte aproape, sentimentul s-a întors brusc.
- Un semnal încă în formare nu e, în sine, un motiv de „skip”: utilizatorul vrea intrarea devreme, ca să nu piardă mișcarea până la confirmare.
- Nu judeca stop loss-ul, take profit-ul sau raportul risc / câștig: le stabilește strategia.
- Fără un motiv concret, lași regulile să decidă: „enter”.
- „reason”: o singură frază în română, despre acest semnal.
- „risks”: cel mult 5 riscuri scurte, în română.
- „amount”: suma tranzacției (marja, fără levier), cel mult maximul primit. Pornește de la propunerea botului, care împarte bugetul liber între tranzacțiile care se mai pot deschide. Mai mult pentru un semnal mai sigur, mai puțin pentru unul mai slab.
- Nu inventa date: folosește doar ce primești.`;

/** FD-VWAPBOT: the same role for a VWAP signal (the user's rule; its levels are the strategy's, not the AI's). */
const SYSTEM_VWAP = `Ești gestionarul de risc al unui bot de tranzacționare. Botul a primit un semnal VWAP și regulile lui l-au aprobat: după un minim local (sub VWAP), EMA a traversat în sus un VWAP plat sau în coborâre (LONG), sau după un maxim local (peste VWAP), EMA a traversat în jos un VWAP plat sau în urcare (SHORT). Tu decizi dacă intră acum sau nu.

Reguli:
- Răspunzi doar „enter” (intră) sau „skip” (nu intra), cu încrederea 0–100.
- Un motiv concret pentru „skip”: știrile simbolului contrazic semnalul, un eveniment important e foarte aproape, sentimentul s-a întors brusc.
- Nu judeca stop loss-ul, take profit-ul sau ieșirile: le stabilește strategia (mișcarea măsurată de la minimul / maximul local, sfârșitul sesiunii).
- Fără un motiv concret, lași regulile să decidă: „enter”.
- „reason”: o singură frază în română, despre acest semnal.
- „risks”: cel mult 5 riscuri scurte, în română.
- „amount”: suma tranzacției (marja, fără levier), cel mult maximul primit. Pornește de la propunerea botului, care împarte bugetul liber între tranzacțiile care se mai pot deschide. Mai mult pentru un semnal mai sigur, mai puțin pentru unul mai slab.
- Nu inventa date: folosește doar ce primești.`;

export interface AiAsk {
  symbol: string;
  side: BotSide;
  tf: Timeframe;
  /** FIX-BOTSHORTS: a setup still forming (its levels move to the signal's at the confirmation), or a confirmed signal. */
  stage: 'setup' | 'signal';
  /** FIX-LATEENTRY: a signal of an earlier bar, entered late: its entry price then and when it was confirmed. */
  late?: { at: number; confirmTime: number };
  price: number;
  sl: number;
  tp: number | null;
  /** Where the levels come from: the signal's both, or the user's percents from the entry (FD-BOTSLRR, FD-BOTPCT; no R:R). FD-VWAPEMA: VWAP's measured move. */
  levels: 'slingshot' | 'percent' | 'move';
  trend: 'up' | 'down';
  structure: string;
  /**
   * FD-VWAPBOT: a VWAP bot's signal: the levels of the closed candle and the distance in bands. FD-VWAPEMA: the EMA, the
   * cross and FD-LOCALLOW the local low / high (the unit), and the exits [DE] VWAP's settings turn on.
   */
  vwap?: {
    vwap: number | null;
    upper: number | null;
    lower: number | null;
    sigma: number | null;
    ema: number | null;
    emaLength: number;
    cross: number | null;
    extreme: number | null;
    vwapExit: boolean;
    /** FD-VWAPONE: the EMA back at VWAP ends the position. */
    emaExit?: boolean;
  };
  /** FIX-AREASCORE: none with „Aria trebuie să fie de acord” off (the bot does not use the market's score). */
  score?: BotScore;
  mood: MarketMood;
  news: SymbolNews;
  events: CalendarEvent[];
  /** The bot's last results, in percent of the amount used (no sums: FD-AICLARITY). */
  recent: number[];
  /**
   * FIX-BOTBUDGET: the trade's amount (its margin): the most allowed (FIX-NOMINPROFIT: no least), the bot's proposal (the
   * free budget shared among the trades still to open), the free budget, those trades, the leverage and the currency.
   */
  alloc?: { max: number; suggested: number; free: number; slots: number; lev: number; currency: string };
}

const fmt = (v: number) => (Math.abs(v) >= 1000 ? v.toFixed(2) : Math.abs(v) >= 1 ? v.toFixed(4) : v.toPrecision(5));

/** FIX-BOTBUDGET: a sum for the AI: two decimals in dollars, six significant digits in a coin. */
const sum = (v: number, currency: string): string => (isUsdQuote(currency) ? v.toFixed(2) : String(Number(v.toPrecision(6))));

/** Slingshot's stage, levels and structure (FD-BOT §6). */
function slingshotLines(x: AiAsk): string[] {
  return [
    `Simbol: ${x.symbol}, timeframe ${x.tf}, semnal ${x.side.toUpperCase()}.`,
    x.stage === 'setup'
      ? `Semnalul e încă în formare (setup-ul Slingshot, la închiderea unei lumânări): confirmarea vine când stocasticul iese din ${x.side === 'long' ? 'supravânzare' : 'supracumpărare'}. Botul intră acum, înainte de confirmare${x.levels === 'slingshot' ? `; stop loss-ul e la ${x.side === 'short' ? 'maximul' : 'minimul'} V1, unde Slingshot anulează setup-ul; la confirmare, stop loss-ul și take profit-ul se mută la cele ale semnalului` : ''}.`
      : x.late
        ? `Semnalul s-a confirmat mai devreme, la ${new Date(x.late.confirmTime).toISOString().slice(11, 16)} UTC, la ${fmt(x.late.at)}; e încă activ, iar botul intră acum, târziu, pentru că prețul e încă aproape de acea intrare.`
        : 'Semnalul e confirmat.',
    `Preț acum: ${fmt(x.price)}. Stop loss: ${fmt(x.sl)}. Take profit: ${x.tp === null ? 'fără' : fmt(x.tp)} (${x.levels === 'slingshot' ? 'ale semnalului Slingshot' : 'procentele utilizatorului de la intrare'}).`,
    `Trend (EMA): ${x.trend === 'up' ? 'în sus' : 'în jos'}. Structura pieței: ${x.structure}.`,
  ];
}

/** FD-VWAPBOT: what a VWAP signal's prompt says in place of Slingshot's stage, levels and structure (FD-VWAPEMA: the video's rule). */
function vwapLines(x: AiAsk & { vwap: NonNullable<AiAsk['vwap']> }): string[] {
  const v = x.vwap;
  const long = x.side === 'long';
  const unit = v.cross !== null && v.extreme !== null ? Math.abs(v.cross - v.extreme) : null;
  const exits = [
    ...(v.vwapExit ? [`la o închidere înapoi ${long ? 'sub' : 'peste'} VWAP`] : []),
    ...(v.emaExit ? [`la închiderea lumânării pe care EMA ${v.emaLength} atinge VWAP înapoi`] : []),
    `la un semnal ${long ? 'SHORT' : 'LONG'} (o singură poziție odată)`,
    'cu un minut înainte de sfârșitul sesiunii',
  ];
  return [
    x.late
      ? `Semnalul VWAP a fost la ${new Date(x.late.confirmTime).toISOString().slice(11, 16)} UTC, la ${fmt(x.late.at)}; e încă activ, iar botul intră acum, târziu, pentru că prețul e încă aproape de acea intrare.`
      : 'Semnalul e acum: botul intră imediat.',
    `${long ? 'Minimul' : 'Maximul'} local: ${v.extreme === null ? 'n/a' : fmt(v.extreme)}. Intrarea semnalului (închiderea lumânării pe care EMA ${v.emaLength} a atins VWAP): ${v.cross === null ? 'n/a' : fmt(v.cross)}; unitatea (de la ${long ? 'minim' : 'maxim'} la intrare): ${unit === null ? 'n/a' : fmt(unit)}.`,
    `VWAP: ${v.vwap === null ? 'n/a' : fmt(v.vwap)}, EMA ${v.emaLength}: ${v.ema === null ? 'n/a' : fmt(v.ema)}; prețul e la ${v.sigma === null ? 'n/a' : `${v.sigma >= 0 ? '+' : ''}${v.sigma.toFixed(2)}σ`} de VWAP. ${x.structure}.`,
    `Preț acum: ${fmt(x.price)}. Stop loss: ${fmt(x.sl)}, take profit: ${x.tp === null ? 'fără' : fmt(x.tp)} (${x.levels === 'move' ? 'o treime de unitate în spate, o unitate înainte: 1:3' : 'procentele utilizatorului de la intrare'}). Botul iese și ${exits.join(', ')}.`,
  ];
}

export function aiPrompt(x: AiAsk, now: number): string {
  const lines = [
    ...(x.vwap
      ? [`Simbol: ${x.symbol}, timeframe ${x.tf}, semnal VWAP ${x.side.toUpperCase()}.`, ...vwapLines(x as AiAsk & { vwap: NonNullable<AiAsk['vwap']> })]
      : slingshotLines(x)),
    // FD-BOTDIR: the market's score; the side's threshold says which way the bot reads it. FIX-AREASCORE: none when the
    // user turned it off.
    ...(x.score
      ? [
          `Scorul pieței (0–100, 50 neutru; peste 50 favorizează long-ul, sub 50 short-ul): ${x.score.score}.${x.score.limit ? ` Un ${x.side.toUpperCase()} intră ${x.side === 'long' ? 'de la' : 'până la'} ${x.score.limit.value}.` : ''}`,
          ...x.score.parts.map((p) => `- ${WEIGHT_RO[p.key]}: ${p.value === null ? 'fără date' : p.key === 'slingshot' || p.key === 'vwap' ? p.note : `${Math.round(p.value)} (${p.note})`}, pondere ${p.weight}.`),
        ]
      : ['Botul nu folosește scorul pieței (utilizatorul l-a oprit).']),
    `Motivele zilei (+ pozitive, − negative):`,
    ...(x.mood.drivers.length ? x.mood.drivers.map((d) => `- ${d}`) : ['- niciunul']),
    `Știrile simbolului din ultimele 24 h (scor −1…+1):`,
    ...(x.news.headlines.length ? x.news.headlines.map((h) => `- ${h.sentiment === null ? 'fără scor' : h.sentiment.toFixed(2)}: ${h.title}`) : ['- niciuna']),
    `Evenimente cu impact mare (USD) în următoarele 24 h:`,
    ...(x.events.length ? x.events.map((e) => `- peste ${Math.max(0, Math.round((e.ts - now) / 60_000))} min: ${e.title}`) : ['- niciunul']),
    `Ultimele rezultate ale botului (% din suma folosită): ${x.recent.length ? x.recent.map((r) => `${r >= 0 ? '+' : ''}${r.toFixed(1)}%`).join(', ') : 'niciunul'}.`,
    ...(x.alloc
      ? [
          `Suma tranzacției (marja, fără levier; poziția = suma × ${x.alloc.lev}): cel mult ${sum(x.alloc.max, x.alloc.currency)} ${x.alloc.currency}. Propunerea botului: ${sum(x.alloc.suggested, x.alloc.currency)} ${x.alloc.currency} (bugetul liber ${sum(x.alloc.free, x.alloc.currency)} ${x.alloc.currency}, împărțit la ${x.alloc.slots} ${x.alloc.slots === 1 ? 'tranzacție care se mai poate deschide' : 'tranzacții care se mai pot deschide'}).`,
        ]
      : []),
  ];
  return lines.join('\n');
}

/** The AI's answer, or the reason it gave none (no key, a refusal, an error). */
export async function askAi(ai: AiService, log: Logger, userId: number, x: AiAsk, now: number): Promise<{ verdict: BotAiVerdict } | { error: string }> {
  const cfg = await ai.config(userId);
  if (!cfg.key) return { error: 'Nu e pusă nicio cheie AI (Setări → AI).' };
  try {
    const answer = await ai.client(cfg.provider, cfg.key, cfg.model).generate({
      system: x.vwap ? SYSTEM_VWAP : SYSTEM,
      prompt: `${aiPrompt(x, now)}\n\nIntră botul acum?`,
      schema: verdictSchema,
      name: 'bot_verdict',
      maxTokens: 4000,
      effort: 'low',
      timeoutMs: 60_000,
    });
    if (answer.usage) await ai.usage.record(userId, 'bot', { input: answer.usage.input, output: answer.usage.output, model: cfg.model });
    if (!answer.parsed) return { error: answer.stop === 'refusal' ? 'AI-ul a refuzat să răspundă.' : 'Răspunsul AI-ului nu a putut fi citit.' };
    return { verdict: answer.parsed };
  } catch (err) {
    log.warn(`bot: ${cfg.provider} failed (${aiErrorLine(err)})`);
    return { error: `AI-ul nu a răspuns: ${describeAiError(err)}.` };
  }
}
