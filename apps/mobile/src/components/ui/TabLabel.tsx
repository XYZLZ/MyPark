import { View } from 'react-native';

import { AppText } from './AppText';

type Props = { label: string; focused: boolean };

/**
 * A tab's label with a 3 dp navy underline when active. The tab itself is the control (48 dp, from the tab bar), so this only draws.
 * Always one line: at 360 dp each tab is about 82 dp wide, so a long label ("My reservations", or a large font scale)
 * first shrinks a little, then truncates, instead of wrapping out of the bar.
 */
export function TabLabel({ label, focused }: Props) {
  return (
    <View className="w-full items-center">
      <AppText
        weight={focused ? 'bold' : 'medium'}
        numberOfLines={1}
        ellipsizeMode="tail"
        adjustsFontSizeToFit
        minimumFontScale={0.8}
        maxFontSizeMultiplier={1.3}
        className={`text-center text-[13px] ${focused ? 'text-brand-navy' : 'text-ink-muted'}`}
      >
        {label}
      </AppText>
      <View testID="tab-underline" className={`mt-1 h-[3px] w-11 rounded-sm ${focused ? 'bg-brand-navy' : 'bg-transparent'}`} />
    </View>
  );
}
