import { findTaskById, type TaskData } from '../../src/lib/index.js';
import type { EftTask } from './eft-reference.js';

export interface Discrepancy {
  taskId: string;
  taskName: string;
  field: string;
  /** what tarkov.dev currently has */
  api: string;
  /** what the reference file says (authoritative) */
  eft: string;
}

const NUMERIC_TASK_FIELDS = ['experience', 'minPlayerLevel'] as const;
type NumericTaskField = (typeof NUMERIC_TASK_FIELDS)[number];

interface NumericDiscrepancy {
  field: NumericTaskField;
  api: number;
  eft: number;
}

export function numericDiscrepancies(eft: EftTask, api: TaskData): NumericDiscrepancy[] {
  const rows: NumericDiscrepancy[] = [];
  for (const field of NUMERIC_TASK_FIELDS) {
    const reference = eft[field];
    const upstream = api[field];
    if (reference !== undefined && upstream !== undefined && reference !== upstream) {
      rows.push({ field, api: upstream, eft: reference });
    }
  }
  return rows;
}

type ApiObjectives = Map<string, NonNullable<TaskData['objectives']>[number]>;

function objectiveCountDiscrepancies(
  eft: EftTask,
  objectives: ApiObjectives,
  report: (field: string, api: string, eft: string) => void
): void {
  for (const [id, count] of eft.counts) {
    const upstream = objectives.get(id)?.count;
    if (typeof upstream === 'number' && upstream !== count) {
      report(`objective[${id}].count`, String(upstream), String(count));
    }
  }
}

function objectiveDescriptionDiscrepancies(
  eft: EftTask,
  objectives: ApiObjectives,
  report: (field: string, api: string, eft: string) => void
): void {
  for (const [id, description] of eft.descriptions) {
    const upstream = objectives.get(id)?.description;
    if (
      typeof upstream === 'string' &&
      normalizeDescription(upstream) !== normalizeDescription(description)
    ) {
      report(`objective[${id}].description`, upstream, description);
    }
  }
}

export function compare(
  eftTasks: Map<string, EftTask>,
  apiTasks: TaskData[],
  options: { descriptions?: boolean } = {}
): {
  discrepancies: Discrepancy[];
  matched: number;
  apiMissing: number;
} {
  const discrepancies: Discrepancy[] = [];
  let matched = 0;

  for (const eft of eftTasks.values()) {
    const api = findTaskById(apiTasks, eft.id);
    if (!api) continue;
    matched += 1;

    const report = (field: string, upstream: string, reference: string): void => {
      discrepancies.push({
        taskId: eft.id,
        taskName: api.name,
        field,
        api: upstream,
        eft: reference,
      });
    };
    for (const row of numericDiscrepancies(eft, api)) {
      report(row.field, String(row.api), String(row.eft));
    }
    const objectives = new Map(
      (api.objectives ?? []).map((objective) => [objective.id, objective])
    );
    objectiveCountDiscrepancies(eft, objectives, report);
    if (options.descriptions) objectiveDescriptionDiscrepancies(eft, objectives, report);
  }

  return { discrepancies, matched, apiMissing: eftTasks.size - matched };
}

/**
 * Normalize objective text before comparison so we only flag genuine wording
 * differences, not whitespace / punctuation / case noise.
 */
function normalizeDescription(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ') // fold all punctuation/symbols to a space
    .replace(/\s+/g, ' ')
    .trim();
}

// ---------------------------------------------------------------------------
// Override cross-check (against the reference file)
// ---------------------------------------------------------------------------

/**
 * The tarkov.dev-only validator can only tell whether an override differs from
 * the API; it reads "override != API" as "keep the override". That hides the
 * case where the override itself is wrong. With the reference file as a third,
 * authoritative source we can classify each objective-level override:
 *
 *   MATCHES_REFERENCE   - override equals the reference (a genuine correction)
 *   CONFLICTS_REFERENCE - override disagrees with the reference (override is wrong)
 *   NO_REFERENCE_DATA   - reference has no value for this objective (can't judge)
 */
type CrossCheckVerdict = 'MATCHES_REFERENCE' | 'CONFLICTS_REFERENCE' | 'NO_REFERENCE_DATA';

export interface CrossCheckEntry {
  taskId: string;
  objectiveId: string;
  field: 'description' | 'count';
  verdict: CrossCheckVerdict;
  override: string;
  reference?: string;
}

/** Minimal shape of a task override's objective patch we cross-check. */
interface OverrideObjectivePatch {
  description?: unknown;
  count?: unknown;
}
interface OverrideLike {
  objectives?: Record<string, OverrideObjectivePatch>;
}

function objectiveOverrideEntries(
  taskId: string,
  objectiveId: string,
  patch: OverrideObjectivePatch,
  eft: EftTask | undefined
): CrossCheckEntry[] {
  const entries: CrossCheckEntry[] = [];
  const description = patch?.description;
  if (typeof description === 'string') {
    const reference = eft?.descriptions.get(objectiveId);
    entries.push({
      taskId,
      objectiveId,
      field: 'description',
      verdict: crossCheckVerdict(
        reference,
        (text) => normalizeDescription(text) === normalizeDescription(description)
      ),
      override: description,
      reference,
    });
  }
  if (typeof patch?.count === 'number') {
    const reference = eft?.counts.get(objectiveId);
    entries.push({
      taskId,
      objectiveId,
      field: 'count',
      verdict: crossCheckVerdict(reference, (count) => count === patch.count),
      override: String(patch.count),
      reference: reference === undefined ? undefined : String(reference),
    });
  }
  return entries;
}

function crossCheckVerdict<T extends string | number>(
  reference: T | undefined,
  matches: (reference: T) => boolean
): CrossCheckVerdict {
  if (reference === undefined) return 'NO_REFERENCE_DATA';
  return matches(reference) ? 'MATCHES_REFERENCE' : 'CONFLICTS_REFERENCE';
}

/**
 * Cross-check objective `description`/`count` overrides against the reference
 * file. Objectives the reference doesn't cover are reported as
 * NO_REFERENCE_DATA so callers can surface "can't verify" honestly.
 */
export function crossCheckOverrides(
  overrides: Record<string, OverrideLike>,
  eftTasks: Map<string, EftTask>
): CrossCheckEntry[] {
  const entries: CrossCheckEntry[] = [];
  for (const [taskId, override] of Object.entries(overrides)) {
    if (!override?.objectives) continue;
    const eft = eftTasks.get(taskId);
    for (const [objectiveId, patch] of Object.entries(override.objectives)) {
      entries.push(...objectiveOverrideEntries(taskId, objectiveId, patch, eft));
    }
  }
  return entries;
}
