import type { ReservationStatus } from '@mypark/contracts';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { AppText } from '@/components/ui/AppText';

// Full class names, never built from the status: Uniwind only keeps what it can read.
// Tones follow design §9: confirmed and completed open, pending stale, checked in navy on sky, ended closed.
const OPEN = { tint: 'bg-status-open-tint', ink: 'text-status-open', fill: 'bg-status-open', line: 'border-status-open' } as const;
const STALE = { tint: 'bg-status-stale-tint', ink: 'text-status-stale', fill: 'bg-status-stale', line: 'border-status-stale' } as const;
const NAVY = { tint: 'bg-brand-sky-strong', ink: 'text-brand-navy', fill: 'bg-brand-navy', line: 'border-brand-navy' } as const;
const CLOSED = { tint: 'bg-status-closed-tint', ink: 'text-status-closed', fill: 'bg-status-closed', line: 'border-status-closed' } as const;

type Mark = 'ring' | 'dot' | 'square' | 'bar' | 'cross';
type Tone = { readonly tint: string; readonly ink: string; readonly fill: string; readonly line: string };
const PILLS: Record<ReservationStatus, { tone: Tone; mark: Mark }> = {
  pending_payment: { tone: STALE, mark: 'ring' },
  confirmed: { tone: OPEN, mark: 'dot' },
  checked_in: { tone: NAVY, mark: 'square' },
  completed: { tone: OPEN, mark: 'bar' },
  cancelled: { tone: CLOSED, mark: 'cross' },
  expired_unpaid: { tone: CLOSED, mark: 'bar' },
  expired_no_show: { tone: CLOSED, mark: 'cross' },
};

function MarkShape({ mark, tone }: { mark: Mark; tone: Tone }) {
  if (mark === 'ring') return <View className={`h-3 w-3 rounded-full border-2 ${tone.line}`} />;
  if (mark === 'dot') return <View className={`h-3 w-3 rounded-full ${tone.fill}`} />;
  if (mark === 'square') return <View className={`h-3 w-3 rounded-sm ${tone.fill}`} />;
  if (mark === 'bar') return <View className={`h-1 w-3 rounded-sm ${tone.fill}`} />;
  return <View className={`h-3 w-1 rotate-45 rounded-sm ${tone.fill}`} />;
}

/** A mark plus text on a tint: the state never rests on color alone (M2B-40). */
export function ReservationStatusPill({ status }: { status: ReservationStatus }) {
  const { t } = useTranslation();
  const { tone, mark } = PILLS[status];
  return (
    <View className={`min-h-8 flex-row items-center gap-2 self-start rounded-full px-3 py-1 ${tone.tint}`}>
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" className="h-3 w-3 items-center justify-center">
        <MarkShape mark={mark} tone={tone} />
      </View>
      <AppText weight="bold" variant="caption" className={tone.ink}>
        {t(`reservations.status.${status}`)}
      </AppText>
    </View>
  );
}
