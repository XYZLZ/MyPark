import Ionicons from '@expo/vector-icons/Ionicons';
import { View } from 'react-native';

import { tokens } from '@/design/tokens';

type TabName = 'home' | 'reservations' | 'vehicles' | 'profile';

/** Filled when focused, outline when not, as in the mockup tab bar (the reservations tab is a ticket). */
const GLYPH = {
  home: { focused: 'home', idle: 'home-outline' },
  reservations: { focused: 'ticket', idle: 'ticket-outline' },
  vehicles: { focused: 'car', idle: 'car-outline' },
  profile: { focused: 'person', idle: 'person-outline' },
} as const satisfies Record<TabName, { focused: keyof typeof Ionicons.glyphMap; idle: keyof typeof Ionicons.glyphMap }>;

type Props = { name: TabName; focused: boolean };

/** A 24 dp tab icon. Silent to screen readers: the label names the tab. */
export function TabIcon({ name, focused }: Props) {
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className="h-6 w-6 items-center justify-center"
    >
      <Ionicons
        testID={`icon-${name}`}
        name={focused ? GLYPH[name].focused : GLYPH[name].idle}
        size={24}
        color={focused ? tokens.brandNavy : tokens.inkMuted}
      />
    </View>
  );
}
