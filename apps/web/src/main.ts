// Ponto de entrada do cliente: primeiro o dicionário do idioma ativo (só ele vai para o navegador), depois o app
// (apps/web/src/app.ts), porque vários módulos chamam tr() ao carregar. Se o dicionário não carregar, fica em português.
import { getLocale, registerDictionary, type Locale } from '@habblaud/protocol/i18n';

const LOADERS: Partial<Record<Locale, () => Promise<Readonly<Record<string, string>>>>> = {
  en: () => import('@habblaud/protocol/locales/en').then((m) => m.EN),
  es: () => import('@habblaud/protocol/locales/es').then((m) => m.ES),
  fr: () => import('@habblaud/protocol/locales/fr').then((m) => m.FR),
};

const locale = getLocale();
const load = LOADERS[locale];
const dictionary = load ? load().then((d) => registerDictionary(locale, d)).catch(() => undefined) : Promise.resolve();
void dictionary.then(() => import('./app')).then((app) => app.start());
