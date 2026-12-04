// FD-ONECLICK §2: the word after an order sent from the form, shown over whichever page opened it (the form closes at
// once). One at a time; a red one stays until its ×.
import { useCallback, useSyncExternalStore } from "react";
import { Toast, type ToastMessage } from "./ui.tsx";

let current: ToastMessage | null = null;
const listeners = new Set<() => void>();
const emit = () => {
  for (const l of listeners) l();
};

/** Shows the word (replacing the one shown). */
export function notifyOrder(note: { text: string; bad: boolean }): void {
  current = { text: note.text, bad: note.bad, at: Date.now() };
  emit();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** Once, in the app's frame. */
export function OrderToastHost() {
  const message = useSyncExternalStore(subscribe, () => current);
  const done = useCallback(() => {
    current = null;
    emit();
  }, []);
  return <Toast message={message} onDone={done} autoHide={!message?.bad} />;
}
