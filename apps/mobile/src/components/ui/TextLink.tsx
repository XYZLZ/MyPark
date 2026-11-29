import { Pressable } from 'react-native';

import { AppText } from './AppText';

type Props = { label: string; onPress: () => void; accessibilityLabel?: string };

/** An in-screen link: a 48 dp target that reads as a link to screen readers. */
export function TextLink({ label, onPress, accessibilityLabel }: Props) {
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={accessibilityLabel ?? label}
      onPress={onPress}
      className="min-h-12 justify-center focus:rounded-control focus:border-2 focus:border-brand-navy"
    >
      <AppText weight="medium" className="text-brand-primary underline">
        {label}
      </AppText>
    </Pressable>
  );
}
