import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from './test-support.js';
import type { OverlayOutput, TaskAddition, TaskData } from '../src/lib/index.js';
import {
  buildReport,
  main,
  getTasksForMode,
  loadOverlay,
  parseArgs,
} from '../scripts/task-availability.js';

const sharedAddition = {
  id: 'task-id',
  name: 'Shared task',
  wikiLink: 'https://example.com/shared-task',
  trader: { name: 'Prapor' },
  objectives: [],
} satisfies TaskAddition;

const modeAddition = {
  ...sharedAddition,
  name: 'PvE task',
  disabled: true,
} satisfies TaskAddition;

const overlay = {
  $meta: { version: '1' },
  tasksAdd: { sharedKey: sharedAddition },
  modes: {
    pve: { tasksAdd: { modeKey: modeAddition } },
  },
} as unknown as OverlayOutput;

// Let regular finish before PvE without relying on wall-clock delays.
function stubModes(empty = false) {
  const started: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    const [, mode, endpoint] = new URL(url).pathname.split('/');
    if (endpoint === 'tasks') {
      started.push(mode);
      if (mode === 'pve') await setImmediate();
      return Response.json({
        data: { tasks: empty ? {} : { upstream: { id: 'upstream', name: mode } } },
      });
    }
    return Response.json({ data: endpoint.endsWith('_en') ? {} : { [endpoint]: {} } });
  });
  return started;
}

describe('task availability report helpers', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([['--help'], ['-h']])('prints usage for %s without fetching', async (flag) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const started = stubModes();
    await main([flag]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('Usage: npm run tasks:availability'));
    expect(started).toEqual([]);
  });

  it.each([
    [['--mode', 'regular,bad'], 'Unknown game mode(s): bad'],
    [['--mode', ' , '], '--mode requires at least one game mode'],
    [['--mode'], '--mode requires a value'],
    [['--out', '--stdout'], '--out requires a file or directory path'],
    [['--json'], '--json requires a file or directory path'],
  ] as [string[], string][])('rejects invalid options %#', (args, message) => {
    expect(() => parseArgs(args)).toThrow(message);
  });

  it('uses the mode addition by id and includes disabled metadata on request', async () => {
    stubModes();
    const options = parseArgs(['--include-disabled']);
    const report = await buildReport('pve', overlay, options?.includeDisabled ?? false);
    expect(report.tasks[sharedAddition.id]).toMatchObject({
      name: modeAddition.name,
      disabled: true,
    });
    expect(report.$meta.disabledTaskCount).toBe(1);
    expect(report.tasks.modeKey).toBeUndefined();
    expect((await buildReport('regular', overlay, false)).tasks[sharedAddition.id].name).toBe(
      sharedAddition.name
    );
  });

  it('starts modes together and prints upstream-only JSON in deduplicated request order', async () => {
    const started = stubModes();
    const write = vi.spyOn(console, 'log').mockImplementation(() => {});
    const pending = main(['--stdout', '--no-overlay', '--mode', 'pve,regular,pve']);
    const initial = [...started];
    await pending;
    expect(initial).toEqual(['pve', 'regular']);
    expect(started).toEqual(initial);
    const reports = JSON.parse(String(write.mock.calls[0][0]));
    expect(Object.keys(reports)).toEqual(['pve', 'regular']);
    expect(Object.keys(reports.pve.tasks)).toEqual(['upstream']);
    expect(reports.pve.tasks.upstream.name).toBe('pve');
    expect(reports.regular.tasks.upstream.name).toBe('regular');
    expect(reports.pve.$meta.overlayVersion).toBeUndefined();
  });

  it('writes mode files in request order', async () => {
    stubModes();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const dir = mkdtempSync(join(tmpdir(), 'availability-'));
    try {
      await main(['--mode', 'pve,regular', '--out', dir, '--no-overlay']);
      expect(log.mock.calls.map(([line]) => line)).toEqual(
        ['pve', 'regular'].map(
          (mode) => `Wrote ${mode} availability report: ${join(dir, mode + '.json')}`
        )
      );
      for (const mode of ['pve', 'regular']) {
        expect(JSON.parse(readFileSync(join(dir, mode + '.json'), 'utf8')).$meta.gameMode).toBe(
          mode
        );
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reports the first requested failure even when it arrives last', async () => {
    stubModes(true);
    const write = vi.spyOn(console, 'log').mockImplementation(() => {});
    await expect(main(['--mode', 'pve,regular', '--stdout', '--no-overlay'])).rejects.toThrow(
      'Invalid pve/tasks: empty task collection'
    );
    expect(write).not.toHaveBeenCalled();
  });

  it('builds a mode report with overlay precedence, additions, filtering, and access data', async () => {
    const routes: Record<string, unknown> = {
      'regular/tasks': {
        data: {
          tasks: {
            'api-task': {
              id: 'api-task',
              name: 'api-task name',
              trader: 'trader-1',
              map: 'map-1',
              taskRequirements: [{ task: 'prerequisite', status: ['complete'] }],
            },
            prerequisite: { id: 'prerequisite', name: 'prerequisite name' },
            'disabled-task': {
              id: 'disabled-task',
              name: 'disabled-task name',
              otherRequirements: [{ id: 'disabled-hidden', type: 'future' }],
            },
          },
        },
      },
      'regular/tasks_en': {
        data: {
          'api-task name': 'API task',
          'prerequisite name': 'Prerequisite',
          'disabled-task name': 'Disabled task',
        },
      },
      'regular/items': { data: { items: {} } },
      'regular/items_en': { data: {} },
      'regular/maps': {
        data: { maps: { 'map-1': { id: 'map-1', name: 'map-1 name', minPlayerLevel: 5 } } },
      },
      'regular/maps_en': { data: { 'map-1 name': 'Customs' } },
      'regular/traders': {
        data: { 'trader-1': { id: 'trader-1', name: 'trader-1 name', levels: [] } },
      },
      'regular/traders_en': { data: { 'trader-1 name': 'Prapor' } },
    };
    const fetchMock = vi.fn(async (url: string) => {
      const path = url.replace('https://json.tarkov.dev/', '');
      const payload = routes[path];
      if (payload === undefined) {
        return new Response('{}', { status: 404, statusText: 'Not Found' });
      }
      return new Response(JSON.stringify(payload), {
        status: 200,
        statusText: 'OK',
        headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const modeAddition = {
      ...sharedAddition,
      name: 'Mode addition',
    } satisfies TaskAddition;
    const reportOverlay = {
      $meta: { version: '1.80', generated: '2026-08-31T00:00:00.000Z' },
      tasks: {
        'api-task': {
          minPlayerLevel: 10,
          taskRequirements: [{ task: { id: 'prerequisite', name: 'Override prerequisite' } }],
          otherRequirements: [null],
        },
        'disabled-task': { disabled: true },
      },
      tasksAdd: {
        sharedKey: sharedAddition,
        disabledKey: { ...sharedAddition, id: 'disabled-addition', disabled: true },
      },
      modes: {
        regular: {
          tasks: { 'api-task': { factionName: 'USEC' } },
          tasksAdd: { modeKey: { ...modeAddition, name: 'Mode addition', disabled: false } },
        },
      },
    } as unknown as OverlayOutput;

    const report = await buildReport('regular', reportOverlay, false);

    expect(report.$meta.gameMode).toBe('regular');
    expect(report.$meta.taskCount).toBe(3);
    expect(report.$meta.disabledTaskCount).toBe(2);
    expect(report.tasks['api-task'].unlock.all).toContainEqual({
      type: 'playerLevel',
      compareMethod: '>=',
      value: 10,
    });
    expect(report.tasks['api-task'].unlock.all).toContainEqual({
      type: 'faction',
      faction: 'USEC',
    });
    expect(report.tasks['api-task'].unlock.taskRequirements).toContainEqual({
      type: 'taskStatus',
      task: { id: 'prerequisite', name: 'Override prerequisite' },
      statuses: ['complete'],
    });
    expect(report.$meta.hiddenRequirementCounts).toEqual({ malformed: 1 });
    expect(report.tasks['task-id'].name).toBe('Mode addition');
    expect(report.tasks['disabled-task']).toBeUndefined();
    expect(report.tasks['disabled-addition']).toBeUndefined();
    expect(report.maps).toEqual({
      'map-1': expect.objectContaining({ name: 'Customs', minPlayerLevel: 5 }),
    });
    expect(report.traders).toEqual(
      expect.objectContaining({
        'trader-1': expect.objectContaining({ name: 'Prapor' }),
      })
    );

    const paths = fetchMock.mock.calls.map(([url]) => url.replace('https://json.tarkov.dev/', ''));
    expect(paths.filter((path) => path === 'regular/maps')).toHaveLength(1);
    expect(paths.filter((path) => path === 'regular/maps_en')).toHaveLength(1);
    expect(paths.filter((path) => path === 'regular/traders')).toHaveLength(1);
    expect(paths.filter((path) => path === 'regular/traders_en')).toHaveLength(1);
  });

  it('rejects unexpected positional arguments', () => {
    expect(() => parseArgs(['regular'])).toThrow('Unknown argument: regular');
  });

  it('requires the built overlay unless overlay use is explicitly disabled', () => {
    expect(loadOverlay(false)).toBeUndefined();
    expect(loadOverlay(true)).toEqual(expect.objectContaining({ $meta: expect.any(Object) }));
  });

  it.each([[true], [false]])('rejects a colliding addition (disabled=%s)', (disabled) => {
    const apiTask = { id: 'task-id', name: 'API task' } as TaskData;
    const additions = new Map([[sharedAddition.id, { ...sharedAddition, disabled }]]);
    expect(() => getTasksForMode([apiTask], additions)).toThrow(
      'collides with a task served by tarkov.dev'
    );
  });

  it('rejects duplicate upstream task IDs instead of silently dropping one', () => {
    expect(() =>
      getTasksForMode(
        [
          { id: 'duplicate', name: 'One' },
          { id: 'duplicate', name: 'Two' },
        ],
        new Map()
      )
    ).toThrow("duplicate task id 'duplicate'");
  });
});
