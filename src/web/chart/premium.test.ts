// FD-PREMIUMHIDE: Slingshot and LMA off the chart, drawn, or hidden with the eye.
import { describe, expect, it } from 'vitest';
import { settingsSchema } from '../../shared/settings.ts';
import { premiumNote, premiumPrefs, premiumState, PREMIUM_ITEMS } from './premium.ts';
import { PREMIUM_KEYS, STUDY_IDS } from '../../shared/studies.ts';

describe('Slingshot and LMA hidden with the eye', () => {
  it('are shown unless hidden, also for settings saved before the switch existed', () => {
    expect(settingsSchema.parse({}).charts).toMatchObject({ slingshotHidden: false, lmaHidden: false });
    expect(settingsSchema.parse({ charts: { showLma: false } }).charts).toMatchObject({ slingshotHidden: false, lmaHidden: false });
    expect(settingsSchema.parse({ charts: { slingshotHidden: true } }).charts).toMatchObject({ slingshotHidden: true, lmaHidden: false });
    expect(settingsSchema.safeParse({ charts: { lmaHidden: 'yes' } }).success).toBe(false);
  });

  it('off the chart, drawn or hidden, each on its own', () => {
    const base = { showSlingshot: true, slingshotHidden: false, showLma: true, lmaHidden: false };
    expect(premiumState(base)).toEqual({ slingshot: 'shown', lma: 'shown', devwap: 'off' });
    expect(premiumState({ ...base, slingshotHidden: true })).toEqual({ slingshot: 'hidden', lma: 'shown', devwap: 'off' });
    expect(premiumState({ ...base, lmaHidden: true })).toEqual({ slingshot: 'shown', lma: 'hidden', devwap: 'off' });
    // Off wins: removed with × is off whatever the eye said.
    expect(premiumState({ ...base, showSlingshot: false, slingshotHidden: true, showLma: false })).toEqual({ slingshot: 'off', lma: 'off', devwap: 'off' });
  });

  it('[DE] VWAP: off until added, then drawn or hidden like the others (FD-VWAPIND)', () => {
    expect(settingsSchema.parse({}).charts).toMatchObject({ showVwap: false, vwapHidden: false });
    const base = { showSlingshot: true, slingshotHidden: false, showLma: true, lmaHidden: false };
    expect(premiumState({ ...base, showVwap: true, vwapHidden: false }).devwap).toBe('shown');
    expect(premiumState({ ...base, showVwap: true, vwapHidden: true }).devwap).toBe('hidden');
    expect(premiumState({ ...base, showVwap: false, vwapHidden: true }).devwap).toBe('off');
    expect(premiumPrefs('devwap', { on: true })).toEqual({ showVwap: true, vwapHidden: false });
    expect(premiumPrefs('devwap', { hidden: true })).toEqual({ vwapHidden: true });
    expect(premiumPrefs('slingshot', { on: false })).toEqual({ showSlingshot: false, slingshotHidden: false });
    expect(premiumPrefs('lma', { hidden: false })).toEqual({ lmaHidden: false });
    // Its key is not the standard VWAP's (a favourite of one is not the other's).
    expect(PREMIUM_KEYS).toContain('devwap');
    expect((STUDY_IDS as readonly string[]).includes('devwap')).toBe(false);
    expect(PREMIUM_ITEMS.map((x) => x.key)).toEqual(['slingshot', 'lma', 'devwap']);
    expect(PREMIUM_ITEMS.find((x) => x.key === 'devwap')?.name).toBe('[DE] VWAP');
  });

  it('the list says whether it is on the chart and hidden', () => {
    expect(premiumNote('off')).toBeNull();
    expect(premiumNote('shown')).toBe('Pe grafic');
    expect(premiumNote('hidden')).toBe('Pe grafic, ascuns');
  });
});

// FD-LEGENDCOLLAPSE: the price pane's list of indicators folded under the status line, remembered for every chart.
describe('the legend list folded', () => {
  it('is unfolded by default, also for settings saved before the switch existed, and kept when folded', () => {
    expect(settingsSchema.parse({}).charts.legendCollapsed).toBe(false);
    expect(settingsSchema.parse({ charts: { symbol: 'BTC/USDT', slingshotHidden: true } }).charts.legendCollapsed).toBe(false);
    expect(settingsSchema.parse({ charts: { legendCollapsed: true } }).charts).toMatchObject({ legendCollapsed: true, slingshotHidden: false, lmaHidden: false });
    expect(settingsSchema.safeParse({ charts: { legendCollapsed: 'yes' } }).success).toBe(false);
  });
});
