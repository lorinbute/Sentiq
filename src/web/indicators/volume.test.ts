// FIX-VOLSCALE: the Volume pane's scale, compact (the iOS app's ChartFormat.compactVolume, VolScaleTests).
import { describe, expect, it } from 'vitest';
import { STUDY_MODULES } from './catalog.ts';
import { styledEntry } from './style.ts';
import { compactVolume } from './volume.ts';

describe('the Volume scale', () => {
  it('writes values with three significant digits and the Romanian units', () => {
    expect(compactVolume(0)).toBe('0');
    expect(compactVolume(850)).toBe('850');
    expect(compactVolume(0.5)).toBe('0,5');
    expect(compactVolume(12_500)).toBe('12,5 mii');
    expect(compactVolume(4_690_213)).toBe('4,69 mil.');
    expect(compactVolume(50_000_000_000)).toBe('50 mld.');
    expect(compactVolume(85_320_000_000)).toBe('85,3 mld.');
    expect(compactVolume(100_000_000_000)).toBe('100 mld.');
    expect(compactVolume(2_500_000_000_000)).toBe('2,5 tril.');
  });

  it('goes one unit up when the rounding reaches 1.000', () => {
    expect(compactVolume(999_960)).toBe('1 mil.');
    expect(compactVolume(999.7)).toBe('1 mii');
  });

  it('is the Volume pane’s formatter only: the other indicators keep the chart’s precision', () => {
    const r = { metadata: { title: 'x', overlay: false }, plots: {} } as never;
    const vol = styledEntry(STUDY_MODULES.volume, {}, {}, r).options;
    expect(vol.priceFormatter?.(85_320_000_000)).toBe('85,3 mld.');
    expect(styledEntry(STUDY_MODULES.rsi, {}, {}, r).options.priceFormatter).toBeUndefined();
  });
});
