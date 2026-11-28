/**
 * Client mirror of the server's maps-link check (apps/server/internal/features/overflow/mapurl.go).
 * The server stays the authority: this is UX, so a refused link is caught before it is sent.
 * It is a port of `normalizeMapsURL` and Go's `net/url` parsing, not a use of `new URL`, because
 * the two parsers disagree on backslashes, tabs, encoded paths and more. `mapsUrl.test.ts` holds
 * the table of `mapurl_test.go`; change both together.
 */

/** The longest pasted maps link (the column check). Counted in code points, as the server does. */
export const MAX_MAPS_URL = 500;

const HOSTS: ReadonlySet<string> = new Set([
  'google.com',
  'www.google.com',
  'maps.google.com',
  'google.com.do',
  'www.google.com.do',
  'maps.app.goo.gl',
  'goo.gl',
]);

/** Whitespace, control characters and the characters that break out of an attribute or a header. */
const FORBIDDEN_CHARS = /[\p{White_Space}\p{Cc}\\"'<>]/u;
const ENCODED_CR_LF_NUL = /%0d|%0a|%00/i;
const URL_PARTS = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(?:#(.*))?$/s;

const HEX = /^[0-9A-Fa-f]{2}$/;
const UPPER_HEX = '0123456789ABCDEF';
const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Go's `url.unescape`: the decoded bytes, or null for a `%` not followed by two hex digits. */
function unescape(raw: string): number[] | null {
  const bytes = [...encoder.encode(raw)];
  const out: number[] = [];
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] !== 0x25) {
      out.push(bytes[i]!);
      continue;
    }
    const pair = String.fromCharCode(bytes[i + 1] ?? 0, bytes[i + 2] ?? 0);
    if (!HEX.test(pair)) return null;
    out.push(parseInt(pair, 16));
    i += 2;
  }
  return out;
}

type Mode = 'path' | 'fragment';

/** Go's `shouldEscape` for a path or a fragment. */
function shouldEscape(c: number, mode: Mode): boolean {
  const ch = String.fromCharCode(c);
  if (/[A-Za-z0-9]/.test(ch) || '-_.~'.includes(ch)) return false;
  if ('$&+,/:;=?@'.includes(ch)) return mode === 'path' ? ch === '?' : false;
  if (mode === 'fragment' && '!()*'.includes(ch)) return false;
  return true;
}

/** Go's `url.escape`: percent-encodes every byte that must be, with upper-case hex. */
function escapeBytes(bytes: readonly number[], mode: Mode): string {
  let out = '';
  for (const c of bytes) out += shouldEscape(c, mode) ? `%${UPPER_HEX[c >> 4]}${UPPER_HEX[c & 15]}` : String.fromCharCode(c);
  return out;
}

/** Go's `validEncoded`: whether the raw text can be written back unchanged. */
function validEncoded(raw: string, mode: Mode): boolean {
  for (const ch of raw) {
    if ("!$&'()*+,;=:@[]%".includes(ch)) continue;
    const code = ch.codePointAt(0)!;
    if (code > 0x7f || shouldEscape(code, mode)) return false;
  }
  return true;
}

/**
 * Whether every %XX of a path is one Go would write: upper-case hex, and not an escape of an
 * unreserved character or "/". Such an escape could hide a slash, a dot or a letter of /maps from
 * the checks on the decoded path.
 */
function canonicalEscapes(rawPath: string): boolean {
  for (const [, hex] of rawPath.matchAll(/%([0-9A-Fa-f]{2})/g)) {
    if (/[a-f]/.test(hex!)) return false;
    if (/[A-Za-z0-9_.~/-]/.test(String.fromCharCode(parseInt(hex!, 16)))) return false;
  }
  return true;
}

/** `mapsPathOK`: the paths each host may serve, compared on the lower-cased decoded path. */
function pathAllowed(host: string, rawPath: string): boolean {
  const path = rawPath.toLowerCase();
  if (path.includes('//')) return false;
  const mapsPath = path === '/maps' || path.startsWith('/maps/');
  switch (host) {
    case 'maps.app.goo.gl':
      return true;
    case 'maps.google.com':
      return path === '/' || mapsPath;
    case 'goo.gl':
      return path.startsWith('/maps/');
    default:
      return mapsPath;
  }
}

const length = (text: string) => [...text].length;

/**
 * Whether `raw` is a link the server accepts. The server trims the value and treats an empty one as
 * "no link"; this returns true for neither: callers handle the empty case before.
 */
export function isValidMapsUrl(raw: string): boolean {
  if (raw === '' || length(raw) > MAX_MAPS_URL) return false;
  if (FORBIDDEN_CHARS.test(raw) || ENCODED_CR_LF_NUL.test(raw)) return false;

  const parts = URL_PARTS.exec(raw);
  if (!parts || parts[1]!.toLowerCase() !== 'https') return false;
  const host = parts[2]!.toLowerCase();
  if (!HOSTS.has(host)) return false;

  // Raw characters Go would escape ("!", "(", "[", non-ASCII ...) are fine: the server stores the
  // canonical form, which decodes to the path checked here. Only an escape Go would not write is refused.
  const rawPath = parts[3]!;
  const decoded = unescape(rawPath);
  if (!decoded || !canonicalEscapes(rawPath)) return false;
  const path = decoder.decode(new Uint8Array(decoded));
  if (path.split('/').some((segment) => segment === '.' || segment === '..')) return false;
  if (!pathAllowed(host, path)) return false;

  // The fragment is decoded too (a bad escape is a parse error) and written back escaped, which can be longer.
  let fragment = '';
  const rawFragment = parts[5] ?? '';
  if (rawFragment !== '') {
    const bytes = unescape(rawFragment);
    if (!bytes) return false;
    fragment = `#${validEncoded(rawFragment, 'fragment') ? rawFragment : escapeBytes(bytes, 'fragment')}`;
  }
  return length(`https://${host}${validEncoded(rawPath, 'path') ? rawPath : escapeBytes(decoded, 'path')}${parts[4] ?? ''}${fragment}`) <= MAX_MAPS_URL;
}

/** Control characters, U+2028 and U+2029, and the bidi controls: refused in the name and the address. */
const UNSAFE_TEXT = /[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u;

export const hasUnsafeText = (value: string) => UNSAFE_TEXT.test(value);
export const codePoints = length;
