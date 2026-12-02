import { describe, expect, it } from 'vitest';
import { stockChangeLabel, stockHeaderPrice } from './stock-quote.ts';

describe('FD-EXTHOURS: a share in the chart header', () => {
  it('shows the live price outside the session (also on 1d), the last candle in it', () => {
    expect(stockHeaderPrice({ last: 87.8, status: 'Market Closed', session: 'post' }, 88.91)).toBe(87.8);
    expect(stockHeaderPrice({ last: 90.1, status: 'Pre-Market', session: 'pre' }, 88.91)).toBe(90.1);
    expect(stockHeaderPrice({ last: 88.9, status: 'Market Open', session: 'regular' }, 88.95)).toBe(88.95);
    // Nasdaq's quote (no session) or none: the candle.
    expect(stockHeaderPrice({ last: 97.17, status: 'Closed' }, 88.91)).toBe(88.91);
    expect(stockHeaderPrice(undefined, null)).toBeNull();
  });

  it('labels the change by the price it is of', () => {
    expect(stockChangeLabel({ last: 87.8, status: 'Market Closed', session: 'post' }, { state: 'closed' })).toBe('after-hours');
    expect(stockChangeLabel({ last: 90.1, status: 'Pre-Market', session: 'pre' }, { state: 'pre' })).toBe('pre-market');
    expect(stockChangeLabel({ last: 1, status: null, session: 'night' }, null)).toBe('noaptea');
    expect(stockChangeLabel({ last: 88.9, status: 'Market Open', session: 'regular' }, { state: 'open' })).toBe('azi');
    expect(stockChangeLabel({ last: 88.9, status: 'Market Closed', session: 'regular' }, { state: 'closed' })).toBe('la închidere');
    expect(stockChangeLabel({ last: 88.9, status: 'Market Closed' }, null)).toBe('la închidere');
  });
});
