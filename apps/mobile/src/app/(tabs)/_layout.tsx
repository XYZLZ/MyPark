import { Tabs } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { TabIcon } from '@/components/ui/TabIcon';
import { TabLabel } from '@/components/ui/TabLabel';
import { Toast } from '@/components/ui/Toast';
import { tabBarStyle } from '@/design/layout';
import { tokens } from '@/design/tokens';
import { useOfflineProbe } from '@/features/reservations/useOfflineProbe';
import { useForegroundQrSave } from '@/features/reservations/useProactiveQrSave';
import { useDriverWindowToast } from '@/features/reservations/useWindowToast';
import { StorageNotice } from '@/features/session/StorageNotice';
import { TAB_ORDER } from '@/features/session/tabs';

// Open on Inicio, whatever deep link or restore put the user in the tabs (M2B-48).
export const unstable_settings = { initialRouteName: 'home' };

/** Signed in and clear of the gate: the tabs, each with its own stack, in `TAB_ORDER`. */
export default function TabsLayout() {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  // Once each, here and not in the root layout: they need a signed-in driver (ruling C10, M3C-44, M3C-22, M3C-28).
  useForegroundQrSave();
  useDriverWindowToast();
  useOfflineProbe();
  return (
    <View className="flex-1 bg-surface">
      {/* The one-time "session not saved" note sits above both tabs. */}
      <StorageNotice />
      <Tabs
        screenOptions={{
          headerShown: false,
          // The bar bleeds to the edges and clears the home indicator; its content stays inside the gutter.
          tabBarStyle: { ...tabBarStyle(insets), backgroundColor: tokens.surface, borderTopColor: tokens.hairline },
        }}
      >
        {TAB_ORDER.map((name) => (
          <Tabs.Screen
            key={name}
            name={name}
            options={{
              title: t(`nav.${name}`),
              tabBarIcon: ({ focused }) => <TabIcon name={name} focused={focused} />,
              tabBarLabel: ({ focused }) => <TabLabel focused={focused} label={t(`nav.${name}`)} />,
            }}
          />
        ))}
      </Tabs>
      {/* Above the bar on every tab (the confirmed payment, the window toast). */}
      <Toast />
    </View>
  );
}
