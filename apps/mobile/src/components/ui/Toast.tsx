import { useRouter, type Href } from 'expo-router';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { AccessibilityInfo, Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { SCREEN_GUTTER, tabBarStyle } from '@/design/layout';
import { useToastStore } from '@/store/toast';

import { AppText } from './AppText';

const HIDE_AFTER_MS = 8000;
const ABOVE_TAB_BAR = 16;

/** The one toast, 16 dp above the tab bar. It hides after 8 s, and every show is announced (it is not focusable by default). */
export function Toast() {
  const { t } = useTranslation();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const current = useToastStore((s) => s.current);
  const dismiss = useToastStore((s) => s.dismiss);

  // `show` stores a new object every time, so the same id shown again restarts the timer.
  useEffect(() => {
    if (!current) return;
    AccessibilityInfo.announceForAccessibility(current.message);
    const timer = setTimeout(dismiss, HIDE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [current, dismiss]);

  if (!current) return null;
  const bottom = Number(tabBarStyle(insets).height) + ABOVE_TAB_BAR;
  const { action } = current;

  return (
    <View
      pointerEvents="box-none"
      style={{ position: 'absolute', bottom, left: SCREEN_GUTTER + insets.left, right: SCREEN_GUTTER + insets.right }}
    >
      <View className="flex-row flex-wrap items-center gap-2 rounded-control bg-brand-navy-deep py-2 pl-4 pr-2">
        <AppText weight="semibold" className="min-w-0 flex-1 text-brand-primary-contrast">
          {current.message}
        </AppText>
        {action ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={action.label}
            onPress={() => {
              dismiss();
              router.push(action.href as Href);
            }}
            className="min-h-12 justify-center rounded-full px-3 active:bg-white/10"
          >
            <AppText weight="bold" className="text-brand-primary-contrast">
              {action.label}
            </AppText>
          </Pressable>
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('toast.dismiss')}
          onPress={dismiss}
          className="min-h-12 justify-center rounded-full px-3 active:bg-white/10"
        >
          <AppText weight="semibold" className="text-brand-primary-contrast">
            {t('toast.dismiss')}
          </AppText>
        </Pressable>
      </View>
    </View>
  );
}
