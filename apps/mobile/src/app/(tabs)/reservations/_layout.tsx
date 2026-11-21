import { Stack } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { tokens } from '@/design/tokens';

/** The Mis reservas tab: the list, with the reservation detail pushed inside the tab. */
export default function ReservationsLayout() {
  const { t } = useTranslation();
  return (
    <Stack
      screenOptions={{
        headerStyle: { backgroundColor: tokens.brandNavy },
        headerTintColor: tokens.brandPrimaryContrast,
        headerBackButtonDisplayMode: 'minimal',
      }}
    >
      <Stack.Screen name="index" options={{ title: t('reservations.title') }} />
      <Stack.Screen name="[id]/index" options={{ title: t('reservations.detail') }} />
      <Stack.Screen name="[id]/vehicle" options={{ title: t('reservations.changeVehicle') }} />
    </Stack>
  );
}
