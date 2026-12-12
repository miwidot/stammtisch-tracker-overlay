#!/usr/bin/env tsx
/**
 * Validation script to check if overlay corrections are still needed
 *
 * This script queries the tarkov.dev API and compares current API data
 * with our overlay corrections to determine which overrides are still
 * necessary and which have been fixed upstream.
 *
 * Usage:
 *   npm run check-overrides
 *   npm run check-overrides -- --fail-on-stale
 *   npm run check-overrides -- --strict --fail-on-upstream
 *
 * Flags (all off by default; without them the script only reports):
 *   --strict            Fail when the overlay is inconsistent or data is being
 *                       served incorrectly (see `actionable` in main()). CI enables this.
 *   --fail-on-stale     Fail when the overlay carries data tarkov.dev now
 *                       supplies itself. This is what CI runs.
 *   --fail-on-upstream  Fail on upstream data-quality regressions. Off by
 *                       default and deliberately NOT part of the CI gate: these
 *                       problems originate in tarkov.dev's data, so no
 *                       contributor can fix one, and gating PRs on it would
 *                       block every merge until upstream repaired their data.
 *                       Intended for the scheduled monitoring job, which opens
 *                       an issue instead of failing a PR. The diagnostic is
 *                       always printed regardless of this flag.
 *
 * Exit codes:
 *   0 - Ran to completion with no problem that an enabled gate fails on
 *   1 - Error occurred during validation (network, parse, unexpected throw)
 *   2 - Overlay inconsistency / data served incorrectly  (--strict)
 *   3 - Overlay carries data now supplied upstream       (--fail-on-stale)
 *   4 - Upstream data-quality regression                 (--fail-on-upstream)
 *
 * When more than one gate would fail, every applicable summary is printed and
 * the most specific classification wins: 4 (upstream's problem) before
 * 2 (our overlay is wrong) before 3 (our overlay is merely redundant).
 */

export { loadReferenceQuestIds } from './check-overrides/loaders.js';
export { checkMapData, checkEntityData } from './check-overrides/entities.js';
export {
  type AdditionStatus,
  type AdditionResult,
  type EditionTaskReference,
  normalizeWikiLink,
  checkTaskAdditions,
  checkEditionTaskReferences,
} from './check-overrides/task-additions.js';
export {
  type RequirementTypeCounts,
  countRequirementTypes,
  type ValidationExitCode,
  type ValidationGateCounts,
  getValidationExitCode,
} from './check-overrides/gates.js';
export { printLocaleResults } from './check-overrides/locales.js';
export { printReferenceCrossCheck } from './check-overrides/reference.js';
export {
  validateModeTaskOverrides,
  validateSharedTaskOverrides,
  checkSharedTaskOverrides,
  checkModeOverrides,
} from './check-overrides/task-retirement.js';
import { isDirectExecution } from '../src/lib/script-utils.js';
import { main } from './check-overrides/cli.js';
if (isDirectExecution(import.meta.url)) main();
