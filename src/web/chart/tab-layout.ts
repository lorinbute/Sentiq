// FD-LAYOUTPROFILES §1 (TD-LAYOUTPROFILES §4): each browser tab's own layout of the Charts screen, one per width (wide,
// phone) with the profile it loaded, in `sessionStorage`: kept by a reload (F5), Back / Forward and the site's pages,
// gone in a new tab, which starts with a single chart (the user: „4. A”). A duplicated tab (Chrome copies
// `sessionStorage` then, some browsers for a link opened with its opener too) asks on a channel whether a live tab has
// its id: one answering means a copy, which starts empty. The same channel takes „Aplică pe toate graficele” to the
// other tabs (§6). Storage and channel are given (the tests run in Node).
import { z } from 'zod';
import { layoutCellSchema, LAYOUT_MAX } from '../../shared/layouts.ts';
import type { Everywhere } from './apply-all.ts';
import type { ScreenLayout } from './layout-cells.ts';

export type TabWidth = 'wide' | 'phone';
export interface TabMode {
  layout: ScreenLayout;
  /** The profile loaded (its id), null: none. */
  profile: number | null;
}
export interface TabState {
  id: string;
  wide?: TabMode;
  phone?: TabMode;
}

export const TAB_KEY = 'sentiq.chartTab';
export const TAB_CHANNEL = 'sentiq-chart-tabs';
/** How long a tab waits for a live tab with its id (a copy's original answers within a few ms). */
export const CLONE_WAIT_MS = 250;

const modeSchema = z.object({
  layout: z.object({ id: z.string(), cells: z.array(layoutCellSchema).max(LAYOUT_MAX), active: z.number().int().min(0) }),
  profile: z.number().int().positive().nullable(),
});
const stateSchema = z.object({ id: z.string().min(1).max(64), wide: modeSchema.optional(), phone: modeSchema.optional() });

/** The stored state; anything that does not read (another version's, broken) starts empty. */
export function parseTab(raw: string | null): TabState | null {
  if (!raw) return null;
  try {
    const r = stateSchema.safeParse(JSON.parse(raw));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

type Msg = { t: 'who'; id: string } | { t: 'here'; id: string } | { t: 'applied'; from: string; what: Everywhere };
export interface ChannelLike {
  postMessage(m: unknown): void;
  addEventListener(type: 'message', f: (e: { data: unknown }) => void): void;
}
export type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

export class TabLayouts {
  private state: TabState;
  private readonly storage: StorageLike | null;
  private readonly channel: ChannelLike | null;
  private readonly newId: () => string;
  private decided = false;
  private readonly appliedFns = new Set<(what: Everywhere) => void>();
  /** Resolved once the tab knows whether its stored state is its own (a copy's is dropped). */
  readonly ready: Promise<void>;

  constructor(storage: StorageLike | null, channel: ChannelLike | null, newId: () => string, wait: number = CLONE_WAIT_MS) {
    this.storage = storage;
    this.channel = channel;
    this.newId = newId;
    let stored: TabState | null = null;
    try {
      stored = parseTab(storage?.getItem(TAB_KEY) ?? null);
    } catch {
      stored = null;
    }
    this.state = stored ?? { id: newId() };
    let done: () => void = () => undefined;
    this.ready = new Promise<void>((r) => (done = r));
    const decide = (copy: boolean) => {
      if (this.decided) return;
      this.decided = true;
      if (copy) this.state = { id: this.newId() };
      this.persist();
      done();
    };
    channel?.addEventListener('message', (e) => {
      const m = e.data as Msg | null;
      if (!m || typeof m !== 'object') return;
      // Only a tab sure of its id answers (two copies loading together, their original closed, both keep theirs).
      if (m.t === 'who' && this.decided && m.id === this.state.id) channel.postMessage({ t: 'here', id: m.id } satisfies Msg);
      else if (m.t === 'here' && !this.decided && stored && m.id === stored.id) decide(true);
      else if (m.t === 'applied' && this.decided && m.from !== this.state.id) for (const f of this.appliedFns) f(m.what);
    });
    if (!stored || !channel) {
      decide(false);
      return;
    }
    channel.postMessage({ t: 'who', id: stored.id } satisfies Msg);
    setTimeout(() => decide(false), wait);
  }

  get id(): string {
    return this.state.id;
  }

  read(width: TabWidth): TabMode | null {
    return this.state[width] ?? null;
  }

  write(width: TabWidth, layout: ScreenLayout, profile: number | null): void {
    this.state = { ...this.state, [width]: { layout, profile } };
    this.persist();
  }

  /** A stored width's layout changed in place (the other width by „Aplică pe toate graficele”); none stored: nothing. */
  transform(width: TabWidth, f: (l: ScreenLayout) => ScreenLayout): void {
    const m = this.state[width];
    if (m) this.write(width, f(m.layout), m.profile);
  }

  /** „Aplică pe toate graficele” done here: the other tabs do it on theirs. */
  applied(what: Everywhere): void {
    this.channel?.postMessage({ t: 'applied', from: this.state.id, what } satisfies Msg);
  }

  onApplied(f: (what: Everywhere) => void): () => void {
    this.appliedFns.add(f);
    return () => this.appliedFns.delete(f);
  }

  private persist(): void {
    try {
      this.storage?.setItem(TAB_KEY, JSON.stringify(this.state));
    } catch {
      // Full or refused (a private window's quota): the tab works, a reload starts with one chart.
    }
  }
}

function browserTabs(): TabLayouts {
  let storage: StorageLike | null = null;
  try {
    storage = window.sessionStorage;
  } catch {
    storage = null;
  }
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(TAB_CHANNEL) : null;
  const newId = () => (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`);
  return new TabLayouts(storage, channel, newId);
}

let tabs: TabLayouts | null = null;
/** This tab's layouts (made at the first call: the app's start). */
export function tabLayouts(): TabLayouts {
  tabs ??= browserTabs();
  return tabs;
}
