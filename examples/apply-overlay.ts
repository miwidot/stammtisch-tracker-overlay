/**
 * Example: Applying tarkov-data-overlay to tarkov.dev API responses
 *
 * This demonstrates how consumers can fetch and apply the overlay
 * to get corrected task data.
 */

import {
  FETCH_TIMEOUT_MS,
  MAX_RESPONSE_BYTES,
  fetchTasks,
  mergeTaskOverride,
  readResponseJson,
  runDirectly,
  selectTaskAdditions,
  verifyOverlaySha256,
  type TaskRewards,
} from '../src/lib/index.js';

// Types
interface TarkovMap {
  id: string;
  name: string;
}

interface TaskObjective {
  id: string;
  description: string;
  count?: number;
  maps?: TarkovMap[];
  items?: Array<{ id?: string; name: string }>;
}

interface Task {
  id: string;
  name: string;
  minPlayerLevel: number;
  map?: TarkovMap | null;
  objectives: TaskObjective[];
  finishRewards?: TaskRewards;
}

interface TaskAddition {
  id: string;
  name: string;
  trader: { id?: string; name: string };
  minPlayerLevel?: number;
  map?: TarkovMap | null;
  objectives: TaskObjective[];
  disabled?: boolean;
}

interface ObjectiveOverride {
  count?: number;
  description?: string;
  maps?: TarkovMap[];
  items?: Array<{ id?: string; name: string }>;
}

interface ObjectiveAdd {
  id: string;
  count?: number;
  description: string;
  maps?: TarkovMap[];
  items?: Array<{ id?: string; name: string }>;
}

interface TaskOverride {
  minPlayerLevel?: number;
  map?: TarkovMap | null;
  disabled?: boolean;
  objectives?: Record<string, ObjectiveOverride>;
  objectivesAdd?: ObjectiveAdd[];
  /** Upstream objective IDs to drop. */
  objectivesRemove?: string[];
  finishRewards?: TaskRewards;
}

interface Edition {
  id: string;
  title: string;
  value: number;
  defaultStashLevel: number;
  defaultCultistCircleLevel: number;
  traderRepBonus: Record<string, number>;
}

interface Overlay {
  tasks?: Record<string, TaskOverride>;
  tasksAdd?: Record<string, TaskAddition>;
  modes?: Partial<
    Record<
      GameMode,
      { tasks?: Record<string, TaskOverride>; tasksAdd?: Record<string, TaskAddition> }
    >
  >;
  items?: Record<string, unknown>;
  editions?: Record<string, Edition>;
  $meta: {
    version: string;
    generated: string;
    sha256: string;
  };
}

// Configuration
// Pin this URL to a reviewed release tag or commit for production use.
const OVERLAY_URL =
  'https://cdn.jsdelivr.net/gh/tarkovtracker-org/tarkov-data-overlay@main/dist/overlay.json';
type GameMode = 'regular' | 'pve' | 'pvp-season';

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Load normalized tasks, including rewards, and supply the display defaults. */
async function fetchTasksFromTarkovDev(gameMode: GameMode): Promise<Task[]> {
  return (await fetchTasks(gameMode)).map((task) => ({
    ...task,
    minPlayerLevel: task.minPlayerLevel ?? 0,
    objectives: (task.objectives ?? []).map((objective) => ({
      ...objective,
      description: objective.description ?? '',
    })),
  }));
}

/**
 * Fetch the overlay from jsDelivr CDN
 */
async function fetchOverlay(): Promise<Overlay> {
  const response = await fetch(OVERLAY_URL, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Overlay request failed: ${response.status} ${response.statusText}`);
  }
  const overlay: unknown = await readResponseJson(
    response,
    OVERLAY_URL,
    MAX_RESPONSE_BYTES,
    'overlay'
  );
  if (!verifyOverlaySha256(overlay)) {
    throw new Error('Overlay is missing a valid build digest');
  }
  return overlay as Overlay;
}

/** Fields applied separately or never copied onto the task. */
const NON_FIELD_KEYS = new Set([
  'objectives',
  'objectivesAdd',
  'objectivesRemove',
  'finishRewards',
  'disabled',
]);

/** Patch objectives by ID, drop erroneous upstream ones, then append missing ones. */
function applyObjectiveOverrides(task: Task, taskOverride: TaskOverride): Task['objectives'] {
  let objectives = task.objectives;
  if (taskOverride.objectives && objectives) {
    // Shallow merge each objective with its patch (supports count, description, maps, items)
    objectives = objectives.map((objective) => ({
      ...objective,
      ...taskOverride.objectives![objective.id],
    }));
  }
  if (taskOverride.objectivesRemove?.length && objectives) {
    const removed = new Set(taskOverride.objectivesRemove);
    objectives = objectives.filter((objective) => !removed.has(objective.id));
  }
  if (taskOverride.objectivesAdd) {
    objectives = [...(objectives || []), ...taskOverride.objectivesAdd];
  }
  return objectives;
}

/**
 * Apply overlay corrections to a single task
 *
 * Handles top-level corrections, reward categories, and nested objective patches.
 */
function applyTaskOverride(task: Task, taskOverride: TaskOverride | undefined): Task | null {
  // No override for this task
  if (!taskOverride) return task;

  // Filter out disabled tasks (documented in INTEGRATION.md)
  if ((taskOverride as Record<string, unknown>).disabled === true) return null;

  // Start with a copy of the original task
  const result: Task = { ...task };

  // Apply top-level field overrides (shallow merge)
  for (const [key, value] of Object.entries(taskOverride)) {
    if (NON_FIELD_KEYS.has(key) || UNSAFE_KEYS.has(key)) continue;

    // Type-safe property assignment
    if (key === 'minPlayerLevel' && typeof value === 'number') {
      result.minPlayerLevel = value;
    } else if (key === 'map') {
      result.map = value as Task['map'];
    } else {
      // For any other properties, use type assertion
      (result as unknown as Record<string, unknown>)[key] = value;
    }
  }

  result.objectives = applyObjectiveOverrides(task, taskOverride);
  if (taskOverride.finishRewards !== undefined) {
    result.finishRewards = { ...task.finishRewards, ...taskOverride.finishRewards };
  }

  return result;
}

function getTaskOverrideForMode(
  taskId: string,
  overlay: Overlay,
  gameMode: GameMode
): TaskOverride | undefined {
  const shared = overlay.tasks?.[taskId];
  const modeSpecific = overlay.modes?.[gameMode]?.tasks?.[taskId];
  if (!shared && !modeSpecific) return undefined;
  return mergeTaskOverride(shared, modeSpecific);
}

function applyTaskOverlay(task: Task, overlay: Overlay, gameMode: GameMode): Task | null {
  return applyTaskOverride(task, getTaskOverrideForMode(task.id, overlay, gameMode));
}

function getTaskAdditionsForMode(
  overlay: Overlay,
  gameMode: GameMode,
  apiTaskIds: ReadonlySet<string> = new Set()
): Task[] {
  const allAdditions = selectTaskAdditions(
    overlay.tasksAdd,
    overlay.modes?.[gameMode]?.tasksAdd,
    true
  );
  const collidingAddition = [...allAdditions.values()].find((addition) =>
    apiTaskIds.has(addition.id)
  );
  if (collidingAddition) {
    throw new Error(`Task addition '${collidingAddition.id}' collides with an API task`);
  }

  const byId = selectTaskAdditions(overlay.tasksAdd, overlay.modes?.[gameMode]?.tasksAdd, false);

  return [...byId.values()].map((addition) => {
    const { disabled: _disabled, ...task } = addition;
    return { ...task, minPlayerLevel: addition.minPlayerLevel ?? 0 };
  });
}

/**
 * Apply overlay to all tasks
 */
function applyOverlayToTasks(tasks: Task[], overlay: Overlay, gameMode: GameMode): Task[] {
  return tasks
    .map((task) => applyTaskOverlay(task, overlay, gameMode))
    .filter((task): task is Task => task !== null);
}

/**
 * Main example: Fetch tasks with overlay applied
 */
async function main() {
  const gameMode: GameMode = 'regular';
  console.log('Fetching tasks from tarkov.dev...');
  const tasks = await fetchTasksFromTarkovDev(gameMode);
  console.log(`Fetched ${tasks.length} tasks\n`);

  console.log('Fetching overlay...');
  const overlay = await fetchOverlay();
  console.log(`Overlay version: ${overlay.$meta.version}`);
  console.log(`Generated: ${overlay.$meta.generated}\n`);

  // Apply overlay
  const correctedTasks = applyOverlayToTasks(tasks, overlay, gameMode);
  const apiTaskIds = new Set(tasks.map((task) => task.id));
  const addedTasks = getTaskAdditionsForMode(overlay, gameMode, apiTaskIds);
  const allTasks = [...correctedTasks, ...addedTasks];

  // Show corrections applied
  console.log('Corrections applied:');
  for (const task of correctedTasks) {
    const original = tasks.find((t) => t.id === task.id)!;
    if (original.minPlayerLevel !== task.minPlayerLevel) {
      console.log(`  ${task.name}: level ${original.minPlayerLevel} → ${task.minPlayerLevel}`);
    }
  }
  console.log(`  Added tasks: ${addedTasks.length}`);
  console.log(`Active tasks after overlay: ${allTasks.length}`);

  // Show editions (additions)
  if (overlay.editions) {
    console.log('\nEditions available:');
    for (const edition of Object.values(overlay.editions)) {
      console.log(`  ${edition.title} (Stash Level ${edition.defaultStashLevel})`);
    }
  }
}

// Run if executed directly
runDirectly(import.meta.url, main);

export { applyTaskOverride, getTaskAdditionsForMode, getTaskOverrideForMode };
