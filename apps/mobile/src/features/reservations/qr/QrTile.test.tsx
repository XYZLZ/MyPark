import { reservationQrFixture } from '@mypark/contracts/fixtures';
import QRCode from 'qrcode';

import { QR_MODULES, qrSize } from './QrTile';

test('the QR fits the inner width at 360 dp, on whole modules', () => {
  const size = qrSize(360);
  expect(size).toBeLessThanOrEqual(360 - 2 * 16 - 2 * 16);
  expect(size % (QR_MODULES + 8)).toBe(0);
});

test('a large phone caps at 280', () => {
  expect(qrSize(430)).toBeLessThanOrEqual(280);
  expect(qrSize(1000)).toBeLessThanOrEqual(280);
});

test('the module count is the one the token encodes to', () => {
  expect(QRCode.create(reservationQrFixture.token, { errorCorrectionLevel: 'M' }).modules.size).toBe(QR_MODULES);
});
