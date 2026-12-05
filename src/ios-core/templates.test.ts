// FD-INDTEMPLATES (the iOS app): the indicators' templates and „Aplică pe toate graficele” in the forms the app's sheet
// draws, called as the app calls them (JSON in, JSON out).
import { describe, expect, it } from 'vitest';
import { call } from './core.ts';
import { TEMPLATE_MAX, TEMPLATES_FULL } from '../shared/indicator-templates.ts';

type Form = { templates?: string[]; hint?: string | null; note?: string | null; saved?: boolean; saving?: boolean; invalid?: string | null };
type Answer = { id: number; form: Form | null; patch?: Record<string, never>; ask?: string; problem?: string; all?: { what: Record<string, unknown>; extra: Record<string, unknown> } };
const form = (args: unknown): Answer => {
  const r = JSON.parse(call('form', JSON.stringify(args))) as { ok: boolean; value: Answer; error?: string };
  if (!r.ok) throw new Error(r.error);
  return r.value;
};

const rsi = { uid: 'aaaaaa', id: 'rsi', inputs: {}, visible: true };
const scalp = { name: 'Scalp', inputs: { length: 7 }, visible: false, height: 0.5 };

describe('the indicators’ templates in the app', () => {
  it('a standard indicator: the template in the form, applied by „Salvează” with its eye and height; the copy keeps them after', () => {
    const { id, form: f } = form({ op: 'open', target: 'study:aaaaaa', settings: { studies: [rsi], indicatorTemplates: { rsi: [scalp, { name: 'Lent', inputs: { length: 28 }, visible: true }] } } });
    expect(f?.templates).toEqual(['Lent', 'Scalp']);
    expect(f?.hint).toBeNull();
    const put = form({ op: 'template', id, name: 'Scalp' });
    expect(put.form?.hint).toBe('Șablonul „Scalp” e în formular: apasă Salvează ca să-l aplici.');
    expect(put.patch).toBeUndefined();
    // The form saved as another template meanwhile: its note, and the template still waiting (said again).
    form({ op: 'saveTemplate', id, name: 'Nou' });
    expect(form({ op: 'saved', id }).form).toMatchObject({ note: 'Șablonul „Nou” a fost salvat.', hint: 'Șablonul „Scalp” e în formular: apasă Salvează ca să-l aplici.' });
    const saved = form({ op: 'save', id, settings: { studies: [rsi, { ...rsi, uid: 'bbbbbb' }], studyMemory: [] } });
    expect(saved.patch?.studies).toEqual([
      { uid: 'aaaaaa', id: 'rsi', inputs: { length: 7 }, visible: false, height: 0.5 },
      { ...rsi, uid: 'bbbbbb' },
    ]);
    const done = form({ op: 'saved', id });
    expect(done.form).toMatchObject({ saved: true, hint: null, note: null });
    // Saved again: the eye and the height the template gave stay (the form's copy is the saved one now).
    const again = form({ op: 'save', id, settings: { studies: [rsi], studyMemory: [] } });
    expect(again.patch?.studies).toEqual([{ uid: 'aaaaaa', id: 'rsi', inputs: { length: 7 }, visible: false, height: 0.5 }]);
    form({ op: 'close', id });
  });

  it('saving the form as a template: the same name asks first, replaced in place; deleting; a full list refused', () => {
    const { id } = form({ op: 'open', target: 'study:aaaaaa', settings: { studies: [rsi], indicatorTemplates: { rsi: [scalp] } } });
    expect(form({ op: 'saveTemplate', id, name: '   ' }).patch).toBeUndefined();
    expect(form({ op: 'saveTemplate', id, name: 'x'.repeat(51) }).problem).toBe('Numele are cel mult 50 de caractere.');
    expect(form({ op: 'saveTemplate', id, name: ' scalp ' }).ask).toBe('Scalp');
    const replaced = form({ op: 'saveTemplate', id, name: ' scalp ', replace: true });
    expect(replaced.patch).toEqual({ indicatorTemplates: { rsi: [{ name: 'scalp', inputs: {}, visible: true }] } });
    expect(replaced.form?.saving).toBe(true);
    expect(form({ op: 'saved', id }).form).toMatchObject({ templates: ['scalp'], note: 'Șablonul „scalp” a fost salvat.' });
    expect(form({ op: 'deleteTemplate', id, name: 'SCALP' }).patch).toEqual({ indicatorTemplates: { rsi: [] } });
    // The request failed: the list stays as it was, the error shown.
    expect(form({ op: 'saved', id, error: 'Rețeaua nu răspunde.' }).form).toMatchObject({ templates: ['scalp'], note: null });
    form({ op: 'deleteTemplate', id, name: 'scalp' });
    expect(form({ op: 'saved', id }).form).toMatchObject({ templates: [], note: 'Șablonul „scalp” a fost șters.' });
    form({ op: 'close', id });
    const full = Array.from({ length: TEMPLATE_MAX }, (_, i) => ({ name: `T${i}`, inputs: {}, visible: true }));
    const f = form({ op: 'open', target: 'study:aaaaaa', settings: { studies: [rsi], indicatorTemplates: { rsi: full } } });
    expect(form({ op: 'saveTemplate', id: f.id, name: 'Nou' }).problem).toBe(TEMPLATES_FULL);
    expect(form({ op: 'saveTemplate', id: f.id, name: 't3', replace: true }).patch).toBeDefined();
    form({ op: 'close', id: f.id });
  });

  it('a premium indicator: its eye and the LMA’s pane go with the template and come back with „Salvează”; a form that does not pass is not saved', () => {
    const { id } = form({
      op: 'open',
      target: 'lma',
      settings: { lma: {}, charts: { lmaHidden: true, lmaPane: 0.3 }, indicatorTemplates: { lma: [{ name: 'Jos', params: {}, chart: { hidden: false, pane: 0.5 } }] } },
    });
    const saved = form({ op: 'saveTemplate', id, name: 'Sus' });
    const list = (saved.patch?.indicatorTemplates as unknown as { lma: { name: string; chart: unknown }[] }).lma;
    expect(list.map((t) => [t.name, t.chart])).toEqual([
      ['Jos', { hidden: false, pane: 0.5 }],
      ['Sus', { hidden: true, pane: 0.3 }],
    ]);
    form({ op: 'saved', id });
    form({ op: 'template', id, name: 'Jos' });
    const patch = form({ op: 'save', id }).patch as unknown as { lma: object; charts: object };
    expect(patch.charts).toEqual({ lmaHidden: false, lmaPane: 0.5 });
    expect(Object.keys(patch.lma).length).toBeGreaterThan(5);
    form({ op: 'close', id });
    // Slingshot without a side: its problem, no template.
    const s = form({ op: 'open', target: 'slingshot', settings: { indicator: {} } });
    form({ op: 'set', id: s.id, key: 'p:showLong', value: false });
    form({ op: 'set', id: s.id, key: 'p:showShort', value: false });
    const refused = form({ op: 'saveTemplate', id: s.id, name: 'Nimic' });
    expect(refused.patch).toBeUndefined();
    expect(refused.problem).toBeTruthy();
    expect(refused.form?.invalid).toBe(refused.problem);
    form({ op: 'close', id: s.id });
  });

  it('„Aplică pe toate graficele”: every copy on every chart of both layouts, then the note with their number', () => {
    const { id } = form({ op: 'open', target: 'study:aaaaaa', settings: { studies: [rsi], indicatorTemplates: { rsi: [scalp] } } });
    form({ op: 'template', id, name: 'Scalp' });
    const a = form({ op: 'applyAll', id, settings: { studyMemory: [] } });
    expect(a.all?.what).toEqual({ kind: 'study', id: 'rsi', look: { inputs: { length: 7 }, visible: false, height: 0.5 } });
    expect(Array.isArray(a.all?.extra.studyMemory)).toBe(true);
    const own = (studies: unknown[]) => ({ charts: {}, studies });
    const r = JSON.parse(
      call(
        'applyAll',
        JSON.stringify({
          what: a.all?.what,
          here: {
            id: '2-1',
            active: 0,
            cells: [
              { symbol: 'BTC/USDT', tf: '1m', own: own([rsi, { ...rsi, uid: 'cccccc' }]) },
              { symbol: 'ETH/USDT', tf: '1m', own: own([]) },
              { symbol: 'SOL/USDT', tf: '1m' },
            ],
          },
          there: { id: '1-1', active: 0, cells: [{ symbol: 'BTC/USDT', tf: '1m', own: own([{ ...rsi, uid: 'dddddd' }]) }] },
          common: own([{ ...rsi, uid: 'eeeeee' }]),
        }),
      ),
    ) as { value: { count: number; here: { cells: { own?: { studies: { inputs: object; visible: boolean }[] } }[] }; there: unknown } };
    expect(r.value.count).toBe(3);
    expect(r.value.here.cells.map((c) => c.own?.studies.map((s) => s.visible))).toEqual([[false, false], [], [false]]);
    expect(r.value.there).not.toBeNull();
    // None of the other size's charts has it: nothing to save there.
    const none = JSON.parse(call('applyAll', JSON.stringify({ what: a.all?.what, here: { id: '1-1', active: 0, cells: [] }, there: null, common: own([]) }))) as {
      value: { count: number; there: unknown };
    };
    expect(none.value).toMatchObject({ count: 0, there: null });
    expect(form({ op: 'saved', id, count: 3 }).form).toMatchObject({ note: 'Aplicat pe 3 grafice.', hint: null });
    form({ op: 'close', id });
    // A premium one: its eye and pane on this chart, with its settings.
    const p = form({ op: 'open', target: 'devwap', settings: { vwapInd: {}, charts: { showVwap: true, vwapHidden: true } } });
    const pa = form({ op: 'applyAll', id: p.id });
    expect(pa.all?.what).toEqual({ kind: 'premium', key: 'devwap', chart: { hidden: true } });
    expect(Object.keys(pa.all?.extra ?? {})).toEqual(['vwapInd']);
    form({ op: 'close', id: p.id });
  });
});
