import { reservationQrFixture } from '@mypark/contracts/fixtures';
import { render } from '@testing-library/react-native';
import QRCode from 'qrcode';
import QRCodeSvg from 'react-native-qrcode-svg';

test('react-native-qrcode-svg renders under jest', async () => {
  await expect(render(<QRCodeSvg value={reservationQrFixture.token} ecl="M" />)).resolves.toBeDefined();
});

test('the token encodes to the same 37 modules as the web client', () => {
  // Same literal as apps/web qr.test.tsx: 86 bytes at level M need version 5 (17 + 4 * 5).
  expect(QRCode.create(reservationQrFixture.token, { errorCorrectionLevel: 'M' }).modules.size).toBe(37);
});

test('Intl formats in America/Santo_Domingo (Hermes ships Intl)', () => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Santo_Domingo',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date('2026-11-30T13:03:00Z'));
  expect(parts).toBe('09:03');
});
