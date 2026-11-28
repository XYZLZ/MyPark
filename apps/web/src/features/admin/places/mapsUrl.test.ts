import { describe, expect, test } from 'vitest';
import { hasUnsafeText, isValidMapsUrl } from './mapsUrl';

const HOST = 'https://www.google.com/maps/';

/**
 * The table of `TestValidMapsURL` in apps/server/internal/features/overflow/mapurl_test.go, in the
 * same order, then the cases that only this port needs (marked). Change both together: the client
 * must accept and refuse exactly what the server does.
 */
const CASES: ReadonlyArray<readonly [string, boolean]> = [
  ['https://maps.app.goo.gl/abc', true],
  ['https://www.google.com/maps/place/x', true],
  ['https://google.com/maps?q=1,2', true],
  ['https://maps.google.com/?q=a', true],
  ['https://goo.gl/maps/abc', true],
  ['https://www.google.com.do/maps/place/Zona+Colonial', true],
  ['https://google.com.do/maps', true],
  ['https://maps.google.com/?q=18.47,-69.88', true],
  ['https://maps.google.com/maps?q=x', true],
  ['https://maps.google.com/maps/place/x', true],
  ['https://maps.google.com/anything/at/all', false],
  ['https://maps.google.com//url?q=https://evil.example', false],
  ['https://maps.google.com///url?q=https://evil.example', false],
  ['https://maps.google.com/URL?q=https://evil.example', false],
  ['https://maps.google.com/u/0/url?q=https://evil.example', false],
  ['https://maps.google.com/search?q=x', false],
  ['https://www.google.com//maps', false],
  ['https://www.google.com/maps//x', false],
  ['https://maps.app.goo.gl/x?y=z', true],
  ['https://google.com.do/maps?q=a', true],
  ['HTTPS://WWW.GOOGLE.COM/maps/place/x', true],
  ['https://maps.google.com/url?q=https://evil.example', false],
  ['https://maps.google.com/url/x', false],
  ['https://www.google.com/%6Daps/x', false],
  ["https://www.google.com/maps/it's", false],
  ['https://goo.gl/abc', false],
  ['https://goo.gl/maps', false],
  ['https://www.google.com/url?q=https://evil.example', false],
  ['https://www.google.com/', false],
  ['https://www.google.com/mapsx', false],
  ['https://www.google.com.do/search?q=x', false],
  ['https://www.google.com/maps/../url?q=https://evil.example', false],
  ['https://www.google.com/maps/%2e%2e/url', false],
  ['https://www.google.com/maps"onmouseover=alert(1)', false],
  ['https://www.google.com/maps/<script>', false],
  ['https://www.google.com/maps/%0d%0aSet-Cookie:x', false],
  ['https://www.google.com/maps/%0A', false],
  ['http://www.google.com/maps', false],
  ['javascript:alert(1)', false],
  ['ftp://maps.google.com/x', false],
  ['https://evil.com/maps', false],
  ['https://google.com.evil.com/maps', false],
  ['https://www.google.com@evil.com/maps', false],
  ['https://evil.com@www.google.com/maps', false],
  ['https://www.google.com:8443/maps', false],
  ['https://www.google.com\@evil.com/', false],
  ['https://www.google.com/a b', false],
  ['https://www.google.com/a\nb', false],
  ['//www.google.com/maps', false],
  ['', false],
  [HOST + 'a'.repeat(500 - HOST.length), true],
  [HOST + 'a'.repeat(501 - HOST.length), false],
  // The cases added to mapurl_test.go for the canonical-path rule (same order).
  ['https://www.google.com/maps/place/Parque+Colon/@18.4729,-69.8843,17z/data=!3m1!4b1!4m6!3m5', true],
  ['https://www.google.com/maps/place/Foo+(Bar)/@18.4,-69.8,17z', true],
  ['https://www.google.com/maps/dir/Parque+Colon/Zona+Colonial/@18.4,-69.8,15z/data=*21m2', true],
  ['https://www.google.com/maps/place/a[b]c|d', true],
  ['https://www.google.com/maps/place/Catedral é', false],
  ['https://www.google.com/maps/place/Catedral%20%C3%A9', true],
  ['https://www.google.com/maps/place/Catedralé', true],
  ['https://www.google.com/maps/a%2Cb%3Fc%25', true],
  ['https://www.google.com/maps/%6daps', false],
  ['https://www.google.com/maps/%6Daps/x', false],
  ['https://www.google.com/maps/%2f', false],
  ['https://www.google.com/maps%2Fx', false],
  ['https://www.google.com/maps/%2E%2E/url', false],
  ['https://www.google.com/maps/%2e', false],
  ['https://www.google.com/maps/%7E', false],
  ['https://www.google.com/maps/%zz', false],
  ['https://www.google.com/maps/(a"b)', false],
  ["https://www.google.com/maps/(a'b)", false],
  ['https://www.google.com/maps/(<b)', false],
  ['https://www.google.com/maps/(a)//b', false],
  ['https://www.google.com/maps/(a)/../url', false],
  ['https://www.google.com/maps/dir//Parque/@18.4,-69.8', false],
  // Beyond the Go table: what Go's net/url does that a `new URL` check would get wrong.
  ['https://www.google.com/maps/Zona%20Colonial', true],
  ['https://www.google.com/maps/Zona%20Colonial?x=1#frag', true],
  ['https://www.google.com/maps/%c3%a9', false], // lower-case hex is not canonical
  ['https://www.google.com/maps/%C3%A9', true],
  ['https://www.google.com/maps/é', true], // raw non-ASCII: the server stores it escaped
  ['https://www.google.com/maps/Foo(Bar)', true], // raw '(' is fine: the stored form is escaped
  ['https://www.google.com/maps/a%3Fb', true],
  ['https://www.google.com/maps/%zz', false],
  ['https://www.google.com/maps/a%', false],
  ['https://www.google.com/maps/a%25', true],
  ['https://www.google.com/maps/%41', false],
  ['https://www.google.com/maps/%2F', false],
  ['https://www.google.com/maps/./x', false],
  ['https://www.google.com/maps/x/..', false],
  ['https://www.google.com/maps/..x', true],
  ['https://www.google.com/MAPS/place/x', true],
  ['https://www.google.com/Maps//x', false],
  ['https://maps.google.com', false],
  ['https://maps.google.com?q=1', false],
  ['https://maps.app.goo.gl', true],
  ['https://maps.app.goo.gl?x=1', true],
  ['https://maps.app.goo.gl/x#frag%zz', false],
  ['https://maps.app.goo.gl/x#frag%41', true],
  ['https://maps.app.goo.gl/x#a(b)*!', true],
  ['https://maps.app.goo.gl/x#é', true],
  [`https://maps.app.goo.gl/${'a'.repeat(300)}#${'é'.repeat(40)}`, false], // each é is written back as 6 characters
  [`https://maps.app.goo.gl/${'a'.repeat(300)}#${'é'.repeat(25)}`, true],
  ['https://maps.app.goo.gl/x?', true],
  ['https://maps.app.goo.gl/x#', true],
  ['https://maps.app.goo.gl/x?a=b?c', true],
  ['https://maps.app.goo.gl/x\ty', false],
  ['https://maps.app.goo.gl/x\u00a0y', false],
  ['https://maps.app.goo.gl/x\u2028y', false],
  ['https://maps.app.goo.gl/x\u0085y', false],
  ['https://maps.app.goo.gl/x\u007fy', false],
  ['https://maps.app.goo.gl/x%00', false],
  ['https://maps.app.goo.gl/x%0D', false],
  ['https://maps.app.goo.gl/%22', true], // canonical encoded quote: Go accepts it
  ['https://maps.app.goo.gl/%5C', true],
  ['https://maps.app.goo.gl:443/x', false],
  ['https://maps.app.goo.gl:/x', false],
  ['https://maps.app.goo.gl./x', false],
  ['https:/maps.app.goo.gl/x', false],
  ['https:maps.app.goo.gl/x', false],
  ['https://', false],
  ['httpss://maps.app.goo.gl/x', false],
  [' https://maps.app.goo.gl/x', false],
];

describe('isValidMapsUrl', () => {
  test.each(CASES)('%j is %s', (raw, want) => {
    expect(isValidMapsUrl(raw)).toBe(want);
  });
});

describe('hasUnsafeText', () => {
  test.each([
    ['Parqueo Plaza', false],
    ['Calle Hostos 120, Zona Colonial', false],
    ['Árbol ñandú', false],
    ['a\nb', true],
    ['a\tb', true],
    ['a\u0000b', true],
    ['a\u007fb', true],
    ['a\u0085b', true],
    ['a\u2028b', true],
    ['a\u2029b', true],
    ['a\u202ab', true],
    ['a\u202eb', true],
    ['a\u2066b', true],
    ['a\u2069b', true],
    ['a\u202fb', false], // narrow no-break space is not a bidi control
    ['a\u200bb', false],
  ])('%j is %s', (value, want) => {
    expect(hasUnsafeText(value)).toBe(want);
  });
});
