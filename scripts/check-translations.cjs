const fs = require('node:fs');
const path = require('node:path');

const localeDirectory = path.join(__dirname, '../src/assets/i18n');
const locales = ['en', 'fr', 'es'];
const dictionaries = Object.fromEntries(
  locales.map((locale) => [
    locale,
    JSON.parse(fs.readFileSync(path.join(localeDirectory, `${locale}.json`), 'utf8')),
  ]),
);

function flatten(value, prefix = '', result = {}) {
  for (const [key, child] of Object.entries(value)) {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (typeof child === 'string') result[fullKey] = child;
    else if (child && typeof child === 'object' && !Array.isArray(child)) flatten(child, fullKey, result);
    else throw new Error(`Invalid translation value at ${fullKey}`);
  }
  return result;
}

const flat = Object.fromEntries(locales.map((locale) => [locale, flatten(dictionaries[locale])]));
const referenceKeys = Object.keys(flat.en).sort();
const placeholders = (value) => [...value.matchAll(/{{\s*([\w.]+)\s*}}/g)].map((match) => match[1]).sort();
for (const locale of locales) {
  const keys = Object.keys(flat[locale]).sort();
  const missing = referenceKeys.filter((key) => !Object.hasOwn(flat[locale], key));
  const extra = keys.filter((key) => !Object.hasOwn(flat.en, key));
  if (missing.length || extra.length) {
    throw new Error(
      `${locale}.json key mismatch; missing: ${missing.join(', ') || 'none'}; extra: ${extra.join(', ') || 'none'}`,
    );
  }
  for (const key of referenceKeys) {
    const value = flat[locale][key];
    if (!value.trim()) throw new Error(`${locale}.json has an empty translation at ${key}`);
    if (JSON.stringify(placeholders(value)) !== JSON.stringify(placeholders(flat.en[key]))) {
      throw new Error(`${locale}.json interpolation parameters differ at ${key}`);
    }
  }
}

const sourceRoots = ['src/app'];
const files = [];
function walk(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) walk(fullPath);
    else if (/\.(html|ts)$/.test(entry.name) && !entry.name.endsWith('.test.ts')) files.push(fullPath);
  }
}
for (const root of sourceRoots) walk(path.join(__dirname, '..', root));
const references = new Set();
for (const file of files) {
  const source = fs.readFileSync(file, 'utf8');
  for (const match of source.matchAll(/(?:'([^']+)'|"([^"]+)")\s*\|\s*translate/g))
    references.add(match[1] ?? match[2]);
  for (const match of source.matchAll(/\.translate\(['"]([^'"]+)['"]/g)) references.add(match[1]);
}
const invalid = [...references].filter((key) => !Object.hasOwn(flat.en, key));
if (invalid.length) throw new Error(`Unknown translation references: ${invalid.sort().join(', ')}`);

for (const pluralSet of [
  ['common.selectedObject', 'common.selectedObjects'],
  ['object.groupMember', 'object.groupMembers'],
]) {
  for (const key of pluralSet) {
    if (!Object.hasOwn(flat.en, key)) throw new Error(`Missing plural variant ${key}`);
  }
}
console.log(
  `Translations valid: ${referenceKeys.length} keys in ${locales.join(', ')}; ${references.size} source references checked.`,
);
