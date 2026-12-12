import { type TaskData, type GameMode } from '../../src/lib/index.js';

/** Count of trader requirements by semantic type. */
export type RequirementTypeCounts = { level: number; reputation: number };

/**
 * Count trader requirements by semantic type for a task list.
 *
 * Exported for tests; `check-overrides` prints this per game mode so the
 * level/reputation split is visible (issue #274 acceptance: "CI reports
 * requirement counts by semantic type and mode").
 */
export function countRequirementTypes(tasks: TaskData[]): RequirementTypeCounts {
  const counts: RequirementTypeCounts = { level: 0, reputation: 0 };
  for (const task of tasks) {
    for (const req of task.traderRequirements ?? []) {
      if (req.requirementType === 'level') counts.level += 1;
      else if (req.requirementType === 'reputation') counts.reputation += 1;
    }
  }
  return counts;
}

export type ValidationExitCode = 0 | 2 | 3 | 4;

export type ValidationGateCounts = {
  strict: boolean;
  failOnStale: boolean;
  /** Opt-in; see the `--fail-on-upstream` note in this file's header. */
  failOnUpstream: boolean;
  actionable: number;
  staleProblems: number;
  upstreamProblems: number;
};

/**
 * Select the exit code for the validation gates.
 *
 * Upstream data-quality regressions take precedence because they are distinct
 * from overlay inconsistencies and stale overlay fields: they describe a problem
 * in tarkov.dev's data rather than in ours. They are gated behind their own
 * opt-in flag so that a regression nobody here can fix cannot block every PR;
 * the caller prints the diagnostic either way.
 */
export function getValidationExitCode({
  strict,
  failOnStale,
  failOnUpstream,
  actionable,
  staleProblems,
  upstreamProblems,
}: ValidationGateCounts): ValidationExitCode {
  if (failOnUpstream && upstreamProblems > 0) return 4;
  if (strict && actionable > 0) return 2;
  if (failOnStale && staleProblems > 0) return 3;
  return 0;
}

export type GateCounts = Pick<
  ValidationGateCounts,
  'actionable' | 'staleProblems' | 'upstreamProblems'
>;
export type TasksByMode = Partial<Record<GameMode, TaskData[]>>;
