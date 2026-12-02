// FD-AIADVICE §2, §4: the ratio as the app writes it (risk first) and the ticket's seed from an advice.
import { describe, expect, it } from 'vitest';
import type { AdviceState } from '../../shared/api-types.ts';
import { adviceSeed, riskReward } from './AiAdvice.tsx';

type Stored = NonNullable<AdviceState['advice']>;
const advice = (over: Partial<Stored> = {}): Stored => ({
  symbol: 'BTC/USDT',
  tf: '1h',
  createdAt: 1,
  model: 'claude-sonnet-4-5',
  provider: 'anthropic',
  price: 100,
  content: { decision: 'long', confidence: 70, headline: 'h', horizon: 'câteva ore', entryType: 'market', entryPrice: 100, stopLoss: 97, takeProfit: 106, leverage: 2, amount: 300, reasons: [], risks: [], invalidation: 'x' },
  read: [],
  missing: [],
  account: { accountId: 7, label: 'Bybit', exchange: 'bybit', currency: 'USDT', free: 1000, maxLeverage: 10 },
  ticket: { accountId: 7, kind: 'crypto', market: 'futures', symbol: 'BTC/USDT:USDT', side: 'buy', orderKind: 'market', price: null, stopLoss: 97, takeProfit: 106, leverage: 2, amount: 600, amountIn: 'quote', margin: 300 },
  blocked: null,
  notes: [],
  ...over,
});

describe('the AI view on the chart (FD-AIADVICE)', () => {
  it('risk:reward, risk first', () => {
    expect(riskReward(100, 97, 106)).toBe('1:2');
    expect(riskReward(100, 104, 91)).toBe('1:2,3');
    expect(riskReward(100, 100, 106)).toBeNull();
  });

  it('the seed: the account, the market, the side, the levels, the leverage and the sum as the platform takes it', () => {
    expect(adviceSeed(advice())).toEqual({
      accountId: 7,
      kind: 'crypto',
      market: 'futures',
      symbol: 'BTC/USDT:USDT',
      side: 'buy',
      orderKind: 'market',
      amount: 600,
      amountIn: 'quote',
      stopLoss: 97,
      takeProfit: 106,
      leverage: 2,
      title: 'Ordin din părerea AI · LONG',
    });
    const limit = adviceSeed(advice({ ticket: { ...advice().ticket!, side: 'sell', orderKind: 'limit', price: 102, amount: null, margin: null } }));
    expect(limit).toMatchObject({ side: 'sell', orderKind: 'limit', price: 102, title: 'Ordin din părerea AI · SHORT' });
    expect(limit).not.toHaveProperty('amount');
  });

  it('eToro „at a price” (market-if-touched): the price goes to the trigger field', () => {
    const mit = adviceSeed(advice({ ticket: { ...advice().ticket!, orderKind: 'mit', price: 99 } }));
    expect(mit).toMatchObject({ orderKind: 'mit', triggerPrice: 99 });
    expect(mit).not.toHaveProperty('price');
  });

  it('no seed for no trade, a blocked advice or no ticket', () => {
    expect(adviceSeed(advice({ content: { ...advice().content, decision: 'none' } }))).toBeNull();
    expect(adviceSeed(advice({ blocked: 'Stop loss-ul nu e sub intrare. Cere din nou.', ticket: null }))).toBeNull();
    expect(adviceSeed(advice({ ticket: null }))).toBeNull();
  });
});
