import { render } from '@testing-library/react-native';

import TabsLayout from '@/app/(tabs)/_layout';

const mockCalls = { toast: 0, probe: 0, foreground: 0 };
jest.mock('expo-router', () => {
  function Tabs({ children }: { children: unknown }) {
    return children;
  }
  Tabs.Screen = function Screen() {
    return null;
  };
  return { Tabs };
});
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('@/features/session/StorageNotice', () => ({ StorageNotice: () => null }));
jest.mock('@/components/ui/Toast', () => ({ Toast: () => null }));
jest.mock('@/features/reservations/useWindowToast', () => ({ useDriverWindowToast: () => void mockCalls.toast++ }));
jest.mock('@/features/reservations/useOfflineProbe', () => ({ useOfflineProbe: () => void mockCalls.probe++ }));
jest.mock('@/features/reservations/useProactiveQrSave', () => ({ useForegroundQrSave: () => void mockCalls.foreground++ }));

test('the tabs layout mounts the window toast, the offline probe and the foreground QR save once each (ruling C10)', async () => {
  await render(<TabsLayout />);
  expect(mockCalls).toEqual({ toast: 1, probe: 1, foreground: 1 });
});
