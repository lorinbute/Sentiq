// FD-TVLAYOUT §4–5: a watch list's sections (titles grouping the symbols under them, as TradingView's), shared by the
// chart's list and the Liste de urmărire page: the order of symbols and titles, folding, and the changes sent.
import { useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { WatchListView, WatchView } from '../shared/api-types.ts';
import { insertSection, type SectionAnchor } from './watch-order.ts';
import { api, errorMessage } from './api.ts';
import { useApplyWatchView, WATCHLISTS_KEY } from './hooks.ts';

export * from './watch-order.ts';

/** The section changes of one list: each shows at once where it can, then goes to the server. */
export function useSectionActions(listId: number | null, onError: (text: string) => void) {
  const qc = useQueryClient();
  const apply = useApplyWatchView();
  const patchList = useCallback(
    (change: (l: WatchListView) => WatchListView) => {
      // A read already on its way would put the old lists back over the change.
      void qc.cancelQueries({ queryKey: WATCHLISTS_KEY });
      const prev = qc.getQueryData<WatchView>(WATCHLISTS_KEY);
      if (prev) qc.setQueryData<WatchView>(WATCHLISTS_KEY, { ...prev, lists: prev.lists.map((l) => (l.id === listId ? change(l) : l)) });
    },
    [qc, listId],
  );
  const send = useCallback(
    (req: () => Promise<WatchView>) => {
      void req()
        .then((v) => apply(v, false))
        .catch((err: unknown) => {
          onError(errorMessage(err));
          void qc.invalidateQueries({ queryKey: WATCHLISTS_KEY });
        });
    },
    [apply, onError, qc],
  );
  const add = useCallback(
    (title: string, anchor: SectionAnchor, where: 'above' | 'below') => {
      if (listId === null) return;
      // Shown at once with a temporary id; the server's answer brings the real one.
      patchList((l) => insertSection(l, { id: -Date.now(), title, at: 0, collapsed: false }, anchor, where));
      send(() => api.post<WatchView>(`/api/watchlists/${listId}/sections`, { title, where, ...anchor }));
    },
    [listId, patchList, send],
  );
  const rename = useCallback(
    (id: number, title: string) => {
      if (listId === null || id < 0) return;
      patchList((l) => ({ ...l, sections: (l.sections ?? []).map((x) => (x.id === id ? { ...x, title } : x)) }));
      send(() => api.put<WatchView>(`/api/watchlists/${listId}/sections/${id}`, { title }));
    },
    [listId, patchList, send],
  );
  const fold = useCallback(
    (id: number, collapsed: boolean) => {
      if (listId === null || id < 0) return;
      patchList((l) => ({ ...l, sections: (l.sections ?? []).map((x) => (x.id === id ? { ...x, collapsed } : x)) }));
      send(() => api.put<WatchView>(`/api/watchlists/${listId}/sections/${id}`, { collapsed }));
    },
    [listId, patchList, send],
  );
  const remove = useCallback(
    (id: number) => {
      if (listId === null || id < 0) return;
      patchList((l) => ({ ...l, sections: (l.sections ?? []).filter((x) => x.id !== id) }));
      send(() => api.del<WatchView>(`/api/watchlists/${listId}/sections/${id}`));
    },
    [listId, patchList, send],
  );
  return { add, rename, fold, remove };
}
