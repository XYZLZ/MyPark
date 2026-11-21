'use client';

import { createContext, use, useCallback, useMemo, useState, type ReactNode } from 'react';
import { Toast } from '@/components/ui/Toast';
import { useRouter } from '@/i18n/navigation';

export type ToastRequest = { id: string; message: string; action?: { label: string; href: string } };
type ToastApi = { show: (toast: ToastRequest) => void };

const ToastContext = createContext<ToastApi | null>(null);

/** Holds one current toast. Showing an `id` that is already up replaces it (and restarts its timer). */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<ToastRequest | null>(null);
  const show = useCallback((next: ToastRequest) => setToast(next), []);
  const dismiss = useCallback(() => setToast(null), []);
  const api = useMemo(() => ({ show }), [show]);

  return (
    <ToastContext value={api}>
      {children}
      {toast ? <ToastHost key={toast.id} toast={toast} onDismiss={dismiss} /> : null}
    </ToastContext>
  );
}

/** Mounted only while a toast shows, so the router is read only then. */
function ToastHost({ toast, onDismiss }: { toast: ToastRequest; onDismiss: () => void }) {
  const router = useRouter();
  const { action } = toast;
  return (
    <Toast
      message={toast.message}
      action={
        action
          ? {
              label: action.label,
              onPress: () => {
                onDismiss();
                router.push(action.href as Parameters<typeof router.push>[0]);
              },
            }
          : undefined
      }
      onDismiss={onDismiss}
    />
  );
}

export function useToast(): ToastApi {
  const api = use(ToastContext);
  if (!api) throw new Error('useToast must be used inside ToastProvider');
  return api;
}
