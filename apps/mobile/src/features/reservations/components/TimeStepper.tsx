import { Pressable, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';

type Props = {
  /** What the stepper changes (`Hora`, `Minutos`); also the spoken name. */
  label: string;
  /** The allowed values, in order. */
  values: number[];
  value: number;
  onChange: (value: number) => void;
  /** How a value is shown and spoken (`11`, `:05`). */
  format: (value: number) => string;
  /** Spoken names of the two buttons (`Una hora menos`, `Una hora más`). */
  decrementLabel: string;
  incrementLabel: string;
};

/**
 * One value with a minus and a plus (48 dp each). It is one `adjustable` for a screen reader: swipe up or down steps through
 * `values`. It stops at the ends rather than wrapping, so the picker never jumps from 11 p. m. to the first hour.
 */
export function TimeStepper({ label, values, value, onChange, format, decrementLabel, incrementLabel }: Props) {
  const index = values.indexOf(value);
  const canDecrement = index > 0;
  const canIncrement = index >= 0 && index < values.length - 1;
  const step = (delta: 1 | -1) => {
    const next = values[index + delta];
    if (next !== undefined) onChange(next);
  };
  const buttonClass = 'h-12 w-12 items-center justify-center bg-brand-sky';

  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{ text: format(value) }}
      accessibilityActions={[
        { name: 'increment' },
        { name: 'decrement' },
      ]}
      onAccessibilityAction={(event) => {
        if (event.nativeEvent.actionName === 'increment') step(1);
        if (event.nativeEvent.actionName === 'decrement') step(-1);
      }}
      className="min-w-0 flex-1"
    >
      <View className="flex-row items-center overflow-hidden rounded-control border border-control-line bg-surface">
        <Pressable testID="stepper-decrement" accessible={false} accessibilityLabel={decrementLabel} disabled={!canDecrement} onPress={() => step(-1)} className={`${buttonClass} ${canDecrement ? '' : 'opacity-40'}`}>
          <AppText weight="bold" className="text-xl text-brand-navy">
            −
          </AppText>
        </Pressable>
        <AppText weight="bold" className="flex-1 text-center text-xl text-brand-navy">
          {format(value)}
        </AppText>
        <Pressable testID="stepper-increment" accessible={false} accessibilityLabel={incrementLabel} disabled={!canIncrement} onPress={() => step(1)} className={`${buttonClass} ${canIncrement ? '' : 'opacity-40'}`}>
          <AppText weight="bold" className="text-xl text-brand-navy">
            +
          </AppText>
        </Pressable>
      </View>
      <AppText variant="caption" className="mt-1 text-center text-xs">
        {label}
      </AppText>
    </View>
  );
}
