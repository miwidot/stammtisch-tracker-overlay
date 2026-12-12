import { vi } from './test-support.js';
export type Routes = Record<string, unknown>;

/**
 * Stub global fetch with a path-routing mock. Keys are endpoint paths relative
 * to the json.tarkov.dev base (e.g. `regular/tasks`, `regular/tasks_en`).
 */
export function mockEndpoints(routes: Routes) {
  const fetchMock = vi.fn(async (url: string) => {
    const path = String(url).replace('https://json.tarkov.dev/', '');
    if (!(path in routes)) {
      return new Response('{}', { status: 404, statusText: 'Not Found' });
    }
    return new Response(JSON.stringify(routes[path]), {
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'application/json' },
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

/** Minimal set of empty endpoints so a fetch never hits the 404 path. */
export function baseRoutes(mode: string, overrides: Routes = {}): Routes {
  return {
    [`${mode}/tasks`]: { data: { tasks: { fixture: { id: 'fixture' } } } },
    [`${mode}/tasks_en`]: { data: {} },
    [`${mode}/items`]: { data: { items: {} } },
    [`${mode}/items_en`]: { data: {} },
    [`${mode}/maps`]: { data: { maps: {} } },
    [`${mode}/maps_en`]: { data: {} },
    [`${mode}/traders`]: { data: {} },
    [`${mode}/traders_en`]: { data: {} },
    ...overrides,
  };
}
