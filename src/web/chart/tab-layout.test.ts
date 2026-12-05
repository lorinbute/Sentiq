// FD-LAYOUTPROFILES §1 (TD §4): each tab's layouts in its session storage: kept by a reload, gone in a new tab; a copy
// of a live tab (a duplicated one) starts empty; „Aplică pe toate graficele” reaches the other tabs, not itself.
import { afterEach, describe, expect, it } from 'vitest';
import { parseTab, TAB_KEY, TabLayouts, type ChannelLike, type StorageLike } from './tab-layout.ts';
import type { Everywhere } from './apply-all.ts';

const store = (): StorageLike & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
};
const open: BroadcastChannel[] = [];
const channel = (): ChannelLike => {
  const c = new BroadcastChannel('test-tabs');
  open.push(c);
  return c as unknown as ChannelLike;
};
afterEach(() => {
  for (const c of open.splice(0)) c.close();
});
let n = 0;
const ids = () => `tab-${++n}`;
const layout = {
  id: '2-1',
  cells: [
    { symbol: 'BTC/USDT', tf: '1h' as const },
    { symbol: 'ETH/USDT', tf: '5m' as const },
  ],
  active: 1,
};
const what: Everywhere = { kind: 'premium', key: 'lma', chart: { hidden: true } };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('a tab’s layouts', () => {
  it('a new tab: nothing stored, ready at once; written, a reload (no live tab with its id) keeps them', async () => {
    const s = store();
    const first = new TabLayouts(s, channel(), ids, 50);
    await first.ready;
    expect(first.read('wide')).toBeNull();
    first.write('wide', layout, 7);
    expect(parseTab(s.data.get(TAB_KEY) ?? null)).toEqual({ id: first.id, wide: { layout, profile: 7 } });
    // The reload: the old page is gone (its channel closed), the new one finds its state.
    open.splice(0).forEach((c) => c.close());
    const again = new TabLayouts(s, channel(), ids, 50);
    await again.ready;
    expect(again.id).toBe(first.id);
    expect(again.read('wide')).toEqual({ layout, profile: 7 });
    expect(again.read('phone')).toBeNull();
  });

  it('a copy of a live tab (its storage copied) starts empty with an id of its own; the original keeps its layout', async () => {
    const s = store();
    const original = new TabLayouts(s, channel(), ids, 50);
    await original.ready;
    original.write('phone', layout, null);
    const copied = store();
    copied.data.set(TAB_KEY, s.data.get(TAB_KEY)!);
    const copy = new TabLayouts(copied, channel(), ids, 1000);
    const t0 = Date.now();
    await copy.ready;
    expect(Date.now() - t0).toBeLessThan(900);
    expect(copy.id).not.toBe(original.id);
    expect(copy.read('phone')).toBeNull();
    expect(parseTab(copied.data.get(TAB_KEY) ?? null)).toEqual({ id: copy.id });
    expect(original.read('phone')?.layout).toEqual(layout);
  });

  it('„Aplică pe toate graficele” reaches the other tabs, not the one that did it; a stored width changed in place', async () => {
    const a = new TabLayouts(store(), channel(), ids, 50);
    const b = new TabLayouts(store(), channel(), ids, 50);
    await Promise.all([a.ready, b.ready]);
    const got: { a: Everywhere[]; b: Everywhere[] } = { a: [], b: [] };
    a.onApplied((w) => got.a.push(w));
    const off = b.onApplied((w) => got.b.push(w));
    a.applied(what);
    await wait(30);
    expect(got).toEqual({ a: [], b: [what] });
    off();
    a.applied(what);
    await wait(30);
    expect(got.b).toHaveLength(1);
    b.transform('wide', (l) => ({ ...l, active: 0 }));
    expect(b.read('wide')).toBeNull();
    b.write('wide', layout, 3);
    b.transform('wide', (l) => ({ ...l, active: 0 }));
    expect(b.read('wide')).toEqual({ layout: { ...layout, active: 0 }, profile: 3 });
  });

  it('a stored state that does not read, no storage or no channel: the tab works, starting empty', async () => {
    expect(parseTab('{')).toBeNull();
    expect(parseTab(JSON.stringify({ id: 'x', wide: { layout: { id: '1-1', cells: [{ symbol: 'bad symbol', tf: '1h' }], active: 0 }, profile: null } }))).toBeNull();
    const s = store();
    s.data.set(TAB_KEY, '{"id":');
    const t = new TabLayouts(s, null, ids);
    await t.ready;
    expect(t.read('wide')).toBeNull();
    const bare = new TabLayouts(null, null, ids);
    await bare.ready;
    bare.write('wide', layout, null);
    expect(bare.read('wide')?.layout).toEqual(layout);
    const refusing: StorageLike = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('quota');
      },
    };
    const r = new TabLayouts(refusing, null, ids);
    await r.ready;
    r.write('phone', layout, null);
    expect(r.read('phone')?.layout).toEqual(layout);
  });
});
