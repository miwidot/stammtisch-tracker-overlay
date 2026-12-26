import { afterEach, describe, it, expect, vi } from './test-support.js';
import {
  buildDiscrepancies,
  classifyWiki,
  crossCheckWiki,
  wikiTitleFor,
} from '../scripts/eft-wiki-crosscheck.js';
import { parseEftTasks } from '../scripts/lib/eft-reference.js';

describe('eft-wiki-crosscheck buildDiscrepancies', () => {
  const quest = {
    _id: 'one',
    rewards: { Success: [{ type: 'Experience', value: 100 }] },
    conditions: { AvailableForStart: [{ id: 'level', conditionType: 'Level', value: 5 }] },
  };

  it('keeps reference and field order, using the first API match for each ID', () => {
    const eft = parseEftTasks([quest, { ...quest, _id: 'two' }]);
    const first = { id: 'one', name: 'First', experience: 0, minPlayerLevel: 2 };
    const second = { id: 'two', name: 'Second', experience: 100, minPlayerLevel: 7 };
    const duplicate = { ...first, experience: 100, minPlayerLevel: 5 };
    expect(buildDiscrepancies(eft, [second, first, duplicate])).toEqual([
      { task: first, field: 'experience', api: 0, eft: 100 },
      { task: first, field: 'minPlayerLevel', api: 2, eft: 5 },
      { task: second, field: 'minPlayerLevel', api: 7, eft: 5 },
    ]);
  });

  it('skips unmatched tasks, agreements and fields missing from either source', () => {
    const eft = parseEftTasks([quest, { _id: 'unknown' }, { ...quest, _id: 'missing' }]);
    expect(
      buildDiscrepancies(eft, [
        { id: 'one', name: 'No API level', experience: 100 },
        { id: 'unknown', name: 'No reference level', minPlayerLevel: 10 },
        { id: 'extra', name: 'Only in API', experience: 1 },
      ])
    ).toEqual([]);
  });

  it('reads each API ID once even when many reference tasks have no match', () => {
    const missing = Array.from({ length: 20 }, (_, i) => ({ _id: String(i) }));
    const eft = parseEftTasks([...missing, quest]);
    let reads = 0;
    const api = {
      get id() {
        reads += 1;
        return 'one';
      },
      name: 'First',
      experience: 1,
    };
    expect(buildDiscrepancies(eft, [api])).toHaveLength(1);
    expect(reads).toBe(1);
  });
});

describe('eft-wiki-crosscheck classifyWiki', () => {
  it('reports fetch-failed distinctly from no-wiki-value', () => {
    // Fetch failed: must not be collapsed into "no usable wiki value".
    expect(classifyWiki(10, 12, undefined, true)).toBe('fetch-failed');
    // Page loaded but carried no value for the field.
    expect(classifyWiki(10, 12, undefined, false)).toBe('no-wiki-value');
  });

  it('classifies agreement when the fetch succeeded', () => {
    expect(classifyWiki(10, 12, 12, false)).toBe('eft'); // wiki backs the reference
    expect(classifyWiki(10, 12, 10, false)).toBe('api'); // wiki backs the API
    expect(classifyWiki(12, 12, 12, false)).toBe('both'); // api==eft, not a real conflict
    expect(classifyWiki(10, 12, 99, false)).toBe('neither');
  });

  it('a failed fetch wins even if a stale wiki value is present', () => {
    // Defensive: fetchFailed should dominate regardless of any wiki value.
    expect(classifyWiki(10, 12, 12, true)).toBe('fetch-failed');
  });

  it('distinguishes zero from an absent API or wiki value', () => {
    expect(classifyWiki(undefined, 0, 0, false)).toBe('eft');
    expect(classifyWiki(0, 1, 0, false)).toBe('api');
    expect(classifyWiki(undefined, 1, 0, false)).toBe('neither');
  });
});

describe('eft-wiki-crosscheck wikiTitleFor', () => {
  it('falls back when the link or its wiki title is absent', () => {
    for (const wikiLink of [undefined, '', '/quests/Task', '/wiki/?search=Task']) {
      expect(wikiTitleFor({ id: 'one', name: 'Fallback', wikiLink })).toBe('Fallback');
    }
  });

  it('decodes the title once and ignores the fragment', () => {
    expect(
      wikiTitleFor({ id: 'one', name: 'Fallback', wikiLink: '/wiki/Task%20%2523#Rewards' })
    ).toBe('Task %23');
  });

  it('falls back to the task name for malformed percent encoding', () => {
    expect(
      wikiTitleFor({
        id: 'task-1',
        name: 'Fallback task',
        wikiLink: 'https://escapefromtarkov.fandom.com/wiki/Bad%E0%A4%A',
      })
    ).toBe('Fallback task');
  });

  it('removes query strings before decoding wiki titles', () => {
    expect(
      wikiTitleFor({
        id: 'task-1',
        name: 'Fallback task',
        wikiLink: 'https://escapefromtarkov.fandom.com/wiki/Quest_Name?so=search',
      })
    ).toBe('Quest_Name');
  });

  it('accepts relative wiki links', () => {
    expect(
      wikiTitleFor({ id: 'task-1', name: 'Fallback task', wikiLink: '/wiki/Quest_Name' })
    ).toBe('Quest_Name');
  });
});

describe('eft-wiki-crosscheck API outcomes', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reports MediaWiki errors as fetch failures and missing pages as missing data', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ error: { code: 'maxlag', info: 'Try again' } }))
      .mockResolvedValueOnce(Response.json({ error: { code: 'missingtitle' } }));
    vi.stubGlobal('fetch', fetchMock);
    const unavailable = { id: 'one', name: 'Unavailable' };
    const missing = { id: 'two', name: 'Missing' };

    const rows = await crossCheckWiki([
      { task: unavailable, field: 'experience', api: 1, eft: 2 },
      { task: unavailable, field: 'minPlayerLevel', api: 1, eft: 2 },
      { task: missing, field: 'experience', api: 1, eft: 2 },
    ]);

    expect(rows.map((row) => row.wikiAgreesWith)).toEqual([
      'fetch-failed',
      'fetch-failed',
      'no-wiki-value',
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
