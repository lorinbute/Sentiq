// FD-TRADING, TD-TRADING §8: the brokers' orders over a simulated HTTP: what leaves (path, body, headers), what comes
// back, and how their refusals are explained.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setFetchImpl } from '../../net/http.ts';
import type { OrderTicket } from '../../../shared/trading.ts';
import { AlpacaTrader } from './alpaca.ts';
import { closePlan, EtoroTrader, nthRequestId, resetEtoroCaches } from './etoro.ts';
import { resetTrading212Cache, Trading212Trader } from './trading212.ts';

const KEY = '0f3c2a1e-5b6d-4c7e-8f90-a1b2c3d4e5f6';
const ticket = (t: Partial<OrderTicket>): OrderTicket => ({ accountId: 1, idemKey: KEY, market: 'stock', symbol: 'AAPL', side: 'buy', kind: 'market', amount: 2, amountIn: 'base', ...t });

interface Sent {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

/** Answers by `METHOD path-fragment`; records every request. */
// FIX-ETOROLIMIT: eToro's instruments and the late rates' pause are kept across a trader's calls: each test starts clean.
beforeEach(() => resetEtoroCaches());

function serve(routes: [string, (s: Sent) => { status?: number; body?: unknown }][]): Sent[] {
  const sent: Sent[] = [];
  setFetchImpl((async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const s: Sent = { url, method, headers, body: init?.body ? JSON.parse(String(init.body)) : undefined };
    sent.push(s);
    const hit = routes.find(([k]) => {
      const [m, frag] = k.split(' ');
      return m === method && url.includes(frag as string);
    });
    if (!hit) return new Response('{"message":"no route"}', { status: 404 });
    const r = hit[1](s);
    return new Response(r.body === undefined ? '' : JSON.stringify(r.body), { status: r.status ?? 200 });
  }) as typeof fetch);
  return sent;
}

afterEach(() => {
  setFetchImpl(null);
  resetTrading212Cache();
});

describe('Trading 212 (FD-TRADING)', () => {
  const instruments = [
    { ticker: 'AAPL_US_EQ', shortName: 'AAPL', name: 'Apple', currencyCode: 'USD', isin: 'US0378331005', type: 'STOCK' },
    { ticker: 'VODl_EQ', shortName: 'VOD', name: 'Vodafone', currencyCode: 'GBX', isin: 'GB00BH4HKS39', type: 'STOCK' },
  ];
  const base = (extra: [string, (s: Sent) => { status?: number; body?: unknown }][] = []) =>
    serve([
      ['GET /equity/metadata/instruments', () => ({ body: instruments })],
      ['GET /equity/account/summary', () => ({ body: { currency: 'EUR', cash: { availableToTrade: 1000 } } })],
      ['GET /equity/positions', () => ({ body: [{ instrument: { ticker: 'AAPL_US_EQ' }, quantity: 5, quantityAvailableForTrading: 4, currentPrice: 200 }] })],
      ...extra,
    ]);

  it('finds the instrument, sells a held share with a limit (negative quantity), cancels by id', async () => {
    const sent = base([
      ['POST /equity/orders/limit', () => ({ body: { id: 123, status: 'NEW' } })],
      ['DELETE /equity/orders/123', () => ({ body: {} })],
    ]);
    const t = new Trading212Trader({ apiKey: 'key-1234', secret: 'sec-1234' }, 'demo');
    const ins = await t.instrument('stock', 'aapl');
    expect(ins).toMatchObject({ symbol: 'AAPL', ref: 'AAPL_US_EQ', currency: 'USD', availableQuote: 1000, availableBase: 4, last: 200 });
    const p = await t.normalize(ticket({ side: 'sell', kind: 'limit', amount: 3, price: 210, tif: 'gtc' }));
    expect(p).toMatchObject({ errors: [], amount: 3, value: 630, currency: 'USD' });
    expect(p.warnings.join(' ')).toMatch(/Instrumentul e în USD, contul în EUR/);
    expect(await t.place(p)).toMatchObject({ status: 'open', orderId: '123' });
    const order = sent.find((s) => s.method === 'POST')!;
    expect(order.url).toBe('https://demo.trading212.com/api/v0/equity/orders/limit');
    expect(order.body).toEqual({ ticker: 'AAPL_US_EQ', quantity: -3, limitPrice: 210, timeValidity: 'GOOD_TILL_CANCEL' });
    expect(order.headers.authorization).toBe(`Basic ${Buffer.from('key-1234:sec-1234').toString('base64')}`);
    expect(await t.cancel({ orderId: '123', symbol: 'AAPL', market: 'stock', trigger: false })).toMatchObject({ status: 'cancelled' });
    expect(sent.at(-1)).toMatchObject({ method: 'DELETE', url: 'https://demo.trading212.com/api/v0/equity/orders/123' });
    // The instrument list (1 request a minute) is read once; the summary and the positions once for checking and sending
    // (Trading 212 answers them once every few seconds).
    expect(sent.filter((s) => s.url.includes('instruments'))).toHaveLength(1);
    expect(sent.filter((s) => s.url.includes('account/summary'))).toHaveLength(1);
  });

  it('refuses selling more than is held, by value, TP / SL, and explains a key without "Orders: Execute"', async () => {
    base([['POST /equity/orders/market', () => ({ status: 403, body: { message: 'Scope(orders:execute) missing for API key' } })]]);
    const t = new Trading212Trader({ apiKey: 'k', secret: 's' }, 'live');
    expect((await t.normalize(ticket({ side: 'sell', amount: 5 }))).errors.join(' ')).toMatch(/Ai disponibil 4 AAPL; vinzi 5/);
    expect((await t.normalize(ticket({ symbol: 'VOD', side: 'sell', amount: 1 }))).errors.join(' ')).toMatch(/Nu deții VOD/);
    expect((await t.normalize(ticket({ amountIn: 'quote', amount: 100 }))).errors.join(' ')).toMatch(/doar pe cantitate/);
    expect((await t.normalize(ticket({ stopLoss: 150 }))).errors.join(' ')).toMatch(/TP \/ SL/);
    await expect(t.normalize(ticket({ symbol: 'ZZZZ' }))).rejects.toMatchObject({ code: 'INVALID' });
    const p = await t.normalize(ticket({ amount: 1, extendedHours: true }));
    await expect(t.place(p)).rejects.toMatchObject({ code: 'PERMISSION', message: expect.stringMatching(/Orders: Execute/) });
  });
});

describe('eToro (FD-TRADING)', () => {
  const portfolio = { clientPortfolio: { credit: 5000, positions: [
    { positionID: 111, instrumentID: 1001, units: 2, isBuy: true, leverage: 1, openRate: 180 },
    { positionID: 112, instrumentID: 1001, units: 3, isBuy: true, leverage: 1, openRate: 190 },
  ] } };
  const search = { items: [{ instrumentId: 1001, internalSymbolFull: 'AAPL', displayname: 'Apple' }] };

  it('opens by amount with the request id of the form, then reads the outcome (filled)', async () => {
    const sent = serve([
      ['GET /market-data/search', () => ({ body: search })],
      ['GET /trading/info/real/pnl', () => ({ body: portfolio })],
      ['GET /instruments/rates', () => ({ body: { rates: [{ instrumentId: 1001, ask: 200, date: new Date().toISOString() }] } })],
      ['POST /api/v2/trading/execution/orders', () => ({ body: { orderId: 777, referenceId: KEY } })],
      ['GET /api/v2/trading/info/orders:lookup', () => ({ body: { orderId: 777, status: { id: 3 } } })],
    ]);
    const t = new EtoroTrader({ publicKey: 'pub-123', userKey: 'usr-123' }, 'real', async () => undefined);
    const p = await t.normalize(ticket({ amount: 500, amountIn: 'quote', takeProfit: 250 }));
    expect(p).toMatchObject({ errors: [], value: 500, margin: 500, amount: 2.5, available: 5000 });
    // FIX-ETOROAMOUNT: the sum is what is invested; at 5× the position is 5 times it, the cash measured on the sum.
    const five = await t.normalize(ticket({ amount: 1500, amountIn: 'quote', leverage: 5, stopLoss: 180 }));
    expect(five).toMatchObject({ errors: [], value: 7500, margin: 1500, amount: 37.5 });
    expect(five.warnings.join(' ')).not.toMatch(/Disponibil/);
    const more = await t.normalize(ticket({ amount: 6000, amountIn: 'quote', leverage: 5, stopLoss: 180 }));
    expect(more.warnings.join(' ')).toMatch(/Disponibil: 5000 USD; poziția cere 6000/);
    expect(await t.place(p)).toMatchObject({ status: 'filled', orderId: '777' });
    const order = sent.find((s) => s.method === 'POST' && s.url.includes('/execution/orders'))!;
    expect(order.headers['x-request-id']).toBe(KEY);
    expect(order.headers['x-api-key']).toBe('pub-123');
    expect(order.body).toEqual({ action: 'open', transaction: 'buy', instrumentId: 1001, orderType: 'mkt', leverage: 1, amount: 500, orderCurrency: 'usd', takeProfitRate: 250 });
  });

  it("FD-ETOROFEES §2: an opening's costs as eToro quotes them (kept 60 s), else the rule (a 429 pauses the asking)", async () => {
    let limited = false;
    const sent = serve([
      ['GET /market-data/search', () => ({ body: search })],
      ['GET /trading/info/real/pnl', () => ({ body: portfolio })],
      ['GET /instruments/rates', () => ({ body: { rates: [{ instrumentId: 1001, ask: 200, date: new Date().toISOString() }] } })],
      [
        'POST /api/v2/trading/info/costs',
        () =>
          limited
            ? { status: 429, body: {} }
            : {
                body: {
                  instrumentId: 1001,
                  symbol: 'AAPL',
                  costs: [
                    { costType: 'markup', value: 0, currency: 'USD' },
                    { costType: 'marketSpread', value: 0.4, currency: 'USD' },
                    { costType: 'transactionFee', value: 1.5, currency: 'USD' },
                    { costType: 'overnightFee', value: 0.12, currency: 'USD' },
                    { costType: 'overWeekendFee', value: 0.36, currency: 'USD' },
                    { costType: 'sdrt', value: 0, currency: 'USD' },
                  ],
                },
              },
      ],
    ]);
    const t = new EtoroTrader({ publicKey: 'pub-123', userKey: 'usr-123' }, 'real', async () => undefined);
    // 500 USD from the budget at 2×: a position of 1 000 USD.
    const p = await t.normalize(ticket({ amount: 500, amountIn: 'quote', leverage: 2, stopLoss: 180 }));
    expect(p.errors).toEqual([]);
    expect(p.costs).toMatchObject({ open: 1.5, close: 1.5, inPrice: 0.4, overnight: 0.12, weekend: 0.36, entry: 200, budget: 500, quoted: true });
    // 3,40 to cover on 1 000: +0,34%, at 200,68.
    expect(p.costs?.breakEven).toBeCloseTo(200.68, 9);
    expect(p.costs?.breakEvenPct).toBeCloseTo(0.34, 9);
    const asked = () => sent.filter((s) => s.url.includes('/trading/info/costs'));
    expect(asked()).toHaveLength(1);
    expect(asked()[0]?.body).toEqual({ action: 'open', transaction: 'buy', instrumentId: 1001, orderType: 'mkt', leverage: 2, amount: 500, orderCurrency: 'usd', stopLossRate: 180 });
    // The same order with another stop loss: eToro's answer kept.
    await t.normalize(ticket({ amount: 500, amountIn: 'quote', leverage: 2, stopLoss: 170 }));
    expect(asked()).toHaveLength(1);
    // Limited: the rule (0,15% of 1 200 each side, no spread known), and no asking for 20 s.
    limited = true;
    const r = await t.normalize(ticket({ amount: 600, amountIn: 'quote', leverage: 2, stopLoss: 180 }));
    expect(r.costs).toMatchObject({ open: 1.8, close: 1.8, inPrice: null, overnight: null, quoted: false, budget: 600 });
    expect(r.costs?.breakEvenPct).toBeCloseTo(0.3, 9);
    expect(asked()).toHaveLength(2);
    await t.normalize(ticket({ amount: 700, amountIn: 'quote', leverage: 2, stopLoss: 180 }));
    expect(asked()).toHaveLength(2);
    // A short: the price must fall; a real share (1×, long) by the rule: 1 USD each side.
    resetEtoroCaches();
    const short = await t.normalize(ticket({ amount: 1000, amountIn: 'quote', side: 'sell', leverage: 1, stopLoss: 220 }));
    expect(short.costs?.breakEven).toBeLessThan(200);
    const real = await t.normalize(ticket({ amount: 2, amountIn: 'base' }));
    expect(real.costs).toMatchObject({ open: 1, close: 1, budget: 400, quoted: false });
    // With an error in the form (no stop loss at 2×): no costs asked.
    const before = asked().length;
    expect((await t.normalize(ticket({ amount: 500, amountIn: 'quote', leverage: 2 }))).costs).toBeNull();
    expect(asked()).toHaveLength(before);
  });

  it('FIX-ETOROSEARCH: the exact symbol among partial matches, past the first page; then eToro\'s own list; none: refused', async () => {
    const now = Date.parse('2026-11-20T15:00:00Z');
    const fresh = new Date(now - 5_000).toISOString();
    // 100 partial matches on the first page (ANT.24-7, ANTO.L…), the listing itself on the second.
    const partial = Array.from({ length: 100 }, (_, i) => ({ instrumentId: 20_000 + i, internalSymbolFull: i === 0 ? 'ANT.24-7' : `XANT${i}` }));
    const sent = serve([
      ['GET /market-data/search', (x) => ({ body: x.url.includes('internalSymbolFull=ANT&') ? { totalItems: 101, items: x.url.includes('pageNumber=2') ? [{ instrumentId: 15781, internalSymbolFull: 'ANT', displayname: 'Anthropic, PBC', internalAssetClassName: 'Stocks', internalExchangeName: 'Nasdaq' }] : partial } : { totalItems: 0, items: [] } })],
      ['GET instrumentsmetadata', () => ({ body: { InstrumentDisplayDatas: [{ InstrumentID: 16001, SymbolFull: 'NEWCO', InstrumentDisplayName: 'NewCo', InstrumentTypeID: 5, ExchangeID: 5 }] } })],
      ['GET /instruments/rates', (x) => ({ body: { rates: (/instrumentIds=([\d,]+)/.exec(x.url)?.[1] ?? '').split(',').map((id) => ({ instrumentID: Number(id), lastExecution: 101.5, date: fresh })) } })],
    ]);
    const t = new EtoroTrader({ publicKey: 'p', userKey: 'u' }, 'real', async () => undefined);
    expect(await t.price('ANT', now)).toBe(101.5);
    const searches = sent.filter((x) => x.url.includes('/market-data/search'));
    expect(searches.map((x) => /pageNumber=(\d+)/.exec(x.url)?.[1])).toEqual(['1', '2']);
    expect(searches[0]?.url).toContain('pageSize=100');
    expect(sent.find((x) => x.url.includes('/instruments/rates'))?.url).toContain('instrumentIds=15781');
    expect(sent.some((x) => x.url.includes('instrumentsmetadata'))).toBe(false);
    // Not found by the search: eToro's own list of its instruments gives its id.
    expect(await t.price('NEWCO', now)).toBe(101.5);
    // FIX-BOT5S: the rates of every instrument asked lately, in one request.
    expect(sent.filter((x) => x.url.includes('/instruments/rates')).at(-1)?.url).toContain('instrumentIds=15781,16001');
    // In neither: refused, as before.
    await expect(t.price('NOPE', now)).rejects.toThrow('eToro nu are simbolul NOPE.');
  });

  it("FIX-ETOROSTALE: a bot's price only from a rate at most 60 s old (eToro was seen 3 h 26 min late); none without a time", async () => {
    const now = Date.parse('2026-11-19T23:17:05Z');
    let date: string | undefined = '2026-11-19T19:51:03.43Z';
    const sent = serve([
      ['GET /market-data/search', () => ({ body: { items: [{ instrumentId: 1, internalSymbolFull: 'EURUSD' }] } })],
      ['GET /instruments/rates', () => ({ body: { rates: [{ instrumentID: 1, lastExecution: 1.09706, ...(date ? { date } : {}) }] } })],
    ]);
    const t = new EtoroTrader({ publicKey: 'p', userKey: 'u' }, 'real', async () => undefined);
    const rates = () => sent.filter((x) => x.url.includes('/instruments/rates')).length;
    expect(await t.price('EURUSD', now)).toBeNull();
    // FIX-ETOROLIMIT: a late rate pauses the asking for 10 minutes (each would be dropped and costs eToro's limit).
    date = '2026-11-19T23:17:00Z';
    expect(await t.price('EURUSD', now + 60_000)).toBeNull();
    expect(rates()).toBe(1);
    const later = now + 11 * 60_000;
    date = new Date(later - 55_000).toISOString();
    expect(await t.price('EURUSD', later)).toBe(1.09706);
    // FIX-BOT5S: a rate is kept 4 s; the next reads 5 s apart.
    date = undefined;
    expect(await t.price('EURUSD', later + 5_000)).toBeNull();
    date = new Date(later + 10_000 - 61_000).toISOString();
    expect(await t.price('EURUSD', later + 10_000)).toBeNull();
    expect(rates()).toBe(4);
    // The instrument was searched once (its id never changes).
    expect(sent.filter((x) => x.url.includes('/market-data/search'))).toHaveLength(1);
  });

  it('FIX-ETOROSTALE: the order form takes eToro\'s rate only fresh, else the market data\'s (Nasdaq), else none', async () => {
    serve([
      ['GET /market-data/search', (s) => ({ body: { items: s.url.includes('GOLD') ? [{ instrumentId: 18, internalSymbolFull: 'GOLD', internalAssetClassName: 'Commodity', internalExchangeName: 'Commodity' }] : [{ instrumentId: 1003, internalSymbolFull: 'ORCL', internalAssetClassName: 'Stocks', internalExchangeName: 'NYSE' }] } })],
      ['GET /trading/info/real/pnl', () => ({ body: { clientPortfolio: { credit: 1000, positions: [] } } })],
      ['GET /instruments/rates', () => ({ body: { rates: [{ instrumentID: 1003, lastExecution: 171.2, date: new Date(Date.now() - 3 * 3600_000).toISOString() }] } })],
    ]);
    const asked: string[] = [];
    const t = new EtoroTrader({ publicKey: 'p', userKey: 'u' }, 'real', async () => undefined, async (s) => (asked.push(s), 172.5));
    // The chart's share: eToro's ORCL; the price the market data's (eToro's was 3 h old).
    expect(await t.instrument('stock', 'ORCL/USD')).toMatchObject({ symbol: 'ORCL', last: 172.5 });
    expect(asked).toEqual(['ORCL']);
    const none = new EtoroTrader({ publicKey: 'p', userKey: 'u' }, 'real', async () => undefined);
    expect((await none.instrument('stock', 'ORCL')).last).toBeNull();

    // eToro's own gold ("GOLD", from the trades page): not priced from Nasdaq, where GOLD is Barrick: none.
    asked.length = 0;
    expect(await t.instrument('stock', 'GOLD/USD')).toMatchObject({ symbol: 'GOLD', last: null });
    expect(asked).toEqual([]);
  });

  it('lists each position of the instrument with its P/L, to pick the ones to close (FD-ETOROPICK)', async () => {
    const pf = { clientPortfolio: { credit: 5000, positions: [
      { positionID: 111, instrumentID: 1001, units: 2, isBuy: true, leverage: 1, openRate: 180, amount: 360, openDateTime: '2026-03-02T10:00:00Z', unrealizedPnL: { pnL: 40, closeRate: 200 } },
      { positionID: 112, instrumentID: 1001, units: 3, isBuy: true, leverage: 1, openRate: 210, amount: 630, openDateTime: '2026-01-15T10:00:00Z', unrealizedPnL: { pnL: -30, closeRate: 200 } },
      { positionID: 113, instrumentID: 1001, units: 1, isBuy: true, leverage: 1, openRate: 150, netProfit: 50 },
      { positionID: 200, instrumentID: 2002, units: 9, isBuy: true, leverage: 1, openRate: 5 },
    ] } }; // prettier-ignore
    serve([
      ['GET /market-data/search', () => ({ body: search })],
      ['GET /trading/info/real/pnl', () => ({ body: pf })],
      ['GET /instruments/rates', () => ({ body: { rates: [{ instrumentId: 1001, ask: 200, date: new Date().toISOString() }] } })],
    ]);
    const t = new EtoroTrader({ publicKey: 'p', userKey: 'u' }, 'real', async () => undefined);
    const info = await t.instrument('stock', 'AAPL');
    expect(info.positions).toEqual([
      { id: '111', units: 2, isBuy: true, leverage: 1, openRate: 180, openedAt: Date.parse('2026-03-02T10:00:00Z'), pnl: 40, invested: 360 },
      { id: '112', units: 3, isBuy: true, leverage: 1, openRate: 210, openedAt: Date.parse('2026-01-15T10:00:00Z'), pnl: -30, invested: 630 },
      // No unrealizedPnL: its netProfit; no date, no amount.
      { id: '113', units: 1, isBuy: true, leverage: 1, openRate: 150, openedAt: null, pnl: 50, invested: null },
    ]);
    expect(info.availableBase).toBe(6);
    // One side only: the position, as before (no split).
    expect(info).toMatchObject({ position: { side: 'long', amount: 6, entryPrice: 180 } });
    expect(info).not.toHaveProperty('hedgePositions');
  });

  it('a short beside the buys (FD-HEDGEALL): both sides, each summed; the short is a position of its own', async () => {
    const pf = { clientPortfolio: { credit: 5000, positions: [
      { positionID: 111, instrumentID: 1001, units: 2, isBuy: true, leverage: 1, openRate: 180 },
      { positionID: 121, instrumentID: 1001, units: 1.5, isBuy: false, leverage: 2, openRate: 205 },
      { positionID: 122, instrumentID: 1001, units: 0.5, isBuy: false, leverage: 2, openRate: 210 },
    ] } }; // prettier-ignore
    serve([
      ['GET /market-data/search', () => ({ body: search })],
      ['GET /trading/info/real/pnl', () => ({ body: pf })],
      ['GET /instruments/rates', () => ({ body: { rates: [{ instrumentId: 1001, ask: 200, date: new Date().toISOString() }] } })],
    ]);
    const info = await new EtoroTrader({ publicKey: 'p', userKey: 'u' }, 'real', async () => undefined).instrument('stock', 'AAPL');
    expect(info).toMatchObject({
      position: null,
      positionMode: 'hedge',
      hedgePositions: { long: { side: 'long', amount: 2, entryPrice: 180 }, short: { side: 'short', amount: 2, entryPrice: 205 } },
      availableBase: 2,
    });
    expect(info.positions).toHaveLength(3);
  });

  it('asks for a stop loss with leverage or a short; reports a refusal read back; closes each position of a holding (demo)', async () => {
    const sent = serve([
      ['GET /market-data/search', () => ({ body: search })],
      ['GET /trading/info/demo/pnl', () => ({ body: portfolio })],
      ['GET /instruments/rates', () => ({ body: { rates: [{ ask: 200, date: new Date().toISOString() }] } })],
      ['POST /api/v2/trading/execution/demo/orders', () => ({ body: { orderId: 778 } })],
      ['GET /api/v2/trading/info/demo/orders:lookup', () => ({ body: { orderId: 778, status: { id: 4, errorMessage: 'Market closed' } } })],
      ['POST /market-close-orders/positions/999', () => ({ status: 400, body: { message: 'Position not found' } })],
      ['POST /market-close-orders/positions/998', () => ({ status: 504, body: {} })],
      ['POST /market-close-orders/positions/', (s) => ({ body: { orderForClose: { orderID: Number(s.url.split('/').at(-1)) + 1000 } } })],
    ]);
    const t = new EtoroTrader({ publicKey: 'p', userKey: 'u' }, 'demo', async () => undefined);
    expect((await t.normalize(ticket({ leverage: 2 }))).errors.join(' ')).toMatch(/stop loss la un levier/);
    expect((await t.normalize(ticket({ side: 'sell' }))).errors.join(' ')).toMatch(/stop loss la o poziție short/);
    const short = await t.normalize(ticket({ side: 'sell', stopLoss: 220, amount: 1 }));
    expect(short.errors).toEqual([]);
    expect(await t.place(short)).toMatchObject({ status: 'rejected', message: 'Refuzat de eToro: Market closed' });
    expect(sent.find((s) => s.method === 'POST')!.body).toMatchObject({ transaction: 'sellShort', units: 1, stopLossRate: 220 });
    // Closing the holding: its two positions, one request id each.
    const close = await t.normalize(ticket({ side: 'sell', close: { positionIds: ['111', '112'] } }));
    expect(close).toMatchObject({ errors: [], amount: 5 });
    expect(await t.place(close)).toMatchObject({ status: 'sent', orderId: '1111, 1112' });
    const closes = sent.filter((s) => s.url.includes('market-close-orders'));
    expect(closes.map((s) => s.url.replace(/.*execution\//, ''))).toEqual(['demo/market-close-orders/positions/111', 'demo/market-close-orders/positions/112']);
    expect(closes.map((s) => s.headers['x-request-id'])).toEqual([KEY, nthRequestId(KEY, 1)]);
    expect(closes[0]!.body).toEqual({ InstrumentId: 1001, UnitsToDeduct: null });
    // A partial close, within the units: of one position, or of several (whole ones first, then part of the next).
    expect((await t.normalize(ticket({ close: { positionIds: ['111'], units: 3 } }))).errors.join(' ')).toMatch(/Poziția are 2 unități/);
    expect((await t.normalize(ticket({ close: { positionIds: ['111', '112'], units: 6 } }))).errors.join(' ')).toMatch(/Pozițiile au 5 unități/);
    const some = await t.normalize(ticket({ side: 'sell', close: { positionIds: ['111', '112'], units: 3 } }));
    expect(some).toMatchObject({ errors: [], amount: 3 });
    expect(some.warnings).toContain('Se închid complet 1 poziție și parțial poziția 112 (1 unitate).');
    const before = sent.length;
    expect(await t.place(some)).toMatchObject({ status: 'sent', orderId: '1111, 1112' });
    const split = sent.slice(before).filter((s) => s.url.includes('market-close-orders'));
    expect(split.map((s) => [s.url.split('/').at(-1), s.body])).toEqual([
      ['111', { InstrumentId: 1001, UnitsToDeduct: null }],
      ['112', { InstrumentId: 1001, UnitsToDeduct: 1 }],
    ]);
    expect((await t.normalize(ticket({ close: { positionIds: ['999'] } }))).errors.join(' ')).toMatch(/999 nu mai e deschisă/);
    await expect(t.cancel({ orderId: 'sl-111', symbol: 'AAPL', market: 'stock', trigger: true })).rejects.toThrow(/se schimbă din eToro/);
    // One position of a holding that fails does not hide the one closed (sent straight, past the check).
    const partial = await t.place({ ...close, ticket: { ...close.ticket, close: { positionIds: ['111', '999'] } } });
    expect(partial).toMatchObject({ status: 'sent', orderId: '1111' });
    expect(partial.message).toMatch(/NU s-au închis: 999 \(eToro a refuzat: Position not found\)/);
    await expect(t.place({ ...close, ticket: { ...close.ticket, close: { positionIds: ['999'] } } })).rejects.toMatchObject({ code: 'REJECTED' });
    // A close whose answer was lost is "not sure", not "not closed"; none received and one unsure → unknown.
    const unsure = await t.place({ ...close, ticket: { ...close.ticket, close: { positionIds: ['111', '998'] } } });
    expect(unsure.message).toMatch(/primită pentru 1 poziție; nu știm sigur dacă s-au închis \(verifică pe eToro\): 998/);
    await expect(t.place({ ...close, ticket: { ...close.ticket, close: { positionIds: ['999', '998'] } } })).rejects.toMatchObject({ code: 'UNKNOWN_OUTCOME' });
  });
});

describe('Alpaca (FD-TRADING)', () => {
  const routes = (extra: [string, (s: Sent) => { status?: number; body?: unknown }][] = []): Sent[] =>
    serve([
      ['GET /v2/assets/AAPL', () => ({ body: { symbol: 'AAPL', name: 'Apple Inc.', class: 'us_equity', tradable: true, fractionable: true } })],
      ['GET /v2/assets/BTC%2FUSD', () => ({ body: { symbol: 'BTC/USD', name: 'Bitcoin', class: 'crypto', tradable: true, fractionable: true } })],
      ['GET /v2/account', () => ({ body: { buying_power: '10000', cash: '10000' } })],
      ['GET /v2/positions/', () => ({ status: 404, body: { message: 'position does not exist' } })],
      ['GET /v2/stocks/AAPL/trades/latest', () => ({ body: { trade: { p: 200 } } })],
      ['GET /v1beta3/crypto/us/latest/trades', () => ({ body: { trades: { 'BTC/USD': { p: 60000 } } } })],
      ...extra,
    ]);

  it('buys by dollar amount (market, day) with the form key as the client id; TP / SL as a bracket', async () => {
    const sent = routes([['POST /v2/orders', () => ({ body: { id: 'al-1', status: 'accepted' } })]]);
    const t = new AlpacaTrader({ keyId: 'kid', secret: 'sec' }, 'paper');
    const p = await t.normalize(ticket({ amount: 100, amountIn: 'quote' }));
    expect(p).toMatchObject({ errors: [], value: 100, amount: 0.5 });
    expect(await t.place(p)).toMatchObject({ status: 'pending', orderId: 'al-1' });
    expect(sent.find((s) => s.method === 'POST')).toMatchObject({ url: 'https://paper-api.alpaca.markets/v2/orders', body: { symbol: 'AAPL', side: 'buy', type: 'market', time_in_force: 'day', notional: '100', client_order_id: KEY } });
    const b = await t.normalize(ticket({ idemKey: KEY.replace('0f', '1f'), kind: 'limit', price: 199, tif: 'gtc', amount: 3, takeProfit: 220, stopLoss: 190 }));
    expect(b.errors).toEqual([]);
    await t.place(b);
    expect(sent.filter((s) => s.method === 'POST')[1]!.body).toMatchObject({ type: 'limit', limit_price: '199', time_in_force: 'gtc', qty: '3', order_class: 'bracket', take_profit: { limit_price: '220' }, stop_loss: { stop_price: '190' } });
  });

  it("keeps Alpaca's rules: fractional only for a day, no stop on crypto, extended hours only for limits (and without a bracket)", async () => {
    routes();
    const t = new AlpacaTrader({ keyId: 'kid', secret: 'sec' }, 'live');
    expect((await t.normalize(ticket({ kind: 'limit', price: 199, amount: 1.5, tif: 'gtc' }))).errors.join(' ')).toMatch(/Fracționat, Alpaca primește doar ordine valabile o zi/);
    expect((await t.normalize(ticket({ kind: 'limit', price: 199, amount: 1.5, tif: 'day' }))).errors).toEqual([]);
    // By value with a limit: the amount at the limit price.
    expect(await t.normalize(ticket({ kind: 'limit', price: 100, amount: 250, amountIn: 'quote', tif: 'day' }))).toMatchObject({ errors: [], amount: 2.5, value: 250 });
    expect((await t.normalize(ticket({ kind: 'limit', price: 199, amount: 2, extendedHours: true, takeProfit: 220 }))).errors.join(' ')).toMatch(/nu merg în afara orelor/);
    expect((await t.normalize(ticket({ symbol: 'BTC', kind: 'stop', triggerPrice: 61000, amount: 0.01 }))).errors.join(' ')).toMatch(/Pentru crypto/);
    expect((await t.normalize(ticket({ extendedHours: true }))).errors.join(' ')).toMatch(/În afara orelor/);
    expect((await t.normalize(ticket({ amount: 1.5, takeProfit: 220 }))).errors.join(' ')).toMatch(/bracket\) cer o cantitate întreagă/);
    const c = await t.normalize(ticket({ symbol: 'btc', amount: 0.01 }));
    expect(c).toMatchObject({ errors: [], ticket: { symbol: 'BTC/USD', tif: 'gtc' }, last: 60000 });
  });

  it('one net position per symbol (FD-HEDGEALL): selling past a long, or buying with a short, said so', async () => {
    const at = (position: object) =>
      serve([
        ['GET /v2/assets/AAPL', () => ({ body: { symbol: 'AAPL', name: 'Apple Inc.', class: 'us_equity', tradable: true, fractionable: true } })],
        ['GET /v2/account', () => ({ body: { buying_power: '10000', cash: '10000' } })],
        ['GET /v2/positions/', () => ({ body: position })],
        ['GET /v2/stocks/AAPL/trades/latest', () => ({ body: { trade: { p: 200 } } })],
      ]);
    const t = new AlpacaTrader({ keyId: 'kid', secret: 'sec' }, 'paper');
    const own = (w: string[]) => w.filter((x) => x.startsWith('Alpaca ține'));
    at({ symbol: 'AAPL', qty: '3', qty_available: '3', side: 'long', avg_entry_price: '190', current_price: '200' });
    expect(own((await t.normalize(ticket({ side: 'sell', amount: 5 }))).warnings)).toEqual([
      'Alpaca ține o singură poziție pe simbol: vânzarea închide întâi long-ul de 3 AAPL, iar peste el deschide un short (dacă contul permite short). Nu există long și short în același timp.',
    ]);
    expect(own((await t.normalize(ticket({ side: 'sell', amount: 2 }))).warnings)).toEqual([]);
    at({ symbol: 'AAPL', qty: '-2', qty_available: '-2', side: 'short', avg_entry_price: '210', current_price: '200' });
    expect(own((await t.normalize(ticket({ side: 'buy', amount: 5 }))).warnings)).toEqual([
      'Alpaca ține o singură poziție pe simbol: cumpărarea acoperă întâi short-ul de 2 AAPL, iar peste el deschide un long.',
    ]);
    expect(own((await t.normalize(ticket({ side: 'buy', amount: 1 }))).warnings)).toEqual([
      'Alpaca ține o singură poziție pe simbol: cumpărarea micșorează short-ul de 2 AAPL (nu deschide un long separat).',
    ]);
  });

  it('explains no buying power, and an order that can no longer be cancelled', async () => {
    routes([
      ['POST /v2/orders', () => ({ status: 403, body: { message: 'insufficient buying power' } })],
      ['DELETE /v2/orders/al-9', () => ({ status: 422, body: { message: 'order is not cancelable' } })],
    ]);
    const t = new AlpacaTrader({ keyId: 'kid', secret: 'sec' }, 'live');
    await expect(t.place(await t.normalize(ticket({})))).rejects.toMatchObject({ code: 'INSUFFICIENT' });
    await expect(t.cancel({ orderId: 'al-9', symbol: 'AAPL', market: 'stock', trigger: false })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('closing units of several eToro positions (FD-ETOROUNITS)', () => {
  const held = [
    { id: 'a', units: 2 },
    { id: 'b', units: 3 },
    { id: 'c', units: 1.5 },
  ];
  it('whole positions in the order given, then part of the next', () => {
    expect(closePlan(held, ['a', 'b', 'c'], undefined)).toEqual([{ id: 'a', units: null }, { id: 'b', units: null }, { id: 'c', units: null }]);
    expect(closePlan(held, ['a', 'b', 'c'], 1)).toEqual([{ id: 'a', units: 1 }]);
    expect(closePlan(held, ['a', 'b', 'c'], 2)).toEqual([{ id: 'a', units: null }]);
    expect(closePlan(held, ['a', 'b', 'c'], 4.2)).toEqual([{ id: 'a', units: null }, { id: 'b', units: 2.2 }]);
    expect(closePlan(held, ['c', 'a'], 3.5)).toEqual([{ id: 'c', units: null }, { id: 'a', units: null }]);
    // A position no longer held is left out; more units than held close everything there is.
    expect(closePlan(held, ['x', 'b'], 1)).toEqual([{ id: 'b', units: 1 }]);
    expect(closePlan(held, ['a', 'b'], 9)).toEqual([{ id: 'a', units: null }, { id: 'b', units: null }]);
    // Floating sums: 0.1 + 0.2 units of two positions closes both whole.
    expect(closePlan([{ id: 'p', units: 0.1 }, { id: 'q', units: 0.2 }], ['p', 'q'], 0.3)).toEqual([{ id: 'p', units: null }, { id: 'q', units: null }]);
  });
});


describe('changing a stop loss / take profit at the brokers (FD-ORDEREDIT)', () => {
  const change = (changes: import('../../../shared/trading.ts').ModifyTicket['changes'], extra: object = {}) => ({ accountId: 1, idemKey: KEY, market: 'stock' as const, symbol: 'AAPL', position: { side: 'long' as const, ref: '111' }, changes, ...extra });

  it('eToro: a position SL and TP in one PATCH (demo path, the form key as the request id); a removal clears it', async () => {
    const pf = { clientPortfolio: { credit: 5000, positions: [{ positionID: 111, instrumentID: 1001, units: 2, isBuy: true, leverage: 1, openRate: 180, stopLossRate: 150, takeProfitRate: 230, unrealizedPnL: { closeRate: 200 } }] } };
    const sent = serve([
      ['GET /trading/info/demo/pnl', () => ({ body: pf })],
      ['PATCH /api/v2/trading/demo/positions/111', () => ({ status: 202, body: { operationId: 'op1', positionId: 111 } })],
    ]);
    const t = new EtoroTrader({ publicKey: 'p', userKey: 'u' }, 'demo');
    const plan = await t.normalizeModify(change([{ what: 'sl', orderId: 'sl-111', level: 160 }, { what: 'tp', orderId: 'tp-111', level: null }]));
    expect(plan.preview.errors).toEqual([]);
    expect(plan.preview.steps.map((s) => [s.kind, s.how, s.before.stopLoss ?? s.before.takeProfit, s.after.stopLoss ?? s.after.takeProfit])).toEqual([
      ['sl', 'position', 150, 160],
      ['tp', 'position', 230, null],
    ]);
    const r = await t.modify(plan);
    expect(r.status).toBe('done');
    const patch = sent.filter((s) => s.method === 'PATCH');
    expect(patch).toHaveLength(1);
    expect(patch[0]).toMatchObject({ body: { stopLossRate: 160, clearTakeProfit: true }, headers: { 'x-request-id': KEY } });
  });

  it('FIX-ETOROSLOW: eToro does not answer a change: the position read again shows it (done) or not yet (unknown, said so)', async () => {
    let tp = 230;
    const pf = () => ({ clientPortfolio: { credit: 5000, positions: [{ positionID: 111, instrumentID: 1001, units: 2, isBuy: true, leverage: 1, openRate: 180, stopLossRate: 150, takeProfitRate: tp, unrealizedPnL: { closeRate: 200 } }] } });
    serve([
      ['GET /trading/info/real/pnl', () => ({ body: pf() })],
      // eToro times out (504) though it applies the change.
      ['PATCH /api/v2/trading/positions/111', (s) => {
        tp = (s.body as { takeProfitRate: number }).takeProfitRate;
        return { status: 504 };
      }],
    ]);
    const t = new EtoroTrader({ publicKey: 'p', userKey: 'u' }, 'real');
    const r = await t.modify(await t.normalizeModify(change([{ what: 'tp', orderId: 'tp-111', level: 240 }])));
    expect(r.status).toBe('done');
    expect(r.steps[0]).toMatchObject({ ok: true, what: 'aplicată la eToro (verificat după)' });
    // Not applied (eToro lost it): unknown, with what to do.
    serve([
      ['GET /trading/info/real/pnl', () => ({ body: pf() })],
      ['PATCH /api/v2/trading/positions/111', () => ({ status: 504 })],
    ]);
    const lost = await t.modify(await t.normalizeModify(change([{ what: 'tp', orderId: 'tp-111', level: 250 }])));
    expect(lost.status).not.toBe('done');
    expect(lost.steps[0]?.message).toMatch(/eToro n-a răspuns, iar poziția nu arată încă nivelul nou: verifică în Tranzacții peste un minut\.$/);
  }, 20_000);

  it('eToro: a stop loss over the price refused; a new one added through the position id; a pending order is not changed', async () => {
    const pf = { clientPortfolio: { positions: [{ positionID: 111, instrumentID: 1001, units: 2, isBuy: true, leverage: 2, openRate: 180, isNoStopLoss: true, unrealizedPnL: { closeRate: 200 } }] } };
    serve([['GET /trading/info/real/pnl', () => ({ body: pf })]]);
    const t = new EtoroTrader({ publicKey: 'p', userKey: 'u' }, 'real');
    expect((await t.normalizeModify(change([{ what: 'sl', orderId: null, level: 210 }]))).preview.errors.join(' ')).toMatch(/sub prețul de acum/);
    expect((await t.normalizeModify(change([{ what: 'sl', orderId: null, level: 170 }]))).preview.steps).toMatchObject([{ how: 'position', before: { stopLoss: null }, after: { stopLoss: 170 } }]);
    expect((await t.normalizeModify(change([{ what: 'order', orderId: '555', trigger: false, price: 190 }]))).preview.errors.join(' ')).toMatch(/nu se poate modifica/);
  });

  it('Alpaca: a stop sell moved with PATCH (only what changed); a removal cancels it', async () => {
    const sent = serve([
      ['GET /v2/orders/s1', () => ({ body: { id: 's1', symbol: 'AAPL', status: 'new', type: 'stop', side: 'sell', qty: '5', stop_price: '180', limit_price: null, asset_class: 'us_equity' } })],
      ['GET /v2/stocks/AAPL/trades/latest', () => ({ body: { trade: { p: 200 } } })],
      ['PATCH /v2/orders/s1', () => ({ body: { id: 's2', status: 'new' } })],
      ['DELETE /v2/orders/s1', () => ({ status: 204 })],
    ]);
    const t = new AlpacaTrader({ keyId: 'k', secret: 's' }, 'paper');
    const r = await t.modify(await t.normalizeModify(change([{ what: 'sl', orderId: 's1', level: 185.004 }])));
    expect(r).toMatchObject({ status: 'done', steps: [{ ok: true, orderId: 's2' }] });
    expect(sent.find((s) => s.method === 'PATCH')?.body).toEqual({ stop_price: '185' });
    await t.modify(await t.normalizeModify(change([{ what: 'sl', orderId: 's1', level: null }])));
    expect(sent.some((s) => s.method === 'DELETE' && s.url.includes('/v2/orders/s1'))).toBe(true);
  });

  it("Alpaca: a stop moved across the price now is refused; an order that does not close the position is not its level", async () => {
    serve([
      ['GET /v2/orders/s1', () => ({ body: { id: 's1', symbol: 'AAPL', status: 'new', type: 'stop', side: 'sell', qty: '5', stop_price: '180', limit_price: null, asset_class: 'us_equity' } })],
      ['GET /v2/orders/b1', () => ({ body: { id: 'b1', symbol: 'AAPL', status: 'new', type: 'stop', side: 'buy', qty: '5', stop_price: '220', limit_price: null, asset_class: 'us_equity' } })],
      ['GET /v2/stocks/AAPL/trades/latest', () => ({ body: { trade: { p: 200 } } })],
    ]);
    const t = new AlpacaTrader({ keyId: 'k', secret: 's' }, 'paper');
    expect((await t.normalizeModify(change([{ what: 'order', orderId: 's1', trigger: true, triggerPrice: 205 }], { position: undefined }))).preview.errors.join(' ')).toMatch(/peste prețul de acum.*s-ar executa imediat/);
    expect((await t.normalizeModify(change([{ what: 'sl', orderId: 'b1', level: 190 }]))).preview.errors).toEqual(['Ordinul nu închide această poziție.']);
  });

  it('Trading 212: no change of an order: cancelled, then placed again (negative quantity for a sell)', async () => {
    const sent = serve([
      ['GET /equity/orders/77', () => ({ body: { id: 77, ticker: 'AAPL_US_EQ', type: 'STOP', quantity: -5, stopPrice: 180, status: 'NEW' } })],
      ['DELETE /equity/orders/77', () => ({ body: {} })],
      ['POST /equity/orders/stop', () => ({ body: { id: 78, status: 'NEW' } })],
    ]);
    const t = new Trading212Trader({ apiKey: 'a', secret: 'b' }, 'demo');
    const plan = await t.normalizeModify(change([{ what: 'sl', orderId: '77', level: 185 }], { position: { side: 'long' } }));
    expect(plan.preview.steps).toMatchObject([{ how: 'cancel-then-place', before: { triggerPrice: 180 }, after: { triggerPrice: 185 } }]);
    expect(plan.preview.warnings.join(' ')).toMatch(/cel vechi se anulează/);
    const r = await t.modify(plan);
    expect(r.status).toBe('done');
    const writes = sent.filter((s) => s.method !== 'GET').map((s) => [s.method, s.url.replace(/^.*\/api\/v0/, ''), s.body]);
    expect(writes).toEqual([
      ['DELETE', '/equity/orders/77', undefined],
      ['POST', '/equity/orders/stop', { ticker: 'AAPL_US_EQ', quantity: -5, timeValidity: 'GOOD_TILL_CANCEL', stopPrice: 185 }],
    ]);
  });
});

describe('FD-ETOROCRYPTO: a coin at eToro', () => {
  const listed = {
    InstrumentDisplayDatas: [
      { InstrumentID: 1001, SymbolFull: 'AAPL', InstrumentDisplayName: 'Apple', InstrumentTypeID: 5, ExchangeID: 4 },
      { InstrumentID: 100000, SymbolFull: 'BTC', InstrumentDisplayName: 'Bitcoin', InstrumentTypeID: 10, ExchangeID: 8 },
      { InstrumentID: 100018, SymbolFull: 'MIOTA', InstrumentDisplayName: 'IOTA', InstrumentTypeID: 10, ExchangeID: 8 },
      { InstrumentID: 100259, SymbolFull: 'SHIBxM', InstrumentDisplayName: 'Shiba (in millions)', InstrumentTypeID: 10, ExchangeID: 8 },
    ],
  };
  const fresh = () => new Date(Date.now() - 2_000).toISOString();
  const rates: Record<number, number> = { 100000: 90_000, 100018: 0.25, 100259: 12.5 };
  const both = { allowOpenPosition: true, allowMitOrders: true, allowedOrderQuantityType: 'all', minPositionExposure: 10 };
  const configs = [
    { settlementType: 'real', direction: 'long', leverageValues: [1], minPositionAmount: 10 },
    { settlementType: 'cfd', direction: 'long', leverageValues: [2], minPositionAmount: 25 },
    { settlementType: 'cfd', direction: 'short', leverageValues: [1, 2], minPositionAmount: 25 },
  ];
  let rules: Record<number, Record<string, unknown>> = {};
  // A SHIBxM position: 3 units (3 000 000 SHIB) opened at 12 (0.000012 a coin), SL 10, TP 20.
  const shib = {
    positionID: 501,
    instrumentID: 100259,
    units: 3,
    isBuy: true,
    leverage: 1,
    openRate: 12,
    amount: 36,
    stopLossRate: 10,
    takeProfitRate: 20,
    unrealizedPnL: { closeRate: 12.5, pnL: 1.5 },
  };
  const route = (extra: [string, (s: Sent) => { status?: number; body?: unknown }][] = []) =>
    serve([
      ['GET instrumentsmetadata', () => ({ body: listed })],
      ['GET /trading/info/real/pnl', () => ({ body: { clientPortfolio: { credit: 1000, positions: [shib] } } })],
      [
        'GET /instruments/rates',
        (x) => ({ body: { rates: (/instrumentIds=([\d,]+)/.exec(x.url)?.[1] ?? '').split(',').map((id) => ({ instrumentID: Number(id), lastExecution: rates[Number(id)] ?? 1, date: fresh() })) } }),
      ],
      [
        'POST /trading/info/eligibility',
        (x) => ({ body: { currency: 'USD', eligibilities: ((x.body as { instrumentIds: number[] }).instrumentIds ?? []).flatMap((id) => (rules[id] ? [{ instrumentId: id, ...rules[id] }] : [])) } }),
      ],
      ['POST /api/v2/trading/execution/orders', () => ({ body: { orderId: 900, referenceId: KEY } })],
      ['GET /api/v2/trading/info/orders:lookup', () => ({ body: { orderId: 900, status: { id: 3 } } })],
      ...extra,
    ]);
  const coin = (t: Partial<OrderTicket>) => ticket({ symbol: 'BTC/USDT', ...t });
  beforeEach(() => {
    rules = { 100000: { ...both, leverageConfigs: configs }, 100259: { ...both, leverageConfigs: configs }, 100018: { ...both, leverageConfigs: configs } };
  });

  it('BTC/USDT opens eToro’s BTC (its id, by amount, in USD); the form gets the leverages eToro allows on each side', async () => {
    const sent = route();
    const t = new EtoroTrader({ publicKey: 'p', userKey: 'u' }, 'real', async () => undefined);
    const ins = await t.instrument('stock', 'BTC/USDT');
    expect(ins).toMatchObject({ symbol: 'BTC', base: 'BTC', ref: '100000', last: 90_000, leverages: { long: [1, 2], short: [1, 2] } });
    const p = await t.normalize(coin({ amount: 100, amountIn: 'quote' }));
    expect(p).toMatchObject({ errors: [], value: 100, displaySymbol: 'BTC · Bitcoin' });
    await t.place(p);
    expect(sent.find((s) => s.url.endsWith('/api/v2/trading/execution/orders'))?.body).toEqual({
      action: 'open',
      transaction: 'buy',
      instrumentId: 100000,
      orderType: 'mkt',
      leverage: 1,
      amount: 100,
      orderCurrency: 'usd',
    });
    // Neither the share search nor the market data was asked: a coin is looked up among eToro's coins.
    expect(sent.some((s) => s.url.includes('/market-data/search'))).toBe(false);
    // The rules are read once (kept 6 hours), as a read: on the real path.
    expect(sent.filter((s) => s.url.includes('/eligibility')).map((s) => s.url)).toEqual(['https://public-api.etoro.com/api/v2/trading/info/eligibility']);
  });

  it('SHIB/USDT is SHIBxM: units over 1 000 000, prices times 1 000 000; read back in coins', async () => {
    const sent = route();
    const t = new EtoroTrader({ publicKey: 'p', userKey: 'u' }, 'real', async () => undefined);
    const ins = await t.instrument('stock', 'SHIB/USDT');
    expect(ins).toMatchObject({ symbol: 'SHIB', last: 0.0000125, availableBase: 3_000_000, positions: [{ id: '501', units: 3_000_000, openRate: 0.000012, invested: 36 }] });
    const p = await t.normalize(coin({ symbol: 'SHIB/USDT', amount: 2_000_000, stopLoss: 0.00001, takeProfit: 0.00002 }));
    expect(p).toMatchObject({ errors: [], amount: 2_000_000, value: 25, last: 0.0000125 });
    await t.place(p);
    expect(sent.find((s) => s.url.endsWith('/api/v2/trading/execution/orders'))?.body).toEqual({
      action: 'open',
      transaction: 'buy',
      instrumentId: 100259,
      orderType: 'mkt',
      leverage: 1,
      units: 2,
      stopLossRate: 10,
      takeProfitRate: 20,
    });
    // A target price and a limit are eToro's too.
    await t.place(await t.normalize(coin({ symbol: 'SHIB/USDT', kind: 'mit', triggerPrice: 0.000012, amount: 1_000_000 })));
    expect(sent.filter((s) => s.url.endsWith('/api/v2/trading/execution/orders')).at(-1)?.body).toMatchObject({ orderType: 'mit', triggerRate: 12, units: 1 });
  });

  it('closing part of a SHIB position sends eToro’s units; its stop loss moved as eToro’s rate', async () => {
    const sent = route([
      ['POST /market-close-orders/positions/501', () => ({ body: { orderForClose: { orderID: 77 } } })],
      ['PATCH /api/v2/trading/positions/501', () => ({ status: 202, body: {} })],
      ['GET /api/v2/market-data/instruments', () => ({ body: { results: [{ instrumentId: 100259, symbol: 'SHIBxM', type: 'Crypto' }] } })],
      // eToro's search knows no „SHIB” (its symbol is SHIBxM).
      ['GET /market-data/search', () => ({ body: { totalItems: 0, items: [] } })],
    ]);
    const t = new EtoroTrader({ publicKey: 'p', userKey: 'u' }, 'real', async () => undefined);
    const p = await t.normalize(coin({ symbol: 'SHIB', side: 'sell', amount: 1_500_000, close: { positionIds: ['501'], units: 1_500_000 } }));
    expect(p.errors).toEqual([]);
    await t.place(p);
    expect(sent.find((s) => s.url.includes('market-close-orders'))?.body).toEqual({ InstrumentId: 100259, UnitsToDeduct: 1.5 });
    // More than held, in coins: refused.
    expect((await t.normalize(coin({ symbol: 'SHIB', side: 'sell', amount: 4_000_000, close: { positionIds: ['501'], units: 4_000_000 } }))).errors.join(' ')).toMatch(/Poziția are 3000000 unități/);
    const plan = await t.normalizeModify({
      accountId: 1,
      idemKey: KEY,
      market: 'stock',
      symbol: 'SHIB',
      position: { side: 'long', ref: '501' },
      changes: [{ what: 'sl', orderId: 'sl-501', level: 0.000011 }],
    });
    expect(plan.preview.errors).toEqual([]);
    expect(plan.preview.steps).toMatchObject([{ before: { stopLoss: 0.00001, amount: 3_000_000 }, after: { stopLoss: 0.000011 } }]);
    await t.modify(plan);
    expect(sent.find((s) => s.method === 'PATCH')?.body).toEqual({ stopLossRate: 11 });
  });

  it('eToro’s rules: a side it does not allow, a leverage not of the side, under its minimum, MIT refused; a CFD said', async () => {
    route();
    const t = new EtoroTrader({ publicKey: 'p', userKey: 'u' }, 'real', async () => undefined);
    rules[100000] = { ...both, allowMitOrders: false, leverageConfigs: configs.filter((c) => c.direction === 'long') };
    const errs = async (x: Partial<OrderTicket>) => (await t.normalize(coin(x))).errors.join(' ');
    expect(await errs({ side: 'sell', amount: 100, amountIn: 'quote', stopLoss: 95_000 })).toMatch(/eToro nu permite short pe BTC pe acest cont/);
    expect(await errs({ leverage: 5, amount: 100, amountIn: 'quote', stopLoss: 80_000 })).toMatch(/BTC long se deschide cu levierul 1×, 2×/);
    expect(await errs({ amount: 5, amountIn: 'quote' })).toMatch(/eToro cere o sumă din buget de cel puțin 10 USD pentru BTC/);
    // 2×: the sum is eToro's amount, from the account (FIX-ETOROAMOUNT): 20 is under the 25 of a 2× position, 25 is not
    // (it was measured on half of it: 12,50, refused).
    expect(await errs({ leverage: 2, amount: 20, amountIn: 'quote', stopLoss: 80_000 })).toMatch(/cel puțin 25 USD/);
    expect(await errs({ leverage: 2, amount: 25, amountIn: 'quote', stopLoss: 80_000 })).toBe('');
    expect(await errs({ kind: 'mit', triggerPrice: 85_000, amount: 100, amountIn: 'quote' })).toMatch(/nu primește ordine la un preț țintă pe BTC/);
    const cfd = await t.normalize(coin({ leverage: 2, amount: 100, amountIn: 'quote', stopLoss: 80_000 }));
    expect(cfd.errors).toEqual([]);
    expect(cfd.warnings.join(' ')).toMatch(/BTC cu levier 2× e un CFD: nu deții moneda/);
    // Not open now at eToro.
    rules[100018] = { ...both, allowOpenPosition: false, leverageConfigs: configs };
    expect(await errs({ symbol: 'IOTA/USDT', amount: 100, amountIn: 'quote' })).toMatch(/eToro nu permite acum deschiderea unei poziții pe IOTA/);
  });

  it('only an amount (or only units): the other converted at the price now, said; the rules unread: the usual ones', async () => {
    const sent = route();
    const t = new EtoroTrader({ publicKey: 'p', userKey: 'u' }, 'real', async () => undefined);
    rules[100000] = { ...both, allowedOrderQuantityType: 'amountOnly', leverageConfigs: configs };
    const p = await t.normalize(coin({ amount: 0.002 }));
    expect(p.warnings.join(' ')).toMatch(/eToro primește doar o sumă: se trimit 180 USD/);
    await t.place(p);
    expect(sent.filter((s) => s.url.endsWith('/api/v2/trading/execution/orders')).at(-1)?.body).toMatchObject({ amount: 180, orderCurrency: 'usd' });
    // FIX-ETOROAMOUNT: at 2×, 0,002 BTC (180 USD of position) is 90 USD invested; 100 USD invested is 0,00222222 BTC.
    const p2 = await t.normalize(coin({ amount: 0.002, leverage: 2, stopLoss: 80_000 }));
    expect(p2).toMatchObject({ errors: [], value: 180, margin: 90 });
    expect(p2.warnings.join(' ')).toMatch(/se trimit 90 USD/);
    await t.place(p2);
    expect(sent.filter((s) => s.url.endsWith('/api/v2/trading/execution/orders')).at(-1)?.body).toMatchObject({ amount: 90, leverage: 2 });
    rules[100000] = { ...both, allowedOrderQuantityType: 'unitsOnly', leverageConfigs: configs };
    resetEtoroCaches();
    const u = await t.normalize(coin({ amount: 100, amountIn: 'quote', leverage: 2, stopLoss: 80_000 }));
    expect(u.warnings.join(' ')).toMatch(/se trimit 0[.,]00222222 monede/);
    // eToro does not answer the rules: 5× passes here (eToro refuses it with its reason), no CFD sentence.
    resetEtoroCaches();
    serve([
      ['GET instrumentsmetadata', () => ({ body: listed })],
      ['GET /trading/info/real/pnl', () => ({ body: { clientPortfolio: { credit: 1000, positions: [] } } })],
      ['GET /instruments/rates', () => ({ body: { rates: [{ instrumentID: 100000, lastExecution: 90_000, date: fresh() }] } })],
      ['POST /trading/info/eligibility', () => ({ status: 500 })],
    ]);
    const t2 = new EtoroTrader({ publicKey: 'p', userKey: 'u' }, 'real', async () => undefined);
    const q = await t2.normalize(coin({ leverage: 5, amount: 100, amountIn: 'quote', stopLoss: 80_000 }));
    expect(q.errors).toEqual([]);
    expect(q.warnings.join(' ')).not.toMatch(/CFD/);
    expect((await t2.instrument('stock', 'BTC/USDT')).leverages).toBeUndefined();
  });

  it('the pair decides: another quote refused, a coin eToro lacks refused (no share looked for); IOTA is MIOTA; AAPL/USD a share', async () => {
    const sent = route([
      [
        'GET /market-data/search',
        () => ({ body: { items: [{ instrumentId: 1001, internalSymbolFull: 'AAPL', displayname: 'Apple', internalAssetClassName: 'Stocks', internalExchangeName: 'Nasdaq' }] } }),
      ],
    ]);
    const t = new EtoroTrader({ publicKey: 'p', userKey: 'u' }, 'real', async () => undefined);
    await expect(t.normalize(coin({ symbol: 'BTC/EUR' }))).rejects.toThrow('eToro tranzacționează BTC în USD, nu în EUR: deschide graficul BTC/USDT.');
    await expect(t.normalize(coin({ symbol: 'XYZ/USDT' }))).rejects.toThrow('eToro nu are moneda XYZ.');
    expect(sent.some((s) => s.url.includes('/market-data/search'))).toBe(false);
    expect((await t.instrument('stock', 'IOTA/USDT')).ref).toBe('100018');
    expect((await t.instrument('stock', 'AAPL/USD')).ref).toBe('1001');
    // A plain coin (a position's row: SHIB) is the coin too.
    expect((await t.instrument('stock', 'SHIB')).ref).toBe('100259');
  });
});
