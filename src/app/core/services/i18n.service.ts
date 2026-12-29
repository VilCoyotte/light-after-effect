import { Injectable, signal } from '@angular/core';
import type { DesktopBridge } from './desktop-bridge';
import {
  detectLanguage,
  parseLanguagePreference,
  type LanguagePreference,
  type SupportedLanguage,
} from './language-resolution';
import en from '../../../assets/i18n/en.json';
import fr from '../../../assets/i18n/fr.json';
import es from '../../../assets/i18n/es.json';

export type AppLanguage = SupportedLanguage;
export type { LanguagePreference } from './language-resolution';
type TranslationValue = string | { [key: string]: TranslationValue };
type TranslationDictionary = { [key: string]: TranslationValue };
const PREFERENCE_KEY = 'lae.languagePreference';
const dictionaries: Record<AppLanguage, TranslationDictionary> = {
  en: en as TranslationDictionary,
  fr: fr as TranslationDictionary,
  es: es as TranslationDictionary,
};

@Injectable({ providedIn: 'root' })
export class I18nService {
  readonly language = signal<AppLanguage>('en');
  readonly preference = signal<LanguagePreference>('auto');

  async initialize(): Promise<void> {
    this.preference.set(this.readPreference());
    const systemLanguages = await this.getSystemLanguages();
    const preference = this.preference();
    this.apply(preference === 'auto' ? detectLanguage(systemLanguages) : preference);
    const bridge = window.lae;
    if (bridge) {
      await bridge.setLanguagePreference(preference);
      bridge.onMenuLanguage((value) => {
        if (value === 'auto' || value === 'en' || value === 'fr' || value === 'es') {
          void this.setPreference(value);
        }
      });
    }
  }

  async setPreference(preference: LanguagePreference): Promise<void> {
    this.preference.set(preference);
    try {
      localStorage.setItem(PREFERENCE_KEY, preference);
    } catch (error) {
      console.warn('Unable to persist the language preference.', error);
    }
    const systemLanguages = preference === 'auto' ? await this.getSystemLanguages() : [];
    this.apply(preference === 'auto' ? detectLanguage(systemLanguages) : preference);
    await window.lae?.setLanguagePreference(preference);
  }

  translate(key: string, params: Record<string, string | number> = {}): string {
    const value = lookup(dictionaries[this.language()], key) ?? lookup(dictionaries.en, key);
    if (typeof value !== 'string') {
      console.error(`Missing translation key: ${key}`);
      return key;
    }
    return value.replace(/{{\s*([\w.]+)\s*}}/g, (match, name: string) =>
      Object.hasOwn(params, name) ? String(params[name]) : match,
    );
  }

  languageDisplayName(language: AppLanguage): string {
    return { en: 'English', fr: 'Français', es: 'Español' }[language];
  }

  private readPreference(): LanguagePreference {
    try {
      return parseLanguagePreference(localStorage.getItem(PREFERENCE_KEY));
    } catch {
      return 'auto';
    }
  }

  private async getSystemLanguages(): Promise<string[]> {
    try {
      const bridge = window.lae as DesktopBridge | undefined;
      if (bridge) return await bridge.getSystemLanguages();
    } catch (error) {
      console.warn('Unable to read the operating system language.', error);
    }
    return typeof navigator === 'undefined' ? [] : [...(navigator.languages ?? []), navigator.language];
  }

  private apply(language: AppLanguage): void {
    this.language.set(language);
  }
}

function lookup(dictionary: TranslationDictionary, key: string): TranslationValue | undefined {
  let value: TranslationValue | undefined = dictionary;
  for (const part of key.split('.')) {
    if (typeof value !== 'object' || value === null || !Object.hasOwn(value, part)) return undefined;
    value = value[part];
  }
  return value;
}
