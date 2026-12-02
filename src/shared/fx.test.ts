import { describe, expect, it } from 'vitest';
import { fxFromCompact, fxKindOf, isFxRate } from './fx.ts';

// FD-NOFX: forex and commodities are out of Sentiq; a past trade's pair or commodity is still read for the history.
describe('FD-NOFX: a pair or a commodity in the history', () => {
  it('its kind from its form: a commodity by its base, a pair when both sides are currencies; nothing else', () => {
    expect(fxKindOf('EUR/USD')).toBe('forex');
    expect(fxKindOf('USD/JPY')).toBe('forex');
    expect(fxKindOf('XAU/USD')).toBe('commodity');
    expect(fxKindOf('HG1')).toBe('commodity');
    expect(fxKindOf('BTC')).toBeNull();
    expect(fxKindOf('AAPL')).toBeNull();
    // A share shown with its currency, a coin, a made-up pair: never forex (both sides must be currencies).
    expect(fxKindOf('AAPL/USD')).toBeNull();
    expect(fxKindOf('BTC/USD')).toBeNull();
    expect(fxKindOf('USD/USD')).toBeNull();
    expect(fxKindOf('EUR USD')).toBeNull();
  });

  it("an account's compact form read back; four decimals under 10 for a rate in any of its forms, none for a share", () => {
    expect(fxFromCompact('EURUSD')).toBe('EUR/USD');
    expect(fxFromCompact('XAUUSD')).toBe('XAU/USD');
    expect(fxFromCompact('URALSUSD')).toBe('URALS/USD');
    expect(fxFromCompact('HG1')).toBe('HG1');
    expect(fxFromCompact('AAPL')).toBeNull();
    expect(fxFromCompact('GOOGL')).toBeNull();
    expect(fxFromCompact('ABCDEF')).toBeNull();
    for (const s of ['EUR/USD', 'EURUSD', 'EURUSD/USD', 'XAU/USD', 'HG1']) expect(isFxRate(s)).toBe(true);
    for (const s of ['AAPL', 'AAPL/USD', 'BTC/USDT', 'MSFT']) expect(isFxRate(s)).toBe(false);
  });
});
