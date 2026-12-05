// FD-LAYOUTPROFILES: a profile's layout (whole, its shown charts only), the screen as a profile and back, „modificat”,
// a phone's limit, the names, and the single chart a new tab starts with.
import { describe, expect, it } from 'vitest';
import { chartOwnSchema, type ChartOwn } from './chart-own.ts';
import {
  firstChart,
  fitsPhone,
  profileFromScreen,
  profileLayoutSchema,
  profileNameSchema,
  sameAsProfile,
  sameProfileName,
  sortedProfiles,
  withProfile,
  type ProfileLayout,
} from './layout-profiles.ts';

const common: ChartOwn = chartOwnSchema.parse({ charts: { showLma: false }, studies: [] });
const rsi = { uid: 'rsi000001', id: 'rsi' as const, inputs: { length: 7 }, visible: true };
const mine: ChartOwn = chartOwnSchema.parse({ charts: { showPositions: false }, studies: [rsi] });
const cell = (symbol: string, tf: '1m' | '5m' | '1h' | '1d', own?: ChartOwn) => ({ symbol, tf, ...(own ? { own } : {}) });
/** A profile's chart: always with its indicators. */
const full = (symbol: string, tf: '1m' | '5m' | '1h' | '1d', own: ChartOwn) => ({ symbol, tf, own });

describe('a profile’s layout', () => {
  it('is whole: a known layout, exactly its charts, each with its indicators, the active one among them', () => {
    const ok = { id: '2-1', cells: [cell('BTC/USDT', '1m', common), cell('stock:AAPL', '1d', mine)], active: 1 };
    expect(profileLayoutSchema.safeParse(ok).success).toBe(true);
    expect(profileLayoutSchema.safeParse({ ...ok, cells: ok.cells.slice(0, 1) }).success).toBe(false);
    expect(profileLayoutSchema.safeParse({ ...ok, id: '9-9' }).success).toBe(false);
    expect(profileLayoutSchema.safeParse({ ...ok, active: 2 }).success).toBe(false);
    expect(profileLayoutSchema.safeParse({ ...ok, cells: [cell('BTC/USDT', '1m'), ok.cells[1]] }).success).toBe(false);
    expect(profileLayoutSchema.safeParse({ ...ok, extra: 1 }).success).toBe(false);
    // The indicators come back with their defaults.
    const parsed = profileLayoutSchema.parse({ ...ok, cells: [cell('BTC/USDT', '1m', { charts: {}, studies: [] } as unknown as ChartOwn), ok.cells[1]] });
    expect(parsed.cells[0]!.own.charts.lmaPane).toBe(0.25);
  });

  it('names: trimmed, 1–50 characters, the same without regard to case; sorted the Romanian way', () => {
    expect(profileNameSchema.parse('  Scalp ')).toBe('Scalp');
    expect(profileNameSchema.safeParse('   ').success).toBe(false);
    expect(profileNameSchema.safeParse('x'.repeat(51)).success).toBe(false);
    expect(sameProfileName(' ȘASE', 'șase ')).toBe(true);
    expect(sortedProfiles([{ name: 'Zeta' }, { name: 'șase' }, { name: 'alfa' }, { name: 'Sigma' }]).map((p) => p.name)).toEqual(['alfa', 'Sigma', 'șase', 'Zeta']);
  });
});

describe('the screen and a profile', () => {
  const screen = { id: '2-1', cells: [cell('BTC/USDT', '1m', mine), cell('ETH/USDT', '5m'), cell('SOL/USDT', '1h', mine)], active: 1 };

  it('the screen as a profile: its shown charts only (not those a smaller layout hides), each with its indicators', () => {
    const p = profileFromScreen(screen, common);
    expect(p).toEqual({ id: '2-1', cells: [cell('BTC/USDT', '1m', mine), cell('ETH/USDT', '5m', common)], active: 1 });
    expect(profileLayoutSchema.safeParse(p).success).toBe(true);
    // The active one hidden by the layout: the first.
    expect(profileFromScreen({ ...screen, active: 2 }, common).active).toBe(0);
  });

  it('loaded: its charts, then the screen’s remembered after them; „modificat” by layout, symbol, interval or indicators, never by the active one', () => {
    const p: ProfileLayout = { id: '1-1', cells: [full('stock:AAPL', '1d', mine)], active: 0 };
    const loaded = withProfile(screen, p);
    expect(loaded).toEqual({ id: '1-1', cells: [cell('stock:AAPL', '1d', mine), cell('ETH/USDT', '5m'), cell('SOL/USDT', '1h', mine)], active: 0 });
    expect(withProfile(null, p).cells).toHaveLength(1);
    expect(sameAsProfile(loaded, p, common)).toBe(true);
    const two = profileFromScreen(screen, common);
    expect(sameAsProfile(screen, two, common)).toBe(true);
    expect(sameAsProfile({ ...screen, active: 0 }, two, common)).toBe(true);
    // A chart hidden by the layout changed: not part of the profile.
    expect(sameAsProfile({ ...screen, cells: [...screen.cells.slice(0, 2), cell('XRP/USDT', '1m')] }, two, common)).toBe(true);
    expect(sameAsProfile({ ...screen, id: '2-2' }, two, common)).toBe(false);
    expect(sameAsProfile({ ...screen, cells: [cell('BTC/USDT', '5m', mine), ...screen.cells.slice(1)] }, two, common)).toBe(false);
    expect(sameAsProfile({ ...screen, cells: [cell('BTC/USDT', '1m', common), ...screen.cells.slice(1)] }, two, common)).toBe(false);
    // The second chart has no indicators of its own: the common ones; they changed, so did it.
    expect(sameAsProfile(screen, two, mine)).toBe(false);
  });

  it('a phone loads up to 4 charts', () => {
    const four: ProfileLayout = { id: '4-1', cells: Array.from({ length: 4 }, () => full('BTC/USDT', '1h', common)), active: 0 };
    expect(fitsPhone(four)).toBe(true);
    expect(fitsPhone({ ...four, id: '5-1', cells: [...four.cells, full('BTC/USDT', '1h', common)] })).toBe(false);
  });
});

describe('a new tab’s single chart', () => {
  const saved = { id: '3-1', cells: [cell('BTC/USDT', '1m', mine), cell('ETH/USDT', '5m'), cell('SOL/USDT', '1h', mine)], active: 1 };

  it('the address’s symbol with the interval and the common indicators; the others remembered after it, the saved active one left out', () => {
    const s = firstChart(saved, 'stock:AAPL', '1d', { symbol: false }, common);
    expect(s).toEqual({ id: '1-1', cells: [cell('stock:AAPL', '1d', common), cell('BTC/USDT', '1m', mine), cell('SOL/USDT', '1h', mine)], active: 0 });
    expect(firstChart(undefined, 'BTC/USDT', '1h', { symbol: false }, common)).toEqual({ id: '1-1', cells: [cell('BTC/USDT', '1h', common)], active: 0 });
  });

  it('with the symbol synced all show the address’s; at most the screen’s charts (4 on a phone)', () => {
    expect(firstChart(saved, 'stock:AAPL', '1d', { symbol: true }, common).cells.map((c) => c.symbol)).toEqual(['stock:AAPL', 'stock:AAPL', 'stock:AAPL']);
    const nine = { id: '9-1', cells: Array.from({ length: 9 }, (_, i) => cell(`C${i}/USDT`, '1h')), active: 8 };
    expect(firstChart(nine, 'BTC/USDT', '1h', { symbol: false }, common, 4).cells.map((c) => c.symbol)).toEqual(['BTC/USDT', 'C0/USDT', 'C1/USDT', 'C2/USDT']);
    expect(firstChart({ ...nine, active: 99 }, 'BTC/USDT', '1h', { symbol: false }, common).cells).toHaveLength(9);
  });
});
