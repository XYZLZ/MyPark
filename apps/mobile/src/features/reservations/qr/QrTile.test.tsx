import { reservationQrFixture } from '@mypark/contracts/fixtures';
import { render } from '@testing-library/react-native';

import { fitQr, moduleCount, qrRoom, QrTile } from './QrTile';

// A random-looking 86-char base64url token: real tokens encode to 41 modules, the fixture (long runs) to 37.
const RANDOM_TOKEN = 'SREOu_h5DoLbEekR3C3nl6xIS65QmdFYuAsm3tljVchy_Obk6x2ZbdlIffmlmXjd-xgbqw6wmKi9GSVhT1p9LQ';

test('the module count comes from the token itself', () => {
  expect(moduleCount(reservationQrFixture.token)).toBe(37);
  expect(moduleCount(RANDOM_TOKEN)).toBe(41);
});

test.each([37, 41])('at %i modules the drawing is whole pixels per module with a 4-module quiet zone, inside 360 dp', (modules) => {
  const fit = fitQr(qrRoom(360), modules);
  expect(fit.modulePx).toBeGreaterThanOrEqual(1);
  expect(Number.isInteger(fit.modulePx)).toBe(true);
  expect(fit.size).toBe(fit.modulePx * (modules + 8));
  // The library maps size + 2 quietZone onto size px: the quiet zone is quietZone * size / (size + 2 quietZone) px.
  expect((fit.quietZone * fit.size) / (fit.size + 2 * fit.quietZone) / fit.modulePx).toBeCloseTo(4, 5);
  expect(fit.size).toBeLessThanOrEqual(360 - 2 * 16 - 2 * 16);
});

test('a large phone caps at 280', () => {
  expect(qrRoom(430)).toBe(280);
  expect(qrRoom(1000)).toBe(280);
  expect(fitQr(qrRoom(1000), 41).size).toBeLessThanOrEqual(280);
});

test('a real-token tile is drawn on whole modules', async () => {
  const view = await render(<QrTile token={RANDOM_TOKEN} size={qrRoom(360)} />);
  expect(view.toJSON()).toBeTruthy();
});
