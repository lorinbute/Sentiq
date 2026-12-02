// FD-PANEORDER: the panes below the price in the order set with the legend's ↑ / ↓ (`charts.paneOrder`). The keys are
// 'lma' and the uids of the indicators that have a pane of their own; the saved ones come first, in their saved order,
// then the ones never placed, in the default order (the LMA, then the indicators as they were added).

/** Every pane's place, shown or not: the saved keys still known (each once), then the others in `all`'s order. */
export function paneSequence(all: readonly string[], saved: readonly string[]): string[] {
  const known = new Set(all);
  const out: string[] = [];
  for (const k of saved) if (known.has(k) && !out.includes(k)) out.push(k);
  for (const k of all) if (!out.includes(k)) out.push(k);
  return out;
}

/** The panes shown now (`shown`), in the order set. */
export function arrangePanes(all: readonly string[], saved: readonly string[], shown: readonly string[]): string[] {
  const on = new Set(shown);
  return paneSequence(all, saved).filter((k) => on.has(k));
}

/**
 * The order to save after `key` moves one place up (-1) or down (+1) among the panes shown: past the shown one next to
 * it, the ones not shown (an LMA off, an indicator hidden) keeping their places. Null when it is already first / last.
 */
export function movePane(all: readonly string[], saved: readonly string[], shown: readonly string[], key: string, dir: -1 | 1): string[] | null {
  const on = new Set(shown);
  const seq = paneSequence(all, saved);
  const i = seq.indexOf(key);
  if (i < 0 || !on.has(key)) return null;
  let j = i + dir;
  while (j >= 0 && j < seq.length && !on.has(seq[j] as string)) j += dir;
  if (j < 0 || j >= seq.length) return null;
  seq.splice(i, 1);
  seq.splice(j, 0, key);
  return seq;
}
