import type { ReactNode } from 'react';
import { View } from 'react-native';

import { AppText } from '@/components/ui/AppText';

// Full class names, never built from the tone: Uniwind only keeps what it can read. Tones follow the approved mockup:
// danger for a refusal, stale for "try a later time", info for a state to know about.
const TONES = {
  danger: { alert: true, box: 'bg-danger-tint', icon: 'bg-danger', title: 'text-danger', mark: '!' },
  stale: { alert: true, box: 'bg-status-stale-tint', icon: 'bg-status-stale', title: 'text-status-stale', mark: '!' },
  info: { alert: false, box: 'bg-brand-sky', icon: 'bg-brand-navy', title: 'text-brand-navy', mark: 'i' },
} as const;

/** A bold title and an explanation, with an optional action. The mark is a glyph, so the tone is never color alone. */
export function ReserveNotice({
  tone,
  title,
  body,
  action,
}: {
  tone: keyof typeof TONES;
  title: string;
  body?: string | null;
  action?: ReactNode;
}) {
  const { alert, box, icon, title: titleClass, mark } = TONES[tone];
  return (
    <View className={`flex-row gap-3 rounded-control p-3 ${box}`}>
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        className={`h-6 w-6 items-center justify-center rounded-full ${icon}`}
      >
        <AppText weight="bold" className="text-sm text-brand-primary-contrast">
          {mark}
        </AppText>
      </View>
      <View className="min-w-0 flex-1 gap-1">
        {/* Only the text is one accessible element: an accessible parent would hide the action from VoiceOver. */}
        <View accessible accessibilityRole={alert ? 'alert' : undefined} accessibilityLiveRegion="polite" className="gap-1">
          <AppText weight="bold" className={titleClass}>
            {title}
          </AppText>
          {body ? <AppText variant="caption">{body}</AppText> : null}
        </View>
        {action ? <View className="mt-1 self-stretch">{action}</View> : null}
      </View>
    </View>
  );
}
