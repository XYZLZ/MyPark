import { AccessibilityInfo, Platform } from 'react-native';
import { render, screen } from '@testing-library/react-native';

import { Banner } from './Banner';

test('error tone is an alert', async () => {
  await render(<Banner tone="error">Something went wrong.</Banner>);
  const banner = screen.getByRole('alert');
  expect(banner.props.accessibilityLiveRegion).toBe('polite');
  expect(screen.getByText('Something went wrong.')).toBeTruthy();
});

test('info tone is not an alert but is still announced politely', async () => {
  await render(<Banner tone="info">Saved.</Banner>);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByText('Saved.')).toBeTruthy();
  expect(screen.getByTestId('banner').props.accessibilityLiveRegion).toBe('polite');
});

test('announces a string message on iOS only', async () => {
  const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
  const original = Platform.OS;
  try {
    announce.mockClear();
    Platform.OS = 'android';
    await render(<Banner tone="error">Android.</Banner>);
    expect(announce).not.toHaveBeenCalled();
    Platform.OS = 'ios';
    await render(<Banner tone="error">Heard on iOS.</Banner>);
    expect(announce).toHaveBeenCalledWith('Heard on iOS.');
  } finally {
    Platform.OS = original;
    announce.mockRestore();
  }
});
