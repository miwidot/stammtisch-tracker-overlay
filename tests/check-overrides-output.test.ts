import { afterEach, describe, expect, it, vi } from './test-support.js';
import { prefetchLocaleOverrides, printLocaleResults } from '../scripts/check-overrides/locales.js';
import { printResults, printAdditionResults } from '../scripts/check-overrides/render.js';
import { printEntityResults } from '../scripts/check-overrides/render-entities.js';
import { main } from '../scripts/check-overrides/cli.js';
import { reportSection } from '../scripts/check-overrides/summary.js';
import {
  createEndpointCache,
  SUPPORTED_GAME_MODES,
  type LocaleBundle,
  type LocaleValidationResult,
} from '../src/lib/index.js';

const originalArgs = process.argv;
afterEach(() => {
  process.argv = originalArgs;
  vi.restoreAllMocks();
});

function output(summary = false) {
  if (summary) process.argv = [...originalArgs, '--summary'];
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  return () => log.mock.calls.flat().join('\n');
}

const story: LocaleValidationResult = {
  locale: 'de',
  entityType: 'storyChapters',
  entityId: 'chapter',
  field: 'objectives',
  overrideValue: { a: { description: 'Find it' } },
  verdict: 'UNVERIFIABLE',
  message: 'Story detail',
};

describe('check-overrides output', () => {
  it('formats both structured locale values and distinguishes missing values from null', () => {
    const read = output();
    printLocaleResults('de', [
      story,
      { ...story, bundleValue: [{ count: 0 }] },
      { ...story, overrideValue: '', bundleValue: null },
    ]);
    expect(read()).not.toContain('[object Object]');
    expect(read()).toContain('override: {"a":{"description":"Find it"}}');
    expect(read()).toContain('bundle:   [{"count":0}]');
    expect(read()).toContain('(not found)');
    expect(read()).toContain("override: ''");
    expect(read()).toContain('bundle:   null');
  });

  it('keeps locale counts and both obsolete verdicts in --summary', () => {
    const read = output(true);
    printLocaleResults('de', [
      story,
      { ...story, verdict: 'NEEDED', message: 'Keep detail' },
      { ...story, verdict: 'STALE', message: 'Stale detail' },
      { ...story, verdict: 'REMOVED', message: 'Removed detail' },
    ]);
    expect(read()).toContain('LOCALE OVERRIDES CHECK (de)');
    expect(read()).toContain('cannot verify (1)');
    expect(read()).toContain('Stale detail');
    expect(read()).toContain('Removed detail');
    expect(read()).toContain('remove 2 obsolete');
    expect(read()).not.toMatch(/Story detail|Keep detail/);
  });

  it('retains mixed task findings and adoption counts without routine details in --summary', () => {
    const read = output(true);
    const comparison = [
      {
        field: 'a',
        status: 'unverified' as const,
        reason: 'Routine',
        overlayValue: 1,
        upstreamValue: undefined,
      },
      {
        field: 'b',
        status: 'invalid' as const,
        reason: 'Invalid shape',
        overlayValue: {},
        upstreamValue: 2,
      },
    ];
    expect(
      printResults([
        {
          id: 'task',
          name: 'Task',
          status: 'NEEDED',
          stillNeeded: true,
          comparison,
          details: [
            { field: 'a', status: 'needed', message: 'Routine' },
            { field: 'b', status: 'fixed', message: 'Retire this' },
            { field: 'c', status: 'check', message: 'Conflict - CHECK MANUALLY' },
          ],
        },
      ])
    ).toEqual({ obsoleteEntries: 0, staleFields: 1 });
    expect(
      printAdditionResults([
        { key: 'missing', name: 'Routine', status: 'MISSING', message: 'Routine' },
        {
          key: 'duplicate',
          name: 'Duplicate',
          status: 'CHECK',
          adopted: true,
          message: 'Review duplicate',
          comparison,
        },
      ])
    ).toEqual({ resolved: 1 });
    expect(read()).toContain('Still missing from API (1)');
    expect(read()).toContain('Retire this');
    expect(read()).toContain('Invalid shape');
    expect(read()).toContain('Conflict');
    expect(read()).toContain('Review duplicate');
    expect(read()).not.toContain('Routine');
  });

  it('keeps adopted IDs, removable fields and identity errors in --summary', () => {
    const read = output(true);
    const base = { status: 'NEEDED' as const, stillNeeded: true };
    expect(
      printEntityResults('items', 'items.json5', [
        {
          ...base,
          id: 'mixed',
          details: [
            { field: 'name', status: 'needed', message: 'Routine' },
            { field: 'value', status: 'fixed', message: 'Retire value' },
            { field: 'id', status: 'error', message: 'Broken ID' },
          ],
        },
        { ...base, id: 'duplicate', adopted: true, details: [] },
        { ...base, id: 'missing', adopted: false, details: [] },
      ])
    ).toEqual({ errors: 1, stale: 2 });
    expect(read()).toContain('supporting evidence (3)');
    expect(read()).toContain('mixed');
    expect(read()).toContain('Retire value');
    expect(read()).toContain('duplicate');
    expect(read()).toContain('Broken ID');
    expect(read()).not.toMatch(/Routine|  - missing/);
  });
});

describe('standalone diagnostics in --summary', () => {
  it('forwards invalid, different, retirement and unknown messages while returning the original counts', async () => {
    const read = output(true);
    const counts = { actionable: 2, staleProblems: 1 };
    const log = console.log;
    await reportSection('Addition contracts', async () => {
      console.log('regular/items/thing.name: UNVERIFIED - Routine');
      console.log('regular/items/thing.id: INVALID - Broken');
    });
    const result = await reportSection('Supplements', async () => {
      console.log('pvp-season: perk: effects[0] UNVERIFIED — Routine');
      console.log('pvp-season: perk: id SAME — Routine');
      console.log('pvp-season: perk: raw effects UNSUPPORTED upstream; values not verified');
      console.log('pvp-season: perk: name DIFFERENT — Changed');
      console.log('pvp-season: perk: raw effect skill now present upstream; review retirement');
      console.log('Other diagnostic');
      return counts;
    });
    expect(result).toBe(counts);
    expect(console.log).toBe(log);
    expect(read()).toContain('Broken');
    expect(read()).toContain('Changed');
    expect(read()).toContain('review retirement');
    expect(read()).toContain('Other diagnostic');
    expect(read()).toContain('Supplements: 3 routine');
    expect(read()).not.toContain('Routine');
  });

  it('restores output and propagates the original exception', async () => {
    output(true);
    const log = console.log;
    const failure = new Error('bad response');
    await expect(
      reportSection('Supplements', async () => {
        throw failure;
      })
    ).rejects.toBe(failure);
    expect(console.log).toBe(log);
  });
});

function emptyBundle(locale: string): LocaleBundle {
  return {
    locale,
    tasksById: new Map(),
    itemsById: new Map(),
    tradersById: new Map(),
    mapsById: new Map(),
    prestigeById: new Map(),
    tasksLocale: {},
    itemsLocale: {},
    tradersLocale: {},
    mapsLocale: {},
  };
}

describe('ordered network checks', () => {
  it('starts all task modes before the first settles and reports the regular error first', async () => {
    output(true);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const stop = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`Exit ${code}`);
    });
    const paths: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const path = new URL(String(url)).pathname;
      paths.push(path);
      if (path === '/regular/tasks') await new Promise<void>((resolve) => setImmediate(resolve));
      return Response.json({ data: { tasks: {} } });
    });
    await expect(main()).rejects.toThrow('Exit 1');
    expect(paths).toEqual(SUPPORTED_GAME_MODES.map((mode) => `/${mode}/tasks`));
    expect(stop).toHaveBeenCalledTimes(1);
    expect(String(errors.mock.calls.at(-1)?.[0])).toContain('regular/tasks: empty task collection');
  });

  it('limits concurrent locales, reuses the cache and counts removed fields once in sorted order', async () => {
    const read = output(true);
    const cache = createEndpointCache();
    const started: string[] = [];
    const patch = { tasks: { absent: { name: 'Gone' } } };
    const report = prefetchLocaleOverrides(
      cache,
      () => ({ fr: patch, de: patch, en: patch }),
      async (mode, locale = '', shared) => {
        expect(shared).toBe(cache);
        started.push(`${locale}/${mode}`);
        if (locale === 'de') await new Promise<void>((resolve) => setImmediate(resolve));
        return emptyBundle(locale);
      }
    );
    expect(started).toEqual(
      ['de', 'en'].flatMap((locale) => SUPPORTED_GAME_MODES.map((mode) => `${locale}/${mode}`))
    );
    expect(read()).toBe('');
    expect(await report()).toBe(3);
    expect(read().match(/LOCALE OVERRIDES CHECK \(\w+\)/g)).toEqual(
      ['de', 'en', 'fr'].map((locale) => `LOCALE OVERRIDES CHECK (${locale})`)
    );
  });

  it('defers a locale file error until the locale section runs', async () => {
    const failure = new Error('malformed locale');
    const load = () => {
      throw failure;
    };
    expect(() => prefetchLocaleOverrides(createEndpointCache(), load)).not.toThrow();
    const report = prefetchLocaleOverrides(createEndpointCache(), load);
    await expect(report()).rejects.toBe(failure);
  });

  it('surfaces a fast later rejection after the preceding locale has printed', async () => {
    const read = output();
    const failure = new Error('second locale failed');
    const report = prefetchLocaleOverrides(
      createEndpointCache(),
      () => ({ fr: {}, de: {} }),
      async (_, locale = '') => {
        if (locale === 'fr') throw failure;
        await new Promise<void>((resolve) => setImmediate(resolve));
        return emptyBundle(locale);
      }
    );
    await expect(report()).rejects.toBe(failure);
    expect(read()).toContain('LOCALE OVERRIDES CHECK (de)');
    expect(read()).not.toContain('LOCALE OVERRIDES CHECK (fr)');
  });
});
