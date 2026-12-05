// A popover's closing (the watch lists' menu, FD-TVLAYOUT §4; „Șablon ˅”, FD-INDTEMPLATES): a press outside `box` and Esc.
import { useEffect, type RefObject } from 'react';

/**
 * Closes a popover on a press outside `box` and on Esc (the key is the popover's: nothing behind takes it). The key is
 * taken in the capture phase: before a panel's own Esc (the indicator's settings, FD-INDTEMPLATES), which checks
 * `defaultPrevented`.
 */
export function usePopover(open: boolean, close: () => void, box: RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!open) return;
    const off = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) close();
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      close();
    };
    document.addEventListener('pointerdown', off, true);
    window.addEventListener('keydown', esc, true);
    return () => {
      document.removeEventListener('pointerdown', off, true);
      window.removeEventListener('keydown', esc, true);
    };
  }, [open, close, box]);
}
