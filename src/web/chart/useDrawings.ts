// FD-TVLAYOUT §3: the drawings of a chart's symbol, from the server. A change shows at once (in every chart of that
// symbol: they read the same query) and is saved in the background, one request at a time per symbol, the last one
// winning (two quick changes send only the latest).
import { useCallback } from 'react';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { Drawing } from '../../shared/drawings.ts';
import { CHART_SYMBOL_RE } from '../../shared/layouts.ts';
import { api, errorMessage, qs } from '../api.ts';

interface DrawingsView {
  symbol: string;
  drawings: Drawing[];
  updatedAt: number | null;
}

export const drawingsKey = (symbol: string) => ['drawings', symbol] as const;

const saving = new Map<string, { pending: Drawing[] | null; onError: (text: string) => void }>();

async function run(qc: QueryClient, symbol: string, drawings: Drawing[]): Promise<void> {
  let next: Drawing[] | null = drawings;
  while (next) {
    const body = next;
    const slot = saving.get(symbol);
    if (slot) slot.pending = null;
    try {
      const saved = await api.put<DrawingsView>('/api/drawings', { symbol, drawings: body });
      // A newer change waiting: its own answer brings the final state.
      if (!saving.get(symbol)?.pending) qc.setQueryData(drawingsKey(symbol), saved);
    } catch (err) {
      saving.get(symbol)?.onError(`Desenele nu s-au salvat: ${errorMessage(err)}`);
      // The truth back from the server (what was refused goes).
      void qc.invalidateQueries({ queryKey: drawingsKey(symbol) });
    }
    next = saving.get(symbol)?.pending ?? null;
  }
  saving.delete(symbol);
}

export function useDrawings(symbol: string, onError: (text: string) => void, enabled = true) {
  const qc = useQueryClient();
  const ok = enabled && CHART_SYMBOL_RE.test(symbol);
  const q = useQuery({
    queryKey: drawingsKey(symbol),
    // While a save is on its way, what is shown stays (a read meanwhile could bring the drawing back as it was).
    queryFn: async () => (saving.has(symbol) ? (qc.getQueryData<DrawingsView>(drawingsKey(symbol)) ?? api.get<DrawingsView>(`/api/drawings${qs({ symbol })}`)) : api.get<DrawingsView>(`/api/drawings${qs({ symbol })}`)),
    enabled: ok,
    staleTime: 30_000,
    // Drawn elsewhere (another browser, the app): seen within a minute.
    refetchInterval: 60_000,
  });
  const save = useCallback(
    (next: Drawing[]) => {
      if (!ok) return;
      void qc.cancelQueries({ queryKey: drawingsKey(symbol) });
      qc.setQueryData<DrawingsView>(drawingsKey(symbol), (old) => ({ symbol, drawings: next, updatedAt: old?.updatedAt ?? null }));
      const slot = saving.get(symbol);
      if (slot) {
        slot.pending = next;
        slot.onError = onError;
        return;
      }
      saving.set(symbol, { pending: null, onError });
      void run(qc, symbol, next);
    },
    [qc, symbol, ok, onError],
  );
  /** The drawings as the cache has them now (a change made since the last render included). */
  const latest = useCallback(() => qc.getQueryData<DrawingsView>(drawingsKey(symbol))?.drawings ?? EMPTY, [qc, symbol]);
  return { drawings: q.data?.drawings ?? EMPTY, save, latest, loaded: q.isSuccess };
}

const EMPTY: Drawing[] = [];
