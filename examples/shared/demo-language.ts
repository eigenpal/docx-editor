// The demo's interface language: the `?lang=` URL parameter, shared by the React and Vue
// examples. The settings panel switches it; a right-to-left catalog mirrors the interface.
import { catalogDirection, type LocaleCode } from '@docx-editor.dev/i18n';
import { demoCatalog, demoLanguage } from './demo-catalog';
export { demoCatalog, demoLanguage };

/** Catalogs offered by the demo, named in their own language. */
export const DEMO_LANGUAGES: ReadonlyArray<{ readonly code: LocaleCode; readonly name: string }> = [
  { code: 'en', name: 'English' },
  { code: 'ar', name: 'العربية' },
  { code: 'de', name: 'Deutsch' },
  { code: 'es', name: 'Español' },
  { code: 'fr', name: 'Français' },
  { code: 'he', name: 'עברית' },
  { code: 'hi', name: 'हिन्दी' },
  { code: 'id', name: 'Bahasa Indonesia' },
  { code: 'it', name: 'Italiano' },
  { code: 'ja', name: '日本語' },
  { code: 'pl', name: 'Polski' },
  { code: 'pt-BR', name: 'Português (Brasil)' },
  { code: 'tr', name: 'Türkçe' },
  { code: 'zh-CN', name: '简体中文' },
];

/**
 * The regional `locale` for Root: the interface language, or none for English so the
 * defaults (en-US dates, inch measurements) stay as they are.
 */
export function demoLocale(code: LocaleCode = demoLanguage()): string | undefined {
  return code === 'en' ? undefined : code;
}

/** The direction for the demo wrapper and new documents. */
export function demoDirection(): 'ltr' | 'rtl' {
  return catalogDirection(demoCatalog) ?? 'ltr';
}

/** Open the demo again in `code`. The editor reads the catalog when it mounts. */
export function switchDemoLanguage(code: LocaleCode): void {
  const url = new URL(globalThis.location.href);
  if (code === 'en') url.searchParams.delete('lang');
  else url.searchParams.set('lang', code);
  globalThis.location.assign(url.toString());
}
