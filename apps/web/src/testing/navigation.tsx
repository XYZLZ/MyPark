import { useLocale } from 'next-intl';
import type { ComponentProps } from 'react';
import { vi } from 'vitest';

/**
 * Test double for `@/i18n/navigation` (registered in setup.ts). The real
 * `Link` needs the Next.js router context; this one renders an anchor with the
 * locale prefix, which is what the real one produces.
 */
export function Link({
  href,
  locale,
  ...rest
}: Omit<ComponentProps<'a'>, 'href'> & { href: string | { pathname: string; query?: Record<string, string>; hash?: string }; locale?: string }) {
  const current = useLocale();
  const target = typeof href === 'string' ? { pathname: href } : href;
  const query = target.query ? `?${new URLSearchParams(target.query).toString()}` : '';
  const hash = target.hash ? `#${target.hash}` : '';
  return <a href={`/${locale ?? current}${target.pathname === '/' ? '' : target.pathname}${query}${hash}`} {...rest} />;
}

/** The one router every `useRouter()` call returns, so a test can assert on `push` and `refresh`. */
export const router = {
  push: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
  back: vi.fn(),
  forward: vi.fn(),
  prefetch: vi.fn(),
};

export const usePathname = vi.fn(() => '/');
export const useRouter = vi.fn(() => router);
export const redirect = vi.fn();
export const getPathname = vi.fn();
