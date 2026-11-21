import QRCode from 'qrcode';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import QRCodeSvg from 'react-native-qrcode-svg';

import { SCREEN_GUTTER } from '@/design/layout';

/** The tile's inner padding (a `p-4` card) on each side. */
export const CARD_PADDING = 16;
const MAX_SIZE = 280;
const QUIET_MODULES = 4;

// Pure black on white in dark mode too: scanners need the contrast, so the tile never follows the theme.
const INK = '#000000';
const PAPER = '#ffffff';

/**
 * The matrix width for a token at level M. It depends on the token: 86 base64url characters need version 5 (37 modules) or
 * version 6 (41), so the grid is read from the same encoder `react-native-qrcode-svg` draws with (`qrcode`, declared here too).
 */
export function moduleCount(token: string): number {
  return QRCode.create(token, { errorCorrectionLevel: 'M' }).modules.size;
}

/** The room the QR may take: `min(width - 2 gutters - card padding, 280)`. */
export function qrRoom(windowWidth: number): number {
  return Math.min(windowWidth - 2 * SCREEN_GUTTER - 2 * CARD_PADDING, MAX_SIZE);
}

/**
 * Fits a matrix of `modules` into `room`: a whole number of pixels per module (quiet zone included), so no module is
 * anti-aliased across pixels. `quietZone` is in the library's units: it maps `size + 2 quietZone` onto `size`, so with
 * `quietZone = 4 size / modules` a module is exactly `size / (modules + 8)` px and the quiet zone is 4 modules.
 */
export function fitQr(room: number, modules: number): { size: number; modulePx: number; quietZone: number } {
  const cells = modules + 2 * QUIET_MODULES;
  const modulePx = Math.max(1, Math.floor(room / cells));
  const size = modulePx * cells;
  return { size, modulePx, quietZone: (QUIET_MODULES * size) / modules };
}

/**
 * The reservation QR: level M, a 4-module quiet zone, black on white, on whole pixels per module. `size` is the room it may
 * take (see `qrRoom`). The token goes only into the drawing; the label never carries it.
 */
export function QrTile({ token, size: room }: { token: string; size: number }) {
  const { t } = useTranslation();
  const { size, quietZone } = useMemo(() => fitQr(room, moduleCount(token)), [room, token]);
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={t('qr.label')} className="self-center bg-white" style={{ width: size, height: size }}>
      <QRCodeSvg value={token} size={size} ecl="M" quietZone={quietZone} color={INK} backgroundColor={PAPER} />
    </View>
  );
}
