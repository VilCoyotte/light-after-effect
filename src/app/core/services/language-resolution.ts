export type SupportedLanguage = 'en' | 'fr' | 'es';
export type LanguagePreference = 'auto' | SupportedLanguage;

export function detectLanguage(languages: readonly string[] | null | undefined): SupportedLanguage {
  for (const candidate of languages ?? []) {
    const normalized = candidate.trim().replaceAll('_', '-').split('-')[0]?.toLowerCase();
    if (normalized === 'fr' || normalized === 'en' || normalized === 'es') return normalized;
  }
  return 'en';
}

export function parseLanguagePreference(value: string | null): LanguagePreference {
  return value === 'fr' || value === 'en' || value === 'es' ? value : 'auto';
}
