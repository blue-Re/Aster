import { useCallback, useEffect, useMemo, type ReactNode } from 'react';
import i18n from 'i18next';
import { initReactI18next, useTranslation } from 'react-i18next';
import zhCN, { type TranslationKey } from '../locales/zh-CN';
import enUS from '../locales/en-US';
import { getPref, setPref } from '../state/prefs';

export type Lang = 'zh' | 'en';

function preferredLang(): Lang {
  return getPref('lang') === 'en' ? 'en' : 'zh';
}

if (!i18n.isInitialized) {
  void i18n.use(initReactI18next).init({
    resources: {
      zh: { translation: zhCN },
      en: { translation: enUS },
    },
    lng: preferredLang(),
    fallbackLng: 'zh',
    keySeparator: false,
    nsSeparator: false,
    initAsync: false,
    returnEmptyString: true,
    interpolation: {
      escapeValue: false,
      prefix: '{',
      suffix: '}',
    },
    react: { useSuspense: false },
  });
}

export { i18n };
export type { TranslationKey };

export function translate(key: TranslationKey, vars?: Record<string, string | number>): string {
  return (i18n.t as unknown as (key: string, options?: Record<string, unknown>) => unknown)(key, vars) as string;
}

type I18nValue = {
  lang: Lang;
  setLang: (lang: Lang) => void;
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
};

export function I18nProvider({ children }: { children: ReactNode }) {
  const { i18n: instance } = useTranslation();
  const lang: Lang = instance.resolvedLanguage === 'en' ? 'en' : 'zh';

  useEffect(() => {
    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
    void window.desktopRuntime?.setLanguage?.(lang)?.catch(() => undefined);
  }, [lang]);

  return children;
}

export function useI18n(): I18nValue {
  const { t: i18nextT, i18n: instance } = useTranslation();
  const lang: Lang = instance.resolvedLanguage === 'en' ? 'en' : 'zh';

  const setLang = useCallback(
    (next: Lang) => {
      setPref('lang', next);
      void instance.changeLanguage(next);
    },
    [instance],
  );

  const t = useCallback(
    (key: TranslationKey, vars?: Record<string, string | number>) =>
      (i18nextT as unknown as (key: string, options?: Record<string, unknown>) => unknown)(key, vars) as string,
    [i18nextT],
  );

  return useMemo<I18nValue>(() => ({ lang, setLang, t }), [lang, setLang, t]);
}

export function localeFor(lang: Lang): string {
  return lang === 'en' ? 'en-US' : 'zh-CN';
}

export function joinList(values: string[], lang: Lang, separator = lang === 'en' ? ', ' : '、'): string {
  return values.join(separator);
}
