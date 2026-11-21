import { useLocalSearchParams } from 'expo-router';

import { ReservationDetailScreen } from '@/features/reservations/ReservationDetailScreen';

export default function ReservationDetailRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <ReservationDetailScreen id={id} />;
}
