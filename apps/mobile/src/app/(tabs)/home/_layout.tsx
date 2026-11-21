import { Stack } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { tokens } from '@/design/tokens';

// The live lot is the first screen even when a deep link or a notice opens the full map first.
export const unstable_settings = { anchor: 'index' };

/** The Inicio tab: the live lot, which draws its own header, and the full map and the two reserve steps under a navigation header. */
export default function HomeLayout() {
  const { t } = useTranslation();
  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Screen name="index" />
      <Stack.Screen
        name="map"
        options={{
          headerShown: true,
          title: t('spaces.title'),
          headerStyle: { backgroundColor: tokens.brandNavy },
          headerTintColor: tokens.brandPrimaryContrast,
          headerBackButtonDisplayMode: 'minimal',
        }}
      />
      <Stack.Screen
        name="reserve/index"
        options={{
          headerShown: true,
          title: t('reserve.title'),
          headerStyle: { backgroundColor: tokens.brandNavy },
          headerTintColor: tokens.brandPrimaryContrast,
          headerBackButtonDisplayMode: 'minimal',
        }}
      />
      <Stack.Screen
        name="reserve/[id]/pay"
        options={{
          headerShown: true,
          title: t('pay.title'),
          headerStyle: { backgroundColor: tokens.brandNavy },
          headerTintColor: tokens.brandPrimaryContrast,
          headerBackButtonDisplayMode: 'minimal',
        }}
      />
    </Stack>
  );
}
