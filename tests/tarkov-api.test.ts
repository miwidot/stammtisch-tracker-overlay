/**
 * Tests for the json.tarkov.dev adapter (tarkov-api module)
 */

import { afterEach, describe, expect, it, vi } from './test-support.js';

import {
  createEndpointCache,
  fetchTarkovEnvelope,
  fetchTasks,
  fetchTasksWithRequirementCounts,
  fetchTaskModeData,
  fetchLocaleBundle,
  fetchRawEntities,
  FETCH_TIMEOUT_MS,
  MAX_RESPONSE_BYTES,
  USER_AGENT,
} from '../src/lib/index.js';
import { mockEndpoints, baseRoutes, type Routes } from './tarkov-api-fixture.js';
describe('tarkov-api (json.tarkov.dev adapter)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('sends Accept: application/json and the descriptive User-Agent on every request', async () => {
    const fetchMock = mockEndpoints(baseRoutes('regular'));

    await fetchTasks();

    // A named UA is required in practice: Cloudflare 403s browser-mimicking UAs
    // from non-browser clients, so this contract must not silently regress.
    expect(fetchMock).toHaveBeenCalled();
    const calls = fetchMock.mock.calls as unknown as Array<
      [string, { headers?: Record<string, string> }?]
    >;
    for (const [, init] of calls) {
      const headers = init?.headers ?? {};
      expect(headers.Accept).toBe('application/json');
      expect(headers['User-Agent']).toBe(USER_AGENT);
    }
    expect(USER_AGENT).toBe(
      'tarkov-data-overlay (+https://github.com/tarkovtracker-org/tarkov-data-overlay)'
    );
  });

  it('continues without retrying when a mode is missing one translation endpoint', async () => {
    const routes = baseRoutes('pvp-season');
    delete routes['pvp-season/items_en'];

    const fetchMock = mockEndpoints(routes);

    await expect(fetchTasks('pvp-season')).resolves.toEqual([{ id: 'fixture', name: 'fixture' }]);
    expect(
      fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/pvp-season/items_en'))
    ).toHaveLength(1);
  });

  it('fails when a required translation endpoint is missing', async () => {
    const routes = baseRoutes('regular');
    delete routes['regular/tasks_en'];
    mockEndpoints(routes);
    vi.useFakeTimers();

    try {
      const request = expect(fetchTasks()).rejects.toThrow(/regular\/tasks_en/);
      await vi.runAllTimersAsync();
      await request;
    } finally {
      vi.useRealTimers();
    }
  });

  it('fails when a required translation endpoint has the wrong shape', async () => {
    mockEndpoints(
      baseRoutes('regular', {
        'regular/tasks_en': { data: 'not a translation map' },
      })
    );

    await expect(fetchTasks()).rejects.toThrow(
      'Invalid json.tarkov.dev response for regular/tasks_en: expected data object'
    );
  });

  it('accepts array-shaped entity collections in fetchLocaleBundle', async () => {
    const fetchMock = mockEndpoints({
      'regular/tasks': {
        data: {
          tasks: [{ id: 't1', name: 't1 name' }],
          prestige: [{ id: 'p1', name: 'p1 name', prestigeLevel: 1 }],
        },
      },
      'regular/items': { data: { items: [{ id: 'i1', name: 'i1 name' }] } },
      'regular/maps': { data: { maps: [{ id: 'm1', name: 'm1 name' }] } },
      'regular/traders': { data: [{ id: 'tr1', name: 'tr1 name' }] },
      'regular/tasks_en': { data: {} },
      'regular/items_en': { data: {} },
      'regular/maps_en': { data: {} },
      'regular/traders_en': { data: {} },
    });

    const bundle = await fetchLocaleBundle('regular', 'en');

    expect(bundle.tasksById.has('t1')).toBe(true);
    expect(bundle.itemsById.has('i1')).toBe(true);
    expect(bundle.mapsById.has('m1')).toBe(true);
    expect(bundle.tradersById.has('tr1')).toBe(true);
    expect(fetchMock).toHaveBeenCalled();
  });

  it('fails when a required entity collection is missing', async () => {
    mockEndpoints(
      baseRoutes('regular', {
        'regular/items': { data: {} },
      })
    );

    await expect(fetchTasks()).rejects.toThrow(
      'Invalid json.tarkov.dev response for regular/items data.items: expected a collection'
    );
  });

  it('requests pve endpoints when pve mode is requested', async () => {
    const fetchMock = mockEndpoints(baseRoutes('pve'));

    await fetchTasks('pve');

    const requested = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(requested).toContain('https://json.tarkov.dev/pve/tasks');
    expect(requested).toContain('https://json.tarkov.dev/pve/items_en');
    expect(requested.every((url) => !url.includes('/regular/'))).toBe(true);
  });

  it('fetches each endpoint exactly once per call', async () => {
    const fetchMock = mockEndpoints(baseRoutes('regular'));

    await fetchTasks();

    // Sanity: each endpoint requested by buildContext is hit at most once.
    // (The dedup branch in fetchEnvelope is defensive — production code paths
    // request each path once today, but the per-call cache stays correct if
    // that ever changes.)
    const callsByUrl = new Map<string, number>();
    for (const call of fetchMock.mock.calls) {
      const url = String(call[0]);
      callsByUrl.set(url, (callsByUrl.get(url) ?? 0) + 1);
    }
    for (const [url, count] of callsByUrl) {
      expect(count, url).toBe(1);
    }
  });

  it('shares endpoint reads when fetching tasks and access data together', async () => {
    const fetchMock = mockEndpoints(baseRoutes('regular'));

    await fetchTaskModeData('regular');

    const callsByPath = new Map<string, number>();
    for (const [url] of fetchMock.mock.calls) {
      const path = String(url).replace('https://json.tarkov.dev/', '');
      callsByPath.set(path, (callsByPath.get(path) ?? 0) + 1);
    }
    expect(callsByPath.get('regular/maps')).toBe(1);
    expect(callsByPath.get('regular/maps_en')).toBe(1);
    expect(callsByPath.get('regular/traders')).toBe(1);
    expect(callsByPath.get('regular/traders_en')).toBe(1);
  });

  it('shares endpoint reads across distinct adapters only when requested', async () => {
    const routes = baseRoutes('regular');
    const fetch = mockEndpoints(routes);
    const cache = createEndpointCache();
    await Promise.all([
      fetchTasks('regular', cache),
      fetchRawEntities('regular', 'items', 'items', cache),
    ]);
    await fetchTasksWithRequirementCounts('regular', cache);
    expect(fetch).toHaveBeenCalledTimes(8);
    routes['regular/items'] = { data: { items: { fresh: { id: 'fresh' } } } };
    const isolated = await fetchRawEntities('regular', 'items', 'items');
    expect(isolated.has('fresh')).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(9);
  });

  it('isolates mutable nested records across cache consumers', async () => {
    const fetch = mockEndpoints({
      'regular/items': { data: { items: { a: { id: 'a', details: { name: 'original' } } } } },
    });
    const cache = createEndpointCache();
    const load = () => fetchRawEntities('regular', 'items', 'items', cache);
    const item = (await load()).get('a')!;
    (item.details as { name: string }).name = 'changed';
    const raw = await fetchTarkovEnvelope('regular/items', true, cache);
    expect(raw.data).toEqual({ items: { a: { id: 'a', details: { name: 'original' } } } });
    raw.data = {};
    expect((await load()).get('a')?.details).toEqual({ name: 'original' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('shares the first 404 but retries only for the required caller', async () => {
    vi.useFakeTimers();
    try {
      const cache = createEndpointCache();
      const fetch = mockEndpoints({});
      const settled: string[] = [];
      const request = (retry: boolean) =>
        expect(fetchTarkovEnvelope('regular/items', retry, cache))
          .rejects.toThrow(/404/)
          .then(() => settled.push(retry ? 'required' : 'optional'));
      const optional = request(false);
      const required = request(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toEqual(['optional']);
      expect(fetch).toHaveBeenCalledTimes(1);
      await vi.runAllTimersAsync();
      await Promise.all([optional, required]);
      expect(fetch).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('evicts a rejected endpoint promise so the same run can retry', async () => {
    const routes: Routes = { 'regular/items': {} };
    const fetch = mockEndpoints(routes);
    const cache = createEndpointCache();
    const load = () => fetchRawEntities('regular', 'items', 'items', cache);
    await expect(load()).rejects.toThrow();
    routes['regular/items'] = { data: { items: {} } };
    expect((await load()).size).toBe(0);
    await load();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('refetches on subsequent calls (no cross-call memo)', async () => {
    const fetchMock = mockEndpoints(baseRoutes('regular'));

    await fetchTasks();
    await fetchTasks();

    const tasksCalls = fetchMock.mock.calls.filter(
      (call) => String(call[0]) === 'https://json.tarkov.dev/regular/tasks'
    );
    expect(tasksCalls).toHaveLength(2);
  });

  it('throws when an endpoint returns a non-ok response', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 503,
        statusText: 'Service Unavailable',
        json: async () => ({}),
      })
    );

    const promise = fetchTasks();
    const assertion = expect(promise).rejects.toThrow(
      'tarkov.dev request failed: 503 Service Unavailable'
    );
    await vi.runAllTimersAsync();
    await assertion;
    vi.useRealTimers();
  });

  it('rejects a response whose declared body exceeds the size limit', async () => {
    const json = vi.fn(async () => ({ data: { tasks: {} } }));
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: { get: () => String(MAX_RESPONSE_BYTES + 1) },
      json,
    }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchTasks()).rejects.toThrow(/exceeds the .*byte limit/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(json).not.toHaveBeenCalled();
  });

  it('aborts and retries a stalled request before failing deterministically', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(
      async (_url: string, init?: { signal?: AbortSignal }) =>
        new Promise<never>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        })
    );
    vi.stubGlobal('fetch', fetchMock);

    try {
      const request = expect(fetchTasks()).rejects.toThrow(
        `tarkov.dev request timed out after ${FETCH_TIMEOUT_MS}ms`
      );
      await vi.runAllTimersAsync();
      await request;
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('throws when the tasks envelope is missing data', async () => {
    mockEndpoints({ 'regular/tasks': {} });

    await expect(fetchTasks()).rejects.toThrow(
      'Invalid json.tarkov.dev response for regular/tasks: missing data'
    );
  });

  it('throws when data.tasks is not an object', async () => {
    mockEndpoints({ 'regular/tasks': { data: { tasks: [] } } });

    await expect(fetchTasks()).rejects.toThrow(
      'Invalid json.tarkov.dev response for regular/tasks: expected data.tasks object'
    );
  });
});
it('returns validated raw task source data before adaptation', async () => {
  const raw = {
    tasks: { t: { id: 't', otherRequirements: { id: 'r', type: 'globalVariable' } } },
    questItems: [],
  };
  mockEndpoints(baseRoutes('regular', { 'regular/tasks': { data: raw } }));
  const snapshot = await fetchTasksWithRequirementCounts();
  expect(snapshot).toHaveProperty('sourceData', raw);
  expect(snapshot.tasks[0].otherRequirements).toBeInstanceOf(Array);
  vi.unstubAllGlobals();
});
