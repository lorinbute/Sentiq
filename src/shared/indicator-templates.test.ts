// FD-INDTEMPLATES: the account's templates of each indicator's settings.
import { describe, expect, it } from 'vitest';
import { indicatorTemplatesSchema, salvageIndicatorTemplates, sameTemplateName, sortedTemplates, TEMPLATE_MAX, withoutTemplate, withTemplate } from './indicator-templates.ts';
import { settingsSchema } from './settings.ts';
import { DEFAULT_SLINGSHOT_PARAMS } from './indicator/params.ts';

const tpl = (name: string, length = 14) => ({ name, inputs: { length }, visible: true });

describe('the indicators’ templates', () => {
  it('a list per indicator: names trimmed, unique without regard to case, at most 20; an empty list and an unknown indicator dropped', () => {
    expect(
      indicatorTemplatesSchema.parse({
        rsi: [{ name: '  Scalp ', inputs: {} }],
        ema: [],
        'removed-one': [tpl('a')],
      }),
    ).toEqual({ rsi: [{ name: 'Scalp', inputs: {}, visible: true }] });
    // The eye and the pane height go with it (the user: „2. b”); an older template without the eye: shown.
    expect(indicatorTemplatesSchema.parse({ rsi: [{ ...tpl('Ascuns'), visible: false, height: 0.5 }] }).rsi?.[0]).toEqual({ name: 'Ascuns', inputs: { length: 14 }, visible: false, height: 0.5 });
    for (const bad of [
      { rsi: [tpl('Scalp'), tpl('SCALP')] },
      { rsi: Array.from({ length: TEMPLATE_MAX + 1 }, (_, i) => tpl(`T${i}`)) },
      { rsi: [tpl('')] },
      { rsi: [tpl('x'.repeat(51))] },
      { rsi: [{ name: 'Fără intrări', inputs: { length: { a: 1 } } }] },
      { rsi: [{ ...tpl('Cu uid'), uid: 'abcdef123456' }] },
      { rsi: [{ ...tpl('Prea înalt'), height: 4 }] },
    ]) {
      expect(indicatorTemplatesSchema.safeParse(bad).success).toBe(false);
    }
    expect(
      indicatorTemplatesSchema.safeParse({
        rsi: Array.from({ length: TEMPLATE_MAX }, (_, i) => tpl(`T${i}`)),
      }).success,
    ).toBe(true);
  });

  it('Slingshot’s, the LMA’s and [DE] VWAP’s keep their whole settings, checked by their own rules', () => {
    const r = indicatorTemplatesSchema.parse({
      slingshot: [{ name: 'Doar LONG', params: { showShort: false } }],
    });
    expect(r.slingshot?.[0]?.params).toEqual({
      ...DEFAULT_SLINGSHOT_PARAMS,
      showShort: false,
    });
    // Their part of a chart: the eye (shown when not saved) and the LMA's pane, within the chart's limits.
    expect(r.slingshot?.[0]?.chart).toEqual({ hidden: false });
    expect(indicatorTemplatesSchema.parse({ lma: [{ name: 'L', params: {}, chart: { hidden: true, pane: 0.4 } }] }).lma?.[0]?.chart).toEqual({ hidden: true, pane: 0.4 });
    expect(indicatorTemplatesSchema.safeParse({ lma: [{ name: 'L', params: {}, chart: { hidden: true, pane: 0.9 } }] }).success).toBe(false);
    expect(indicatorTemplatesSchema.safeParse({ lma: [{ name: 'L', params: {}, chart: { hidden: true, other: 1 } }] }).success).toBe(false);
    // Slingshot's rule across fields: one side at least.
    expect(
      indicatorTemplatesSchema.safeParse({
        slingshot: [{ name: 'Nimic', params: { showShort: false, showLong: false } }],
      }).success,
    ).toBe(false);
    expect(
      indicatorTemplatesSchema.safeParse({
        lma: [{ name: 'L', params: {} }],
        devwap: [{ name: 'V', params: { emaLength: 12 } }],
      }).success,
    ).toBe(true);
    expect(
      indicatorTemplatesSchema.safeParse({
        devwap: [{ name: 'V', params: { emaLength: 1 } }],
      }).success,
    ).toBe(false);
  });

  it('are a key of the settings, empty by default', () => {
    expect(settingsSchema.parse({}).indicatorTemplates).toEqual({});
    expect(settingsSchema.parse({ indicatorTemplates: { rsi: [tpl('A')] } }).indicatorTemplates).toEqual({ rsi: [tpl('A')] });
  });

  it('kept one by one when the stored ones no longer parse whole', () => {
    const stored = {
      rsi: [tpl('A'), { name: 'Rău', inputs: { x: { a: 1 } } }, tpl('a'), ...Array.from({ length: 25 }, (_, i) => tpl(`T${i}`))],
      'removed-one': [tpl('B')],
      ema: 'nu o listă',
      macd: [tpl('M')],
    };
    const out = salvageIndicatorTemplates(stored);
    expect(out.rsi?.length).toBe(TEMPLATE_MAX);
    expect(out.rsi?.[0]).toEqual(tpl('A'));
    expect(out.rsi?.some((t) => t.name === 'Rău' || t.name === 'a')).toBe(false);
    expect(Object.keys(out).sort()).toEqual(['macd', 'rsi']);
    expect(salvageIndicatorTemplates(null)).toEqual({});
    expect(salvageIndicatorTemplates([tpl('A')])).toEqual({});
  });

  it('saving: the same name replaced in place, a new one added up to the limit; deleting by name', () => {
    const list = [tpl('Scalp', 7), tpl('Lent', 28)];
    expect(withTemplate(list, tpl('scalp ', 9))).toEqual({
      list: [tpl('scalp ', 9), tpl('Lent', 28)],
      replaced: true,
      full: false,
    });
    expect(withTemplate(list, tpl('Nou'))).toEqual({
      list: [...list, tpl('Nou')],
      replaced: false,
      full: false,
    });
    const full = Array.from({ length: TEMPLATE_MAX }, (_, i) => tpl(`T${i}`));
    expect(withTemplate(full, tpl('Nou')).full).toBe(true);
    expect(withTemplate(full, tpl('t3', 3)).replaced).toBe(true);
    expect(withTemplate(undefined, tpl('A')).list).toEqual([tpl('A')]);
    expect(withoutTemplate(list, 'SCALP')).toEqual([tpl('Lent', 28)]);
    expect(withoutTemplate(undefined, 'x')).toEqual([]);
    expect(sameTemplateName(' Ăla ', 'ăla')).toBe(true);
  });

  it('the menu sorts them as Romanian does', () => {
    expect(sortedTemplates([tpl('Țintă'), tpl('beta'), tpl('Alfa'), tpl('Ș'), tpl('S'), tpl('ăla'), tpl('Z')]).map((t) => t.name)).toEqual(['Alfa', 'ăla', 'beta', 'S', 'Ș', 'Țintă', 'Z']);
    expect(sortedTemplates(undefined)).toEqual([]);
  });
});
