import { screen } from '@testing-library/react-native';

import { renderScreen } from '@/testing/render';

import { TabLabel } from './TabLabel';

test('the focused tab is bold with a navy underline', async () => {
  await renderScreen(<TabLabel label="Vehicles" focused />);
  expect(screen.getByText('Vehicles').props.className).toContain('text-brand-navy');
  expect(screen.getByText('Vehicles').props.className).not.toContain('text-ink');
  expect(screen.getByTestId('tab-underline').props.className).toContain('bg-brand-navy');
});

test('an unfocused tab is muted with no underline', async () => {
  await renderScreen(<TabLabel label="Vehicles" focused={false} />);
  expect(screen.getByText('Vehicles').props.className).toContain('text-ink-muted');
  expect(screen.getByTestId('tab-underline').props.className).toContain('bg-transparent');
});

test('a long label stays on one line: it shrinks a little, then truncates, and caps the font scale', async () => {
  await renderScreen(<TabLabel label="My reservations" focused={false} />);
  const label = screen.getByText('My reservations');
  expect(label.props).toMatchObject({ numberOfLines: 1, ellipsizeMode: 'tail', adjustsFontSizeToFit: true, maxFontSizeMultiplier: 1.3 });
  expect(label.props.minimumFontScale).toBeGreaterThanOrEqual(0.8);
  // The mockup's 13 dp label, not the 16 dp body size.
  expect(label.props.className).toContain('text-[13px]');
  expect(label.props.className).not.toContain('text-base');
});
