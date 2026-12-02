// Slingshot, LMA and [DE] VWAP on the chart (FD-PREMIUMHIDE, FD-VWAPIND): off it, drawn, or kept on it but hidden with
// the legend's eye.
import type { Settings } from '../../shared/settings.ts';
import { LMA_TITLE } from '../../shared/indicator/lma-params.ts';
import { SLINGSHOT_TITLE } from '../../shared/indicator/params.ts';
import { VWAP_IND_TITLE } from '../../shared/indicator/vwap-params.ts';
import type { PremiumItem } from '../components/IndicatorPicker.tsx';

export type PremiumState = 'off' | 'shown' | 'hidden';

export type PremiumPrefs = Pick<Settings['charts'], 'showSlingshot' | 'slingshotHidden' | 'showLma' | 'lmaHidden'> & Partial<Pick<Settings['charts'], 'showVwap' | 'vwapHidden'>>;

export function premiumState(prefs: PremiumPrefs): { slingshot: PremiumState; lma: PremiumState; devwap: PremiumState } {
  const of = (on: boolean, hidden: boolean): PremiumState => (!on ? 'off' : hidden ? 'hidden' : 'shown');
  // An older server's settings have no [DE] VWAP: off.
  return { slingshot: of(prefs.showSlingshot, prefs.slingshotHidden), lma: of(prefs.showLma, prefs.lmaHidden), devwap: of(prefs.showVwap ?? false, prefs.vwapHidden ?? false) };
}

/** The chart prefs that put a premium indicator on the chart (`on`), take it off, or hide / show it (`hidden`). */
export function premiumPrefs(key: 'slingshot' | 'lma' | 'devwap', change: { on: boolean } | { hidden: boolean }): Partial<PremiumPrefs> {
  const [show, hide] = key === 'slingshot' ? (['showSlingshot', 'slingshotHidden'] as const) : key === 'lma' ? (['showLma', 'lmaHidden'] as const) : (['showVwap', 'vwapHidden'] as const);
  return 'on' in change ? { [show]: change.on, [hide]: false } : { [hide]: change.hidden };
}

/** What the row of the "Indicatori" list says on its right. */
export const premiumNote = (state: PremiumState): string | null => (state === 'off' ? null : state === 'hidden' ? 'Pe grafic, ascuns' : 'Pe grafic');

/** The premium indicators of the „Indicatori” list (shared with the iOS app's chart engine, Sentiq.iOS TD-V4-S2). */
export const PREMIUM_ITEMS: PremiumItem[] = [
  {
    key: 'slingshot',
    name: SLINGSHOT_TITLE,
    shortName: 'Slingshot',
    overlay: true,
    description: 'Norul EMA 38 / 62, semnalele LONG și TAKE PROFIT, nivelurile TP / SL din ATR și Market Structure.',
  },
  { key: 'lma', name: LMA_TITLE, shortName: 'LMA', overlay: false, description: 'Linia de semnal, pragurile long / short și starea BULLISH / BEARISH / NEUTRAL, în panoul de jos.' },
  {
    key: 'devwap',
    name: VWAP_IND_TITLE,
    shortName: 'VWAP',
    overlay: true,
    description: 'VWAP-ul sesiunii cu benzile lui, semnalele LONG / SHORT ale strategiei VWAP, nivelurile TP / SL și ieșirile, ca la Slingshot.',
  },
];
