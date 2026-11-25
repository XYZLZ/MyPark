'use client';

import { useTranslations } from 'next-intl';
import { usePathname } from '@/i18n/navigation';
import { currentHref, currentKey, navItems } from './nav-items';

/** The header's page title: the active nav section (its child's name inside a group). Pages own the `h1`. */
export function AdminPageTitle() {
  const t = useTranslations('common.nav');
  const pathname = usePathname();
  const items = navItems('admin');
  const href = currentHref(pathname, items);
  const leaf = items.flatMap((item) => item.children ?? [item]).find((item) => item.href === href);
  const key = leaf?.key ?? currentKey(pathname, items);

  return <p className="text-xl font-extrabold text-brand-navy">{key ? t(key) : t('adminHome')}</p>;
}
