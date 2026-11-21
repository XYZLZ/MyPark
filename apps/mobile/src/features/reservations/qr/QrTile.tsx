import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import QRCode from 'react-native-qrcode-svg';

import { SCREEN_GUTTER } from '@/design/layout';

/** The tile's inner padding (a `p-4` card) on each side. */
export const CARD_PADDING = 16;
const MAX_SIZE = 280;
const QUIET_MODULES = 4;
/** Every reservation token is 86 bytes: version 5 at level M is 37 modules wide (asserted in qr.test.tsx). */
export const QR_MODULES = 37;
const CELLS = QR_MODULES + 2 * QUIET_MODULES;

// Pure black on white in dark mode too: scanners need the contrast, so the tile never follows the theme.
const INK = '#000000';
const PAPER = '#ffffff';

/**
 * The drawing size for a window: `min(width - 2 gutters - card padding, 280)`, floored to a whole number of modules
 * (quiet zone included), so no module is anti-aliased across pixels.
 */
export function qrSize(windowWidth: number): number {
  const room = Math.min(windowWidth - 2 * SCREEN_GUTTER - 2 * CARD_PADDING, MAX_SIZE);
  return Math.max(1, Math.floor(room / CELLS)) * CELLS;
}

/**
 * The reservation QR: level M, a 4-module quiet zone, black on white. The token goes only into the drawing; the label
 * never carries it.
 */
export function QrTile({ token, size }: { token: string; size: number }) {
  const { t } = useTranslation();
  // The library's `size` includes the quiet zone, so a module is `size / CELLS` px, a whole number by `qrSize`.
  const quietZone = (QUIET_MODULES * size) / QR_MODULES;
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={t('qr.label')} className="self-center bg-white" style={{ width: size, height: size }}>
      <QRCode value={token} size={size} ecl="M" quietZone={quietZone} color={INK} backgroundColor={PAPER} />
    </View>
  );
}
