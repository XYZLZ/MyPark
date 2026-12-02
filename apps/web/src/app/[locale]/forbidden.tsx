import { useTranslations } from 'next-intl';
import { SiteHeader } from '@/components/SiteHeader';
import { buttonClass } from '@/components/ui/Button';
import { LanguageSwitch } from '@/components/ui/LanguageSwitch';
import { LogoutButtons } from '@/features/profile/LogoutButtons';
import { Link } from '@/i18n/navigation';

// Rendered with a real 403 when a guard calls forbidden() (CC-7). Role-neutral: a shared desk
// device lands here with whichever account was signed in, so it can sign out and switch.
export default function Forbidden() {
  const common = useTranslations('common');
  const t = useTranslations('forbidden');

  return (
    <>
      <SiteHeader appName={common('appName')} languageSwitch={<LanguageSwitch />} />
      <main id="main" className="mx-auto flex w-full max-w-xl flex-1 flex-col items-start gap-4 px-4 py-16">
        <h1 className="text-2xl font-bold text-balance">{t('title')}</h1>
        <p className="text-ink-muted">{t('body')}</p>
        <div className="flex flex-wrap items-center gap-3">
          <Link href="/" className={buttonClass('primary')}>
            {t('backHome')}
          </Link>
          <LogoutButtons scope="this" />
        </div>
      </main>
    </>
  );
}
