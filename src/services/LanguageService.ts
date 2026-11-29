export const LANGUAGE_OPTIONS = [
  ['ja', '日本語'], ['en', 'English'], ['es', 'Español'], ['pt-BR', 'Português (Brasil)'],
  ['zh-Hans', '简体中文'], ['fr', 'Français'], ['de', 'Deutsch'], ['ko', '한국어'],
  ['ru', 'Русский'], ['it', 'Italiano'], ['zh-Hant', '繁體中文'], ['id', 'Bahasa Indonesia'],
  ['tr', 'Türkçe'], ['vi', 'Tiếng Việt'], ['th', 'ไทย'],
] as const;
export type Language = typeof LANGUAGE_OPTIONS[number][0];
const isLanguage = (value: string): value is Language => LANGUAGE_OPTIONS.some(([id]) => id === value);
const STORAGE_KEY = 'kakomare.language.v1';
export function resolveLanguage(languages: readonly string[]): Language {
  for (const value of languages) {
    if (isLanguage(value)) return value;
    let locale: Intl.Locale;
    try { locale = new Intl.Locale(value); } catch { continue; }
    if (locale.language === 'zh') {
      if (locale.script === 'Hant') return 'zh-Hant';
      if (locale.script === 'Hans') return 'zh-Hans';
      return ['TW', 'HK', 'MO'].includes(locale.region ?? '') ? 'zh-Hant' : 'zh-Hans';
    }
    if (locale.language === 'pt') return 'pt-BR';
    if (isLanguage(locale.language)) return locale.language;
  }
  return 'en';
}
export class LanguageService {
  public language: Language;
  public constructor(private readonly storage: Pick<Storage, 'getItem' | 'setItem'> | null, languages: readonly string[]) {
    this.language = resolveLanguage(languages);
    try { const saved = storage?.getItem(STORAGE_KEY); if (saved && isLanguage(saved)) this.language = saved; } catch { /* Private browsing must not prevent playing. */ }
  }
  public select(language: string): boolean {
    if (!isLanguage(language)) return false;
    this.language = language;
    try { this.storage?.setItem(STORAGE_KEY, language); } catch { /* Keep the choice for this session. */ }
    return true;
  }
}
function browserStorage(): Storage | null { try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; } }
export const languageService = new LanguageService(browserStorage(), typeof navigator === 'undefined' ? ['ja'] : navigator.languages?.length ? navigator.languages : [navigator.language]);
