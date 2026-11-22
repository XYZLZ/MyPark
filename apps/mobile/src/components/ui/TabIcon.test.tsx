import Ionicons from '@expo/vector-icons/Ionicons';
import { render, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';

import { tokens } from '@/design/tokens';

import { TabIcon } from './TabIcon';

test.each(['home', 'reservations', 'vehicles', 'profile'] as const)('the %s icon is silent to screen readers', async (name) => {
  await render(<TabIcon name={name} focused={false} />);
  const hidden = screen.toJSON();
  expect(hidden).toMatchObject({ props: { accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' } });
});

/** The rendered glyph (the icon font character) with its resolved size and color. */
function iconOf(name: string) {
  const icon = screen.getByTestId(`icon-${name}`, { includeHiddenElements: true });
  const { color, fontSize } = StyleSheet.flatten(icon.props.style);
  return { glyph: [icon.props.children].flat().join(''), color, fontSize };
}
const glyph = (name: keyof typeof Ionicons.glyphMap) => String.fromCodePoint(Ionicons.glyphMap[name] as number);

test.each([
  ['home', 'home', 'home-outline'],
  ['reservations', 'ticket', 'ticket-outline'],
  ['vehicles', 'car', 'car-outline'],
  ['profile', 'person', 'person-outline'],
] as const)('the %s tab is a filled %s glyph when focused and an outline when not', async (name, filled, outline) => {
  await render(<TabIcon name={name} focused />);
  expect(iconOf(name)).toEqual({ glyph: glyph(filled), fontSize: 24, color: tokens.brandNavy });
  await render(<TabIcon name={name} focused={false} />);
  expect(iconOf(name)).toEqual({ glyph: glyph(outline), fontSize: 24, color: tokens.inkMuted });
});
