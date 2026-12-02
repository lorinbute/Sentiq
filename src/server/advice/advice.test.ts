// FD-AIADVICE: the checks and the ticket's fields (§4, §5), the stats the AI reads (§3), and the service: the user's
// own key, the latest kept 30 minutes, a pause of 2 minutes, one analysis for two requests at once, the usage counted.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Candle } from '../../shared/indicator/slingshot.ts';
import type { TradingCaps } from '../../shared/trading.ts';
import { AiService } from '../ai/service.ts';
import type { AiAnswer, AiClient } from '../ai/types.ts';
import { loadConfig } from '../config.ts';
import { createContext, type AppContext } from '../context.ts';
import { silentLogger } from '../log.ts';
import { SecretBox } from '../secrets/crypto.ts';
import type { NliScorer } from '../sentiment/local.ts';
import { testDb } from '../test/db.ts';
import { FreeMoneyMemory } from '../exchange/free-money.ts';
import type { InstrumentInfo } from '../../shared/trading.ts';
import { agoRo, candleRows, higherTfs, ibsOf, marketFor, pickAccount, readAccount, tfStats, tradeSymbol, type AdviceAccount, type AdviceContext, type AdviceRequest } from './context.ts';
import { ADVICE_COOLDOWN_MS, ADVICE_KEEP_MS, AdviceCooldownError, AdviceFailedError, AdviceService, AdviceUnavailableError, checkAdvice, type AdviceContent } from './service.ts';

const LONG: AdviceContent = {
  decision: 'long',
  confidence: 68,
  headline: 'Trend în sus pe 1h și 1 zi.',
  horizon: 'câteva ore',
  entryType: 'market',
  entryPrice: 100,
  stopLoss: 97,
  takeProfit: 106,
  leverage: 2,
  amount: 300,
  reasons: [{ source: 'grafic', text: 'Peste EMA50.' }],
  risks: ['CPI mâine.'],
  invalidation: 'Închidere sub 97.',
};
const acct = (over: Partial<AdviceAccount> = {}): AdviceAccount => ({
  accountId: 7,
  label: 'Bybit',
  exchange: 'bybit',
  kind: 'crypto',
  markets: ['spot', 'futures'],
  free: 1000,
  currency: 'USDT',
  maxLeverage: 10,
  canShort: true,
  amountIn: ['base', 'quote'],
  margined: true,
  etoro: false,
  freeAt: null,
  positionsValue: null,
  ...over,
});
const BTC: AdviceRequest = { symbol: 'BTC/USDT', asset: 'crypto', tf: '1h' };
const AAPL: AdviceRequest = { symbol: 'AAPL', asset: 'stock', tf: '1h' };

describe('the checks and the ticket (FD-AIADVICE §4, §5)', () => {
  it('a long at market on futures: the position value (sum × leverage), the perpetual, the levels as they are', () => {
    const r = checkAdvice(LONG, 100, acct(), BTC);
    expect(r.blocked).toBeNull();
    expect(r.notes).toEqual([]);
    expect(r.ticket).toEqual({ accountId: 7, kind: 'crypto', market: 'futures', symbol: 'BTC/USDT:USDT', side: 'buy', orderKind: 'market', price: null, stopLoss: 97, takeProfit: 106, leverage: 2, amount: 600, amountIn: 'quote', margin: 300 });
  });

  it('a long with leverage 1 on a spot account: spot, the sum itself, leverage 1', () => {
    const r = checkAdvice({ ...LONG, leverage: 1 }, 100, acct({ markets: ['spot'], margined: false, canShort: false }), BTC);
    expect(r.ticket).toMatchObject({ market: 'spot', symbol: 'BTC/USDT', amount: 300, leverage: 1 });
  });

  it('a short with a limit: sell, the limit price, futures', () => {
    const r = checkAdvice({ ...LONG, decision: 'short', entryType: 'limit', entryPrice: 102, stopLoss: 105, takeProfit: 95 }, 100, acct(), BTC);
    expect(r.ticket).toMatchObject({ side: 'sell', orderKind: 'limit', price: 102, stopLoss: 105, takeProfit: 95, market: 'futures' });
  });

  it('eToro: the sum invested, the leverage apart; a share on its "stock" market', () => {
    const r = checkAdvice({ ...LONG, leverage: 2 }, 100, acct({ exchange: 'etoro', kind: 'stocks', markets: ['stock'], margined: false, etoro: true, currency: 'USD', maxLeverage: 5 }), AAPL);
    expect(r.ticket).toMatchObject({ market: 'stock', symbol: 'AAPL', amount: 300, leverage: 2, amountIn: 'quote' });
  });

  it('eToro: 3× becomes 2× (it takes 1×, 2×, 5×), a limit entry becomes „at a price” (market-if-touched), both noted', () => {
    const etoro = acct({ exchange: 'etoro', kind: 'stocks', markets: ['stock'], margined: false, etoro: true, currency: 'USD', maxLeverage: 5 });
    const r = checkAdvice({ ...LONG, leverage: 3, entryType: 'limit', entryPrice: 99 }, 100, etoro, AAPL);
    expect(r.ticket).toMatchObject({ leverage: 2, orderKind: 'mit', price: 99 });
    expect(r.notes).toEqual(['La eToro levierul e 1×, 2× sau 5×: biletul are 2× în loc de 3×.']);
    expect(checkAdvice({ ...LONG, leverage: 5 }, 100, etoro, AAPL).ticket).toMatchObject({ leverage: 5, orderKind: 'market', price: null });
  });

  it('the platforms with a limit order keep a limit entry (Kraken spot, Trading 212)', () => {
    const r = checkAdvice({ ...LONG, leverage: 1, entryType: 'limit', entryPrice: 99 }, 100, acct({ exchange: 'kraken', markets: ['spot'], margined: false, canShort: false }), BTC);
    expect(r.ticket?.orderKind).toBe('limit');
    const t212 = acct({ exchange: 'trading212', kind: 'stocks', markets: ['stock'], margined: false, canShort: false, maxLeverage: 1 });
    expect(checkAdvice({ ...LONG, leverage: 1, entryType: 'limit', entryPrice: 99 }, 100, t212, AAPL).ticket).toMatchObject({ orderKind: 'limit', price: 99 });
  });

  it('Paper: the position value, whatever the market', () => {
    const r = checkAdvice(LONG, 100, acct({ exchange: 'paper', kind: 'stocks', markets: ['stock'], margined: true }), AAPL);
    expect(r.ticket).toMatchObject({ market: 'stock', amount: 600, leverage: 2 });
  });

  it('a platform that takes units only: the units of the sum at the entry', () => {
    const r = checkAdvice({ ...LONG, leverage: 1 }, 100, acct({ markets: ['spot'], amountIn: ['base'] }), BTC);
    expect(r.ticket).toMatchObject({ amount: 3, amountIn: 'base', margin: 300 });
  });

  it('the leverage over the maximum comes down; a sum over the free money stays, with what to free (the user may sell positions)', () => {
    const r = checkAdvice({ ...LONG, leverage: 20, amount: 1500 }, 100, acct({ maxLeverage: 5, free: 800, positionsValue: 4000 }), BTC);
    expect(r.ticket).toMatchObject({ leverage: 5, amount: 7500, margin: 1500 });
    expect(r.notes).toEqual([
      'Levierul propus (20×) e peste maximul contului: 5×.',
      'Banii liberi acum: 800.00 USDT. Pentru suma recomandată (1500.00 USDT) ar trebui eliberați ~700.00 USDT, de exemplu vânzând din pozițiile deschise, înainte de ordin.',
    ]);
    // No free money at all (two trades took it): the sum is still the recommended one.
    const none = checkAdvice({ ...LONG, amount: 300 }, 100, acct({ free: 0, positionsValue: 5000 }), BTC);
    expect(none.ticket).toMatchObject({ margin: 300, amount: 600 });
    expect(none.notes[0]).toMatch(/^Banii liberi acum: 0.00 USDT\. .* ~300.00 USDT/);
  });

  it('a sum over the whole account (free money and positions) comes down to it', () => {
    const r = checkAdvice({ ...LONG, amount: 9000 }, 100, acct({ free: 100, positionsValue: 900 }), BTC);
    expect(r.ticket).toMatchObject({ margin: 1000 });
    expect(r.notes[0]).toBe('Suma propusă e peste tot contul (bani liberi și poziții): 1000.00 USDT.');
  });

  it('free money unknown: no sum (the ticket opens without one), with a note; no sum proposed: none either', () => {
    const unknown = checkAdvice(LONG, 100, acct({ free: null }), BTC);
    expect(unknown.notes).toEqual(['Banii liberi ai contului nu s-au putut citi: suma o alegi în bilet.']);
    expect(unknown.ticket).toMatchObject({ amount: null, margin: null, leverage: 2 });
    expect(checkAdvice({ ...LONG, amount: 0 }, 100, acct(), BTC).ticket?.amount).toBeNull();
  });

  it('free money from an earlier read (the account did not answer now): the sum kept, the age said', () => {
    const now = Date.UTC(2026, 10, 25, 12);
    const r = checkAdvice(LONG, 100, acct({ free: 1000, freeAt: now - 12 * 60_000 }), BTC, now);
    expect(r.ticket).toMatchObject({ amount: 600, margin: 300 });
    expect(r.notes).toEqual(['Contul nu a răspuns acum: banii liberi (1000.00 USDT) sunt ultimii citiți, cu 12 min înainte de analiză. Verifică suma.']);
  });

  it('levels on the wrong side, a far limit, missing numbers: shown, not executable, with the reason', () => {
    expect(checkAdvice({ ...LONG, stopLoss: 101 }, 100, acct(), BTC).blocked).toBe('Stop loss-ul nu e sub intrare. Cere din nou.');
    expect(checkAdvice({ ...LONG, takeProfit: 99 }, 100, acct(), BTC).blocked).toBe('Take profit-ul nu e peste intrare. Cere din nou.');
    expect(checkAdvice({ ...LONG, decision: 'short', stopLoss: 99, takeProfit: 95 }, 100, acct(), BTC).blocked).toBe('Stop loss-ul nu e peste intrare. Cere din nou.');
    expect(checkAdvice({ ...LONG, decision: 'short', stopLoss: 105, takeProfit: 101 }, 100, acct(), BTC).blocked).toBe('Take profit-ul nu e sub intrare. Cere din nou.');
    expect(checkAdvice({ ...LONG, entryType: 'limit', entryPrice: 70, stopLoss: 65, takeProfit: 80 }, 100, acct(), BTC).blocked).toBe('Prețul limită e la peste 20% de prețul de acum. Cere din nou.');
    expect(checkAdvice({ ...LONG, stopLoss: 0 }, 100, acct(), BTC).blocked).toBe('Nivelurile lipsesc din răspuns. Cere din nou.');
  });

  it('no account, a short where the account cannot, no trade', () => {
    expect(checkAdvice(LONG, 100, null, BTC)).toMatchObject({ ticket: null, blocked: 'Niciun cont cu tranzacționarea pornită nu tranzacționează acest simbol.' });
    expect(checkAdvice({ ...LONG, decision: 'short', stopLoss: 103, takeProfit: 94 }, 100, acct({ canShort: false, label: 'Trading 212' }), AAPL).blocked).toBe('Contul Trading 212 nu poate deschide short pe AAPL.');
    expect(checkAdvice({ ...LONG, decision: 'none' }, 100, acct(), BTC)).toEqual({ ticket: null, blocked: null, notes: [] });
  });
});

describe('what the AI reads (FD-AIADVICE §3)', () => {
  // The last closed candle (the one before the last) has 3× the volume; the last, still forming, almost none.
  const candles = (n: number, f: (i: number) => number): Candle[] => Array.from({ length: n }, (_, i) => ({ t: Date.UTC(2026, 10, 1) + i * 3_600_000, o: f(i), h: f(i) + 1, l: f(i) - 1, c: f(i), v: i === n - 2 ? 300 : i === n - 1 ? 5 : 100 }));

  it('two timeframes above the chart\'s, among those allowed', () => {
    expect(higherTfs('5m', ['5m', '15m', '1h', '4h', '1d', '1w'])).toEqual(['15m', '1h']);
    expect(higherTfs('1h', ['1h', '4h', '1d', '1w'])).toEqual(['4h', '1d']);
    expect(higherTfs('1d', ['1d', '1w'])).toEqual(['1w']);
    expect(higherTfs('1h', ['1d', '1w'])).toEqual(['1d', '1w']);
  });

  it('the stats of a steady rise: price over the EMAs, RSI high, the range, the volume of the last closed candle', () => {
    const s = tfStats('1h', candles(250, (i) => 100 + i))!;
    expect(s.close).toBe(349);
    expect(s.ema20).toBeLessThan(349);
    expect(s.ema200).toBeLessThan(s.ema20!);
    expect(s.rsi14).toBe(100);
    expect(s.hi20).toBe(350);
    expect(s.lo20).toBe(329);
    expect(s.chg20Pct).toBeCloseTo((349 / 329 - 1) * 100, 6);
    expect(s.relVol).toBe(3);
    expect(tfStats('1h', candles(30, (i) => 100 + i))!.ema200).toBeNull();
  });

  it('the last 40 candles, compact; the weak close of a day', () => {
    const rows = candleRows(candles(50, (i) => 100 + i));
    expect(rows).toHaveLength(40);
    expect(rows[38]).toBe('2026-11-03 00:00 O 148 H 149 L 147 C 148 V 300');
    expect(ibsOf({ t: 0, o: 10, h: 12, l: 8, c: 8.4, v: 0 })).toBeCloseTo(0.1, 10);
    expect(candleRows([{ t: 0, o: 0.000123456, h: 1234.5678, l: 1.23456, c: 99.5, v: 1.6 }])[0]).toBe('1970-01-01 00:00 O 0.00012346 H 1234.57 L 1.2346 C 99.5 V 2');
    expect(ibsOf({ t: 0, o: 10, h: 10, l: 10, c: 10, v: 0 })).toBeNull();
  });

  it('the account: the one picked last for the kind, else the first that trades the symbol', () => {
    const caps = (over: Partial<TradingCaps>[]): TradingCaps[] => over.map((o, i) => ({ accountId: i + 1, exchange: 'bybit', label: `A${i + 1}`, env: 'real', kind: 'crypto', supported: true, enabled: true, markets: ['spot'], reason: null, ...o }));
    const list = caps([{ kind: 'stocks', exchange: 'etoro', markets: ['stock'] }, {}, { enabled: false }, {}]);
    expect(pickAccount(list, 4, BTC)?.accountId).toBe(4);
    expect(pickAccount(list, 3, BTC)?.accountId).toBe(2);
    expect(pickAccount(list, undefined, AAPL)?.accountId).toBe(1);
  });

  it('the market and the symbol on it', () => {
    expect(marketFor({ kind: 'crypto', markets: ['spot', 'futures'] }, true)).toBe('futures');
    expect(marketFor({ kind: 'crypto', markets: ['spot', 'futures'] }, false)).toBe('spot');
    expect(marketFor({ kind: 'crypto', markets: ['futures'] }, false)).toBe('futures');
    expect(marketFor({ kind: 'stocks', markets: ['stock'] }, true)).toBe('stock');
    expect(tradeSymbol('ETH/USDC', 'futures')).toBe('ETH/USDC:USDC');
    expect(tradeSymbol('ETH/USDC', 'spot')).toBe('ETH/USDC');
    // A share as it is (FD-NOFX: no pair or commodity any more).
    expect(tradeSymbol('AAPL', 'stock')).toBe('AAPL');
  });
});

describe('the free money when the account does not answer (FD-AIADVICE §5)', () => {
  it('the memory: the newest read per account, market and currency; nothing for an unknown figure; forgotten with the account', () => {
    const m = new FreeMoneyMemory();
    m.remember(7, 'spot', 'usdt', 500, 1_000);
    m.remember(7, 'spot', 'USDT', 450, 500);
    m.remember(7, 'spot', 'USDT', null, 2_000);
    m.remember(7, 'spot', 'USDT', Number.NaN, 2_000);
    expect(m.latest(7, 'spot', 'USDT')).toEqual({ value: 500, currency: 'USDT', at: 1_000 });
    m.remember(7, 'spot', 'USDC', 80, 3_000);
    expect(m.latest(7, 'spot')).toEqual({ value: 80, currency: 'USDC', at: 3_000 });
    expect(m.latest(7, 'futures', 'USDT')).toBeNull();
    m.forget(7);
    expect(m.latest(7, 'spot', 'USDT')).toBeNull();
  });

  const caps: TradingCaps[] = [{ accountId: 3, exchange: 'etoro', label: 'eToro', env: 'real', kind: 'stocks', supported: true, enabled: true, markets: ['stock'], reason: null }];
  const deps = (instrument: () => Promise<InstrumentInfo>, freeMoney: FreeMoneyMemory) => ({
    trading: { caps: async () => caps, instrument } as never,
    settings: { forUser: async () => ({ orderTicket: { lastAccount: {}, accounts: {} } }) } as never,
    paper: { account: async () => undefined } as never,
    freeMoney,
    portfolio: async () => ({ currency: 'USD', balances: [], positions: [], errors: {} }) as never,
  });
  const now = Date.UTC(2026, 10, 25, 12);

  it('eToro does not answer: the last cash read is sent with its age, and the account keeps it', async () => {
    const m = new FreeMoneyMemory();
    m.remember(3, 'stock', 'USD', 5000, now - 12 * 60_000);
    const missing: string[] = [];
    const r = await readAccount(deps(async () => { throw new Error('eToro: timeout'); }, m), 1, AAPL, missing, now);
    expect(r?.account).toMatchObject({ free: 5000, currency: 'USD', freeAt: now - 12 * 60_000 });
    expect(r?.lines.join('\n')).toContain('Bani liberi: 5000.00 USD (ultima citire din cont, de acum 12 min; contul nu a răspuns acum)');
    expect(missing).toEqual([]);
  });

  it('it answers: its figure now, no age; never read before and no answer now: unknown, said', async () => {
    const m = new FreeMoneyMemory();
    m.remember(3, 'stock', 'USD', 5000, now - 60 * 60_000);
    const ins = { market: 'stock', symbol: 'AAPL', ref: '1001', name: 'Apple', currency: 'USD', base: 'AAPL', last: 230, amountStep: null, minAmount: null, minCost: null, priceStep: null, contractSize: null, maxLeverage: 5, availableQuote: 4200, availableBase: 0, position: null } as InstrumentInfo;
    const fresh = await readAccount(deps(async () => ins, m), 1, AAPL, [], now);
    expect(fresh?.account).toMatchObject({ free: 4200, freeAt: null });
    expect(fresh?.lines.join('\n')).toContain('Bani liberi: 4200.00 USD.');
    // The positions' value (none here) and the account's total.
    expect(fresh?.lines.join('\n')).toContain('vânzându-le se eliberează bani): 0.00 USD; cu banii liberi, contul are în total ~4200.00 USD.');
    expect(fresh?.account.positionsValue).toBe(0);
    const missing: string[] = [];
    const none = await readAccount(deps(async () => { throw new Error('down'); }, new FreeMoneyMemory()), 1, AAPL, missing, now);
    expect(none?.account).toMatchObject({ free: null, freeAt: null });
    expect(none?.lines.join('\n')).toContain('Bani liberi: necunoscuți.');
    expect(missing).toEqual(['banii liberi ai contului']);
  });

  it("the Tranzacții page keeps eToro's cash (the order form's figure), and nothing when it was not read", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'sq-advice-free-'));
    let cash: number | null = 5000;
    const broker = () => ({ test: async () => {}, load: async () => ({ currency: 'USD', balances: [], positions: [], orders: [], fills: [], cash, errors: {} }) });
    try {
      const c = await createContext({ ...loadConfig({ SENTIQ_DATA_DIR: dir } as NodeJS.ProcessEnv), webDist: path.join(dir, 'x') }, silentLogger, { nli: fakeNli, box: new SecretBox(Buffer.alloc(32, 6)), db: await testDb(), marketTape: null, brokerFactory: broker as never });
      const id = (await c.accounts.create(1, { exchange: 'etoro', label: 'eToro', env: 'real', credentials: { publicKey: 'pub-test-0000', userKey: 'user-test-0000' } })).id;
      await c.accounts.portfolio(id);
      expect(c.accounts.freeMoney.latest(id, 'stock', 'USD')).toMatchObject({ value: 5000, currency: 'USD' });
      cash = null;
      await c.accounts.portfolio(id, true);
      expect(c.accounts.freeMoney.latest(id, 'stock', 'USD')?.value).toBe(5000);
      await c.accounts.delete(id);
      expect(c.accounts.freeMoney.latest(id, 'stock', 'USD')).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('an age for the AI: minutes, hours, days', () => {
    expect(agoRo(12 * 60_000)).toBe('12 min');
    expect(agoRo(5 * 3_600_000)).toBe('5 h');
    expect(agoRo(3 * 86_400_000)).toBe('3 zile');
  });
});

const KEY = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz';
const fakeNli: NliScorer = { status: () => ({ state: 'ready', progress: 100, error: null, model: 'fake' }), warmUp: () => {}, score: async () => 0, onReady: () => {} };

describe('the advice service (FD-AIADVICE §2)', () => {
  let dir: string;
  let ctx: AppContext;
  beforeEach(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'sq-advice-'));
    ctx = await createContext({ ...loadConfig({ SENTIQ_DATA_DIR: dir } as NodeJS.ProcessEnv), webDist: path.join(dir, 'x') }, silentLogger, { nli: fakeNli, box: new SecretBox(Buffer.alloc(32, 6)), db: await testDb(), marketTape: null });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const context: AdviceContext = { prompt: 'DATE', read: ['grafic 1h, 4h, 1 zi', 'VWAP și sesiunile (15m)'], missing: ['VIX'], price: 100, account: acct() };
  function make(answer: () => Promise<AiAnswer<unknown>>, build: () => Promise<AdviceContext> = async () => context) {
    const calls: { prompt: string; name: string }[] = [];
    const ai = new AiService({
      db: ctx.db,
      settings: ctx.settings,
      log: silentLogger,
      clientFactory: (provider, _key, model): AiClient => ({
        provider,
        model,
        generate: async (req) => {
          calls.push({ prompt: req.prompt, name: req.name });
          return (await answer()) as never;
        },
      }),
    });
    return { svc: new AdviceService({ db: ctx.db, ai, log: silentLogger, build: () => build() }), calls, ai };
  }

  it('without a key of the provider chosen: no request', async () => {
    const { svc, calls } = make(async () => ({ parsed: LONG, stop: 'done', usage: null }));
    await expect(svc.generate(1, BTC)).rejects.toBeInstanceOf(AdviceUnavailableError);
    expect(calls).toHaveLength(0);
  });

  it('a new analysis: kept with its ticket and what it read; shown for 30 minutes; the usage counted as advice', async () => {
    await ctx.settings.setAiKey(1, 'anthropic', KEY);
    const { svc, calls, ai } = make(async () => ({ parsed: LONG, stop: 'done', usage: { input: 900, output: 300 } }));
    const t0 = Date.now();
    const a = await svc.generate(1, BTC, t0);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.name).toBe('trade_advice');
    expect(calls[0]!.prompt).toContain('DATE');
    expect(a).toMatchObject({ symbol: 'BTC/USDT', tf: '1h', price: 100, read: ['grafic 1h, 4h, 1 zi', 'VWAP și sesiunile (15m)'], missing: ['VIX'], blocked: null, ticket: { side: 'buy', amount: 600 } });
    expect((await svc.latest(1, BTC, a.createdAt + 60_000))?.content.decision).toBe('long');
    expect(await svc.latest(1, BTC, a.createdAt + ADVICE_KEEP_MS + 1)).toBeNull();
    expect(await svc.latest(1, { symbol: 'BTC/USDT', tf: '4h' }, a.createdAt)).toBeNull();
    expect(await svc.latest(2, BTC, a.createdAt)).toBeNull();
    const use = await ai.usage.today(1);
    expect(use.advice).toMatchObject({ calls: 1, input: 900, output: 300 });
  });

  it('a new one within 2 minutes is refused with when; after them it is made', async () => {
    await ctx.settings.setAiKey(1, 'anthropic', KEY);
    const { svc, calls } = make(async () => ({ parsed: LONG, stop: 'done', usage: null }));
    const a = await svc.generate(1, BTC);
    const err = await svc.generate(1, BTC, a.createdAt + 30_000).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AdviceCooldownError);
    expect((err as AdviceCooldownError).retryAt).toBe(a.createdAt + ADVICE_COOLDOWN_MS);
    expect(await svc.retryAt(1, BTC, a.createdAt + 30_000)).toBe(a.createdAt + ADVICE_COOLDOWN_MS);
    // Another timeframe is its own.
    await svc.generate(1, { ...BTC, tf: '4h' }, a.createdAt + 30_000);
    await svc.generate(1, BTC, a.createdAt + ADVICE_COOLDOWN_MS + 1);
    expect(calls).toHaveLength(3);
  });

  it('two requests at once (the site and the phone) get one analysis', async () => {
    await ctx.settings.setAiKey(1, 'anthropic', KEY);
    let release: () => void = () => {};
    const { svc, calls } = make(() => new Promise((r) => (release = () => r({ parsed: LONG, stop: 'done', usage: null }))));
    const p1 = svc.generate(1, BTC);
    const p2 = svc.generate(1, BTC);
    // The AI is asked once the user's choice and the pause are read (the database).
    const end = Date.now() + 30_000;
    while (calls.length === 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
    release();
    const [a, b] = await Promise.all([p1, p2]);
    expect(a).toBe(b);
    expect(calls).toHaveLength(1);
  });

  it('a refusal, an unreadable answer, a chart that cannot be read: failed, with the reason; nothing kept', async () => {
    await ctx.settings.setAiKey(1, 'anthropic', KEY);
    await expect(make(async () => ({ parsed: null, stop: 'refusal', usage: null })).svc.generate(1, BTC)).rejects.toThrow('a refuzat să facă analiza');
    await expect(make(async () => ({ parsed: null, stop: 'other', usage: null })).svc.generate(1, BTC)).rejects.toThrow('nu a putut fi citit');
    const failed = make(
      async () => ({ parsed: LONG, stop: 'done', usage: null }),
      async () => Promise.reject(new Error('no candles')),
    );
    const err = await failed.svc.generate(1, BTC).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AdviceFailedError);
    expect((err as Error).message).toBe('Graficul nu s-a putut citi acum. Încearcă din nou.');
    expect(failed.calls).toHaveLength(0);
    expect(await failed.svc.latest(1, BTC)).toBeNull();
  });

  it('a view whose levels do not fit: kept and shown, not executable', async () => {
    await ctx.settings.setAiKey(1, 'anthropic', KEY);
    const a = await make(async () => ({ parsed: { ...LONG, stopLoss: 120 }, stop: 'done', usage: null })).svc.generate(1, BTC);
    expect(a.ticket).toBeNull();
    expect(a.blocked).toBe('Stop loss-ul nu e sub intrare. Cere din nou.');
  });
});
