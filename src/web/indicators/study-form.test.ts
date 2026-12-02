// FIX-UNTITLED: the inputs with no title of their own are named from their row on the app's sheet.
import { describe, expect, it } from 'vitest';
import { STUDY_MODULES } from './catalog.ts';
import { describeStudy, untitledNames } from './study-form.ts';
import { linkStyle } from './color-links.ts';
import type { Study } from '../../shared/studies.ts';

describe('the inputs without a title', () => {
  it('VWAP: the box that switches a band on is „Bands #N”', () => {
    expect(Object.fromEntries(untitledNames(STUDY_MODULES.vwap.inputConfig))).toEqual({ showBand1: 'Bands #1', showBand2: 'Bands #2', showBand3: 'Bands #3' });
  });

  it('after the input they follow, with what they are; a level by its value', () => {
    const ribbon = untitledNames(STUDY_MODULES['ma-ribbon'].inputConfig);
    expect(ribbon.get('ma1Length')).toBe('MA #1 · valoare');
    expect(ribbon.get('ma2Color')).toBe('MA #2 · culoare');
    const pivots = untitledNames(STUDY_MODULES['pivot-points-standard'].inputConfig);
    expect(pivots.get('r1Show')).toBe('R1 · afișat');
    const fib = untitledNames(STUDY_MODULES['auto-fib-retracement'].inputConfig);
    expect(fib.get('show_0_236')).toBe('Level 0.236');
    expect(fib.get('color_0_236')).toBe('Level 0.236 · culoare');
    expect(fib.get('extendRight')).toBe('Extend Right');
    expect(untitledNames(STUDY_MODULES.technicals.inputConfig).get('useMtf2')).toBe('Timeframe #2');
  });

  it('no row of any indicator\'s sheet is left without a name', () => {
    for (const [id, mod] of Object.entries(STUDY_MODULES)) {
      const study = linkStyle({ uid: 'abcdef123456', id, inputs: {}, visible: true } as unknown as Study);
      const parts = describeStudy({ mod, study, draft: { inputs: { ...mod.defaultInputs }, plots: {}, hlines: {}, fills: {} }, result: null, active: () => true });
      for (const g of parts.inputGroups) for (const f of g.fields) expect(f.label.trim(), `${id}`).not.toBe('');
    }
  });
});
