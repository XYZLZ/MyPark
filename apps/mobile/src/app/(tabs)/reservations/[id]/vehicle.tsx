import { useLocalSearchParams } from 'expo-router';

import { ChangeVehicleScreen } from '@/features/reservations/ChangeVehicleScreen';

export default function ChangeVehicleRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <ChangeVehicleScreen id={id} />;
}
