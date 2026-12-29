import en from '../locales/en.json' with { type: 'json' };
import zhCN from '../locales/zh-CN.json' with { type: 'json' };
import zhTW from '../locales/zh-TW.json' with { type: 'json' };
import ja from '../locales/ja.json' with { type: 'json' };
import ko from '../locales/ko.json' with { type: 'json' };

const catalogs = { 'zh-CN': zhCN, 'zh-TW': zhTW, en, ja, ko } satisfies Record<string, typeof en>;
export type Locale = keyof typeof catalogs;
export const supportedLocales = Object.keys(catalogs) as Locale[];
export type LanguagePreference = 'system' | Locale;
export type MessageKey = keyof typeof en;

export function resolveLocale(languages: readonly string[]): Locale {
  for (const tag of languages) {
    if (!tag) continue;
    const name = tag.trim().replaceAll('_', '-').toLowerCase();
    if (name === 'zh-chs') return 'zh-CN';
    if (name === 'zh-cht') return 'zh-TW';
    try {
      const { language, script, region } = new Intl.Locale(name);
      if (language === 'zh') {
        if (script === 'Hans') return 'zh-CN';
        if (script === 'Hant' || region === 'TW' || region === 'HK' || region === 'MO') return 'zh-TW';
        return 'zh-CN';
      }
      if (language === 'en' || language === 'ja' || language === 'ko') return language;
    } catch { /* Skip malformed language tags. */ }
  }
  return 'en';
}

const browserLocale = () => resolveLocale(globalThis.navigator?.languages?.length
  ? navigator.languages : [globalThis.navigator?.language]);
export let locale = browserLocale();
const storageKey = 'plymotion.language.v1';
let preference: LanguagePreference = 'system';
export const languagePreference = () => preference;
export const currentLocale = () => locale;
export function languageName(language: Locale) {
  const catalog = catalogs[language];
  return catalog['language.native'];
}
export const isLocale = (value: unknown): value is Locale => typeof value === 'string' && Object.hasOwn(catalogs, value);
const listeners = new Set<() => void>();
const preferenceListeners = new Set<() => void>();
export function subscribeLocale(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function subscribePreference(listener: () => void) {
  preferenceListeners.add(listener);
  return () => { preferenceListeners.delete(listener); };
}

// Keep shared, fixed-shape label tables referentially stable. Refresh them before
// any window or panel reads the new language, including derived shortcut labels.
const tables = new Set<() => void>();
export function localizedTable<T extends object>(build: () => T): T {
  const table = build();
  tables.add(() => Object.assign(table, build()));
  return table;
}

function applyLocale(next: Locale) {
  document.documentElement.lang = next;
  if (locale === next) return;
  locale = next;
  for (const refresh of tables) refresh();
  for (const listener of listeners) listener();
}

// Previews receive only the effective language, never write preferences.
export { applyLocale as syncPreviewLocale };

let request = 0;
async function selectLanguage(choice: LanguagePreference) {
  const id = ++request;
  if (preference !== choice) {
    preference = choice;
    for (const listener of preferenceListeners) listener();
  }
  const desktop = window.__TAURI__?.core;
  let detected = browserLocale();
  if (typeof desktop?.invoke === 'function') {
    try {
      const language = await desktop.invoke<string>('application_locale', { browserLocale: detected, preference: choice });
      if (language) detected = resolveLocale([language]);
    } catch { /* The webview still provides a language when the native API is unavailable. */ }
  }
  if (id === request) applyLocale(choice === 'system' ? detected : choice);
}

export async function initializeLocale() {
  let stored: string | null = null;
  try { stored = localStorage.getItem(storageKey); } catch { /* Use the system language. */ }
  await selectLanguage(isLocale(stored) ? stored : 'system');
  if (!new URLSearchParams(location.search).has('preview')) {
    window.addEventListener('languagechange', () => {
      if (preference === 'system') void selectLanguage('system');
    });
  }
}

export async function setLanguagePreference(choice: LanguagePreference) {
  let saved = true;
  try { localStorage.setItem(storageKey, choice); } catch { saved = false; }
  await selectLanguage(choice);
  return saved;
}

export function tr(key: MessageKey, params?: Readonly<Record<string, unknown>>): string {
  const message = catalogs[locale][key];
  if (!params) return message;
  return message.replace(/\{(\w+)\}/g, (_, name: string) => String(params[name]));
}

// An input or other interactive control can occupy a placeholder in the sentence.
export function splitMessage(key: MessageKey, placeholder: string) {
  return catalogs[locale][key].split('{' + placeholder + '}');
}

// Recovery records can have been created in another display language.
export function stripRecoverySuffix(name: string) {
  for (const catalog of Object.values(catalogs)) {
    const suffix = catalog['recovery.copySuffix'];
    if (name.endsWith(suffix)) return name.slice(0, -suffix.length);
  }
  return name;
}
