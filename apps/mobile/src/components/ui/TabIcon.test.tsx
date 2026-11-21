import { render, screen } from '@testing-library/react-native';

import { TabIcon } from './TabIcon';

test.each(['home', 'reservations', 'vehicles', 'profile'] as const)('the %s icon is silent to screen readers', async (name) => {
  await render(<TabIcon name={name} focused={false} />);
  const hidden = screen.toJSON();
  expect(hidden).toMatchObject({ props: { accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' } });
});

test('TabIcon draws the reservations icon', async () => {
  await render(<TabIcon name="reservations" focused />);
  expect(screen.getByTestId('icon-reservations', { includeHiddenElements: true })).toBeTruthy();
  // Focused draws in navy, not muted.
  expect(screen.getByTestId('icon-reservations', { includeHiddenElements: true }).props.className).toContain('border-brand-navy');
});
