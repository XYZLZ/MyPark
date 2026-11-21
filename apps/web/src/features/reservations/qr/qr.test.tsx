import { reservationQrFixture } from '@mypark/contracts/fixtures';
import { screen } from '@testing-library/react';
import QRCode from 'qrcode';
import { describe, expect, test } from 'vitest';
import { renderWithProviders } from '@/testing/render';
import { QrCode } from './QrCode';

const TOKEN = reservationQrFixture.token;

describe('QrCode', () => {
  test('draws one path and never renders the token as text', () => {
    const { container } = renderWithProviders(<QrCode token={TOKEN} />);
    expect(container.querySelectorAll('path')).toHaveLength(1);
    expect(container.innerHTML).not.toContain(TOKEN);
    expect(screen.getByRole('img', { name: 'QR de tu reserva' })).toBeInTheDocument();
  });

  test('the matrix has the golden module count for the fixture token at level M', () => {
    // 86 bytes at level M need version 5: 17 + 4 * 5 = 37 modules, plus a 4-module quiet zone each side.
    // The literal is the cross-client contract (the mobile smoke test asserts the same 37).
    expect(QRCode.create(TOKEN, { errorCorrectionLevel: 'M' }).modules.size).toBe(37);
    const { container } = renderWithProviders(<QrCode token={TOKEN} />);
    expect(container.querySelector('svg')?.getAttribute('viewBox')).toBe('0 0 45 45');
  });
});
