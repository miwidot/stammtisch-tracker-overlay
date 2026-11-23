import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

type PreviewPerk = { id: string; name: string; description: string; points: number | null };
type Catalog = {
  season: { data: { name: string; perks: { common: PreviewPerk[]; personal: PreviewPerk[] } } };
  season_en: { data: Record<string, string> };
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
