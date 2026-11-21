import { useLocalSearchParams } from 'expo-router';

import { PayScreen } from '@/features/reservations/pay/PayScreen';

export default function PayRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <PayScreen id={id} />;
}
