import { createInstance, type i18n as I18n } from 'i18next';
import { initReactI18next } from 'react-i18next';

import en from './locales/en.json';
import esDO from './locales/es-DO.json';
import { DEFAULT_LANGUAGE, type AppLanguage } from './pickLanguage';

export { DEFAULT_LANGUAGE, SUPPORTED_LANGUAGES, pickLanguage, type AppLanguage } from './pickLanguage';

export const resources = {
  'es-DO': { translation: esDO },
  en: { translation: en },
} as const;

const PLURAL_SEPARATOR = '_';

/**
 * i18next looks up `<key>_<category>` and then the bare key, never `_other`. es-DO has a `many` category (1e6) the
 * locale files do not spell out, so every missing `_zero`/`_two`/`_few`/`_many` next to an `_other` gets its text.
 */
function withOtherFallback(messages: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(messages)) {
    out[key] = typeof value === 'object' && value !== null ? withOtherFallback(value as Record<string, unknown>) : value;
  }
  for (const [key, value] of Object.entries(messages)) {
    if (!key.endsWith(`${PLURAL_SEPARATOR}other`)) continue;
    const base = key.slice(0, -'other'.length);
    for (const category of ['zero', 'two', 'few', 'many']) if (!(base + category in out)) out[base + category] = value;
  }
  return out;
}

const runtimeResources = Object.fromEntries(
  Object.entries(resources).map(([lang, { translation }]) => [lang, { translation: withOtherFallback(translation) }]),
);

/** Creates a ready-to-use i18next instance. Resources are bundled, so init is synchronous. */
export function initI18n(lang: AppLanguage): I18n {
  const instance = createInstance();
  void instance.use(initReactI18next).init({
    resources: runtimeResources,
    pluralSeparator: PLURAL_SEPARATOR,
    lng: lang,
    fallbackLng: DEFAULT_LANGUAGE,
    supportedLngs: Object.keys(resources),
    initAsync: false,
    interpolation: { escapeValue: false },
    returnNull: false,
  });
  return instance;
}
