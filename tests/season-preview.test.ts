import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { initializeValidators } from '../scripts/validate.js';

type PreviewPerk = { id: string; name: string; description: string; points: number | null };
type Catalog = {
  season: { data: { name: string; perks: { common: PreviewPerk[]; personal: PreviewPerk[] } } };
  season_en: { data: Record<string, string> };
  season_de?: { data: Record<string, string> };
};
const preview = JSON.parse(
  readFileSync(new URL('../src/previews/untar-control.json', import.meta.url), 'utf8')
) as Catalog;
const { common, personal } = preview.season.data.perks;
const dictionary = preview.season_en.data;

test('publishes the complete provisional poster with Tarkov.dev point signs', () => {
  assert.equal(common.length, 6);
  assert.equal(personal.filter(({ points }) => (points ?? 0) < 0).length, 31);
  assert.equal(personal.filter(({ points }) => (points ?? 0) > 0).length, 25);
  const points = new Map(personal.map((entry) => [dictionary[entry.name], entry.points]));
  assert.equal(points.get('Prodigy'), -4);
  assert.equal(points.get('Deadline'), 4);
  assert.equal(points.get('No Flea Market'), 8);
});

test('keeps IDs distinct and translation references exactly aligned with the English table', () => {
  const perks = [...common, ...personal];
  assert.equal(new Set(perks.map(({ id }) => id)).size, perks.length);
  const expected = new Set([preview.season.data.name]);
  for (const perk of perks) {
    assert.equal(perk.name, perk.id + ' name');
    assert.equal(perk.description, perk.id + ' description');
    expected.add(perk.name);
    expected.add(perk.description);
  }
  assert.deepEqual(new Set(Object.keys(dictionary)), expected);
  assert.equal(dictionary[preview.season.data.name], 'UNTAR Control');
});

const german = preview.season_de?.data ?? {};

// Pulls every number out of a text; "-7,0" and "-7.0" must compare equal.
function numbersIn(text: string): string[] {
  return (text.match(/[-\u2212]?\d+(?:[.,]\d+)?/g) ?? [])
    .map((value) => value.replace('\u2212', '-').replace(',', '.'))
    .sort();
}

test('numbersIn treats decimal comma and decimal point alike', () => {
  assert.deepEqual(numbersIn('Bonus \u22127,0 und 30%'), ['-7.0', '30']);
  assert.deepEqual(numbersIn('Bonus \u22127.0 and 30%'), numbersIn('Bonus \u22127,0 und 30%'));
  assert.deepEqual(numbersIn('keine Zahl'), []);
});

test('German table has exactly the same keys as the English one, in the same order', () => {
  assert.ok(preview.season_de, 'season_de is missing');
  assert.deepEqual(Object.keys(german), Object.keys(dictionary));
});

test('German table has no empty or whitespace-only value', () => {
  for (const [key, value] of Object.entries(german)) {
    assert.equal(typeof value, 'string', key);
    assert.notEqual(value.trim(), '', key);
  }
});

test('German texts carry the same numbers as the English texts', () => {
  for (const [key, english] of Object.entries(dictionary)) {
    assert.deepEqual(numbersIn(german[key] ?? ''), numbersIn(english), key);
  }
});

const validate = initializeValidators().get('previews/untar-control.json');

function clone(): Record<string, unknown> {
  return structuredClone(preview) as unknown as Record<string, unknown>;
}

test('schema accepts the real preview file', () => {
  assert.ok(validate);
  assert.equal(validate(preview), true, JSON.stringify(validate.errors));
});

test('schema accepts the preview without season_de', () => {
  assert.ok(validate);
  const { season_de: _omitted, ...withoutGerman } = preview;
  assert.equal(validate(withoutGerman), true, JSON.stringify(validate.errors));
});

test('schema rejects empty and non-string German values', () => {
  assert.ok(validate);
  const key = Object.keys(german)[0];
  for (const value of ['', 7, null, ['x']]) {
    const candidate = clone() as { season_de: { data: Record<string, unknown> } };
    candidate.season_de.data[key] = value;
    assert.equal(validate(candidate), false, JSON.stringify(value));
  }
});

test('schema rejects an unknown top-level key and an unknown key inside season_de', () => {
  assert.ok(validate);
  assert.equal(validate({ ...clone(), season_fr: preview.season_de }), false);
  assert.equal(validate({ ...clone(), season_de: { data: german, extra: true } }), false);
});
