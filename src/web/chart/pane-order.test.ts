import { describe, expect, it } from 'vitest';
import { arrangePanes, movePane, paneSequence } from './pane-order.ts';
import { settingsSchema } from '../../shared/settings.ts';

describe('the panes below the price in the order set with ↑ / ↓ (FD-PANEORDER)', () => {
  const all = ['lma', 'rsi000', 'macd00', 'vol000'];

  it('keeps the default order until something is moved', () => {
    expect(arrangePanes(all, [], all)).toEqual(all);
    expect(arrangePanes(all, [], ['lma', 'vol000'])).toEqual(['lma', 'vol000']);
  });

  it('puts the saved keys first, the new ones after in the default order, and drops the unknown and repeated ones', () => {
    expect(paneSequence(all, ['vol000', 'gone00', 'lma', 'vol000'])).toEqual(['vol000', 'lma', 'rsi000', 'macd00']);
    expect(arrangePanes(all, ['macd00', 'lma'], all)).toEqual(['macd00', 'lma', 'rsi000', 'vol000']);
  });

  it('moves a pane one place up or down among the shown ones', () => {
    expect(movePane(all, [], all, 'macd00', -1)).toEqual(['lma', 'macd00', 'rsi000', 'vol000']);
    expect(movePane(all, [], all, 'lma', 1)).toEqual(['rsi000', 'lma', 'macd00', 'vol000']);
    const once = movePane(all, [], all, 'vol000', -1) as string[];
    expect(arrangePanes(all, once, all)).toEqual(['lma', 'rsi000', 'vol000', 'macd00']);
  });

  it('does nothing past the ends, for a pane not shown, or for an unknown key', () => {
    expect(movePane(all, [], all, 'lma', -1)).toBeNull();
    expect(movePane(all, [], all, 'vol000', 1)).toBeNull();
    expect(movePane(all, [], ['rsi000', 'vol000'], 'lma', 1)).toBeNull();
    expect(movePane(all, [], all, 'nope00', 1)).toBeNull();
  });

  it('jumps over the panes not shown, which keep their places', () => {
    // The LMA off and RSI hidden: MACD goes above VOL only; the LMA and RSI stay where they were.
    const shown = ['macd00', 'vol000'];
    const next = movePane(all, [], shown, 'vol000', -1) as string[];
    expect(next).toEqual(['lma', 'rsi000', 'vol000', 'macd00']);
    expect(arrangePanes(all, next, shown)).toEqual(['vol000', 'macd00']);
    // Back on, they show where they were.
    expect(arrangePanes(all, next, all)).toEqual(['lma', 'rsi000', 'vol000', 'macd00']);
    // VOL up again, past the hidden RSI and the LMA off: it is first.
    expect(movePane(all, next, shown, 'vol000', -1)).toBeNull();
  });

  it('is saved in the chart settings, empty by default, with the known kinds of keys only', () => {
    expect(settingsSchema.parse({}).charts.paneOrder).toEqual([]);
    expect(settingsSchema.parse({ charts: { paneOrder: ['rsi000', 'lma'] } }).charts.paneOrder).toEqual(['rsi000', 'lma']);
    expect(settingsSchema.safeParse({ charts: { paneOrder: ['Bad key'] } }).success).toBe(false);
    expect(settingsSchema.safeParse({ charts: { paneOrder: Array.from({ length: 22 }, (_, i) => `abcdef${i}`) } }).success).toBe(false);
  });
});
