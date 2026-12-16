// This file runs on the initial route. Keep its imports type-only until a user
// chooses a language so the English strings stay with the editor.
import type { LocaleCode, Translations } from '@docx-editor.dev/i18n';

// Keep the full set of supported URL codes, including those outside the menu.
// Literal subpaths let Vite download just the requested catalog.
const catalogs = {
  ar: () => import('@docx-editor.dev/i18n/ar'),
  de: () => import('@docx-editor.dev/i18n/de'),
  es: () => import('@docx-editor.dev/i18n/es'),
  fr: () => import('@docx-editor.dev/i18n/fr'),
  he: () => import('@docx-editor.dev/i18n/he'),
  hi: () => import('@docx-editor.dev/i18n/hi'),
  id: () => import('@docx-editor.dev/i18n/id'),
  it: () => import('@docx-editor.dev/i18n/it'),
  ja: () => import('@docx-editor.dev/i18n/ja'),
  pl: () => import('@docx-editor.dev/i18n/pl'),
  'pt-BR': () => import('@docx-editor.dev/i18n/pt-BR'),
  ru: () => import('@docx-editor.dev/i18n/ru'),
  tr: () => import('@docx-editor.dev/i18n/tr'),
  'zh-CN': () => import('@docx-editor.dev/i18n/zh-CN'),
} satisfies Record<Exclude<LocaleCode, 'en'>, () => Promise<{ default: Translations }>>;

/** The language the URL asks for, or English for a missing or unknown code. */
export function demoLanguage(): LocaleCode {
  const code = new URLSearchParams(globalThis.location?.search ?? '').get('lang') ?? '';
  return Object.hasOwn(catalogs, code) ? (code as LocaleCode) : 'en';
}

// A language change navigates to a new page. The two demos read this page's
// catalog at render time, after both concurrent imports have completed.
export let demoCatalog: Translations | undefined;

export async function loadDemoEditor<T>(editor: Promise<T>): Promise<T> {
  const language = demoLanguage();
  if (language === 'en') return editor;
  const [component, catalog] = await Promise.all([editor, catalogs[language]()]);
  demoCatalog = catalog.default;
  return component;
}
