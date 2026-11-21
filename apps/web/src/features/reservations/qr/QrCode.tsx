import QRCode from 'qrcode';
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';

const QUIET_ZONE = 4;
/** CSS pixels per module. A whole number keeps every module the same width for a barrier scanner. */
const MODULE_PX = 5;

/** One `h1v1` square per dark module, as a single path. */
function modulesPath(token: string): { path: string; size: number } {
  const { modules } = QRCode.create(token, { errorCorrectionLevel: 'M' });
  const parts: string[] = [];
  for (let y = 0; y < modules.size; y++) {
    for (let x = 0; x < modules.size; x++) {
      if (modules.get(x, y)) parts.push(`M${x + QUIET_ZONE} ${y + QUIET_ZONE}h1v1h-1z`);
    }
  }
  return { path: parts.join(''), size: modules.size + QUIET_ZONE * 2 };
}

/**
 * The reservation QR on a white tile, drawn at level M with a 4-module quiet zone (M3C-6).
 * Drawn at a whole number of pixels per module (37 modules + quiet zone = 45 x 5 = 225 px for the fixture),
 * so the scanner sees uniform modules; it is never scaled with the container.
 * The token is encoded into the picture only: it is never text, a title or HTML.
 */
export function QrCode({ token, modulePx = MODULE_PX }: { token: string; modulePx?: number }) {
  const t = useTranslations('qr');
  const { path, size: view } = useMemo(() => modulesPath(token), [token]);
  const size = view * modulePx;
  return (
    <svg
      role="img"
      aria-label={t('label')}
      viewBox={`0 0 ${view} ${view}`}
      width={size}
      height={size}
      shapeRendering="crispEdges"
      className="mx-auto block max-w-none rounded-panel bg-white"
    >
      <path d={path} fill="#000" />
    </svg>
  );
}
