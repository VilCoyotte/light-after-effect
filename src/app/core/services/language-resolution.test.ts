import assert from 'node:assert/strict';
import test from 'node:test';
import { detectLanguage, parseLanguagePreference } from './language-resolution';

test('detects supported system languages and regional variants', () => {
  assert.equal(detectLanguage(['fr']), 'fr');
  assert.equal(detectLanguage(['en']), 'en');
  assert.equal(detectLanguage(['es']), 'es');
  assert.equal(detectLanguage(['fr-FR']), 'fr');
  assert.equal(detectLanguage(['fr-CA']), 'fr');
  assert.equal(detectLanguage(['fr-BE']), 'fr');
  assert.equal(detectLanguage(['fr_CH']), 'fr');
  assert.equal(detectLanguage(['EN-us']), 'en');
  assert.equal(detectLanguage(['es-MX']), 'es');
  assert.equal(detectLanguage(['de-DE', 'es-AR']), 'es');
});

test('falls back to English when the system language is unavailable or unsupported', () => {
  assert.equal(detectLanguage([]), 'en');
  assert.equal(detectLanguage(undefined), 'en');
  assert.equal(detectLanguage(['de-DE']), 'en');
  assert.equal(detectLanguage(['pt-BR']), 'en');
});

test('uses automatic mode for absent or invalid preferences', () => {
  assert.equal(parseLanguagePreference(null), 'auto');
  assert.equal(parseLanguagePreference(''), 'auto');
  assert.equal(parseLanguagePreference('invalid'), 'auto');
  assert.equal(parseLanguagePreference('fr'), 'fr');
  assert.equal(parseLanguagePreference('en'), 'en');
  assert.equal(parseLanguagePreference('es'), 'es');
});
