import { create } from 'zustand';

export type ToastMessage = { id: string; message: string; action?: { label: string; href: string } };

type ToastState = {
  current: ToastMessage | null;
  /** Showing the same `id` again replaces the toast and restarts its timer. */
  show: (toast: ToastMessage) => void;
  dismiss: () => void;
};

/** One toast at a time, in memory only (never persisted): the tabs layout renders it above the tab bar. */
export const useToastStore = create<ToastState>()((set) => ({
  current: null,
  show: (toast) => set({ current: { ...toast } }),
  dismiss: () => set({ current: null }),
}));
