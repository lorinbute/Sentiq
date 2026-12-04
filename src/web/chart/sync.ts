// FD-TVLAYOUT §2: „Sincronizare în aranjare” for the cursor and the time scale. One bus per screen: the chart under the
// user's hand tells where its cursor is (a moment, a price) or what time it shows; the others follow. Symbol and
// interval are synced in the layout itself (layout-cells.ts).

export type SyncEvent =
  /** The cursor at a moment (ms; null: it left the chart) and, on the price pane, a price. `key`: the chart's symbol. */
  | { kind: 'cross'; from: number; key: string; time: number | null; price: number | null }
  /** The time shown, from the left edge to the right one (ms). */
  | { kind: 'range'; from: number; fromMs: number; toMs: number };

export class ChartSync {
  private readonly listeners = new Set<(e: SyncEvent) => void>();

  on(fn: (e: SyncEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(e: SyncEvent): void {
    for (const fn of this.listeners) fn(e);
  }
}

/** What a chart of the grid shares (absent: a chart on its own). */
export interface ChartSyncProps {
  bus: ChartSync;
  /** The chart's place in the grid. */
  id: number;
  /** Its symbol's key (the price is shared only with the same symbol). */
  key: string;
  crosshair: boolean;
  time: boolean;
}
