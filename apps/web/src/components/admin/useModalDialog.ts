'use client';

import { useEffect, useRef, type KeyboardEvent, type RefObject } from 'react';

/**
 * Opens a native `<dialog>` as a modal on mount (the browser traps focus and makes the page inert),
 * moves focus to `initialFocus` and gives it back to the opener on unmount. Escape calls `onClose`.
 * Admin area only: driver screens keep inline confirmations (CC-22, exception U7).
 */
export function useModalDialog(onClose: () => void, initialFocus?: RefObject<HTMLElement | null>) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    initialFocus?.current?.focus();
    return () => {
      if (dialog.open && typeof dialog.close === 'function') dialog.close();
      opener?.focus();
    };
    // Once per mount: the dialog is rendered only while it is wanted.
  }, [initialFocus]);

  function close(event: { preventDefault(): void }) {
    event.preventDefault();
    onClose();
  }

  return {
    ref,
    // Escape also fires `cancel` in browsers; both routes end in `onClose`.
    dialogProps: {
      onCancel: close,
      onKeyDown: (event: KeyboardEvent<HTMLDialogElement>) => {
        if (event.key === 'Escape') close(event);
      },
    },
  };
}
