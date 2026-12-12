import { type OverlayComparisonDetail } from '../overlay-comparison.js';

/** Task override structure for corrections */
export interface TaskOverride {
  name?: string;
  minPlayerLevel?: number;
  wikiLink?: string;
  disabled?: boolean;
  map?: { id: string; name: string } | null;
  kappaRequired?: boolean;
  lightkeeperRequired?: boolean;
  factionName?: string;
  requiredPrestige?: { id?: string; name: string; prestigeLevel: number };
  objectives?: Record<string, ObjectiveOverride>;
  objectivesAdd?: ObjectiveAdd[];
  /** Upstream objective IDs to drop from the task (erroneous upstream objectives). */
  objectivesRemove?: string[];
  taskRequirements?: TaskRequirement[];
  taskRequirementGroups?: TaskRequirementGroup[];
  traderRequirements?: TraderRequirement[];
  otherRequirements?: TaskOtherRequirement[];
  neededKeys?: TaskKeyRequirement[];
  availableDelaySecondsMin?: number;
  availableDelaySecondsMax?: number;
  experience?: number;
  startRewards?: TaskRewards;
  finishRewards?: TaskRewards;
}

/** Task completion rewards */
export interface TaskRewards {
  items?: Array<{ item: { id?: string; name: string; shortName?: string }; count: number }>;
  traderStanding?: Array<{ trader: { id?: string; name: string }; standing: number }>;
  offerUnlock?: Array<{
    id?: string;
    trader: { id?: string; name: string };
    level: number;
    item: { id?: string; name: string; shortName?: string };
  }>;
  skillLevelReward?: Array<{
    name: string;
    level: number;
    skill?: { id: string; name: string; imageLink?: string };
  }>;
  /** Traders unlocked by the task. json.tarkov.dev serves this as an array. */
  traderUnlock?: Array<{ id: string; name: string }>;
  /** Trader dialogue made available by the task. */
  traderDialogueUnlock?: Array<{ id: string; name: string }>;
  /** Maps/locations unlocked by the task. */
  locationUnlock?: Array<{ id: string; name: string }>;
  achievement?: TaskAchievementReward[];
  customization?: TaskCustomizationReward[];
}

export interface TaskAchievementReward {
  id: string;
  name: string;
  description?: string;
}

export interface TaskCustomizationReward {
  id?: string;
  name: string;
  customizationType?: string;
  customizationTypeName?: string;
  imageLink?: string | null;
}

/** Task objective from tarkov.dev API */
export interface TaskObjective {
  id: string;
  type?: string;
  description?: string;
  count?: number;
  maps?: Array<{ id: string; name: string }>;
  items?: TaskItemRef[];
  markerItem?: TaskItemRef;
  questItem?: TaskItemRef;
  useAny?: TaskItemRef[];
  usingWeapon?: TaskItemRef[];
  usingWeaponMods?: Array<TaskItemRef[]>;
  item?: TaskItemRef;
  containsAll?: TaskItemRef[];
  requiredKeys?: Array<TaskItemRef[]>;
  foundInRaid?: boolean;
  zones?: ObjectiveZone[];
  possibleLocations?: ObjectivePossibleLocation[];
  wearing?: Array<TaskItemRef[]>;
  notWearing?: TaskItemRef[];
  minDurability?: number;
  maxDurability?: number;
  distance?: number;
  timeFromHour?: number;
  timeUntilHour?: number;
  optional?: boolean;
}

/** Task item reference */
export interface TaskItemRef {
  id: string;
  name: string;
  shortName?: string;
}

export interface ObjectiveZone {
  map?: { id: string; name: string };
  outline?: Array<{ x: number; y?: number; z: number }>;
  position?: { x: number; y?: number; z: number };
  top?: number;
  bottom?: number;
}

export interface ObjectiveZoneAdd extends Omit<ObjectiveZone, 'map' | 'outline'> {
  map: { id: string; name: string };
  outline: Array<{ x: number; y?: number; z: number }>;
}

export interface ObjectivePossibleLocation {
  map?: { id: string; name: string };
  positions?: Array<{ x: number; y?: number; z: number }>;
}

export interface ObjectivePossibleLocationAdd extends Omit<
  ObjectivePossibleLocation,
  'map' | 'positions'
> {
  map: { id: string; name: string };
  positions: Array<{ x: number; y?: number; z: number }>;
}

/** Objective override for nested corrections */
export interface ObjectiveOverride extends Omit<Partial<TaskObjective>, 'id'> {}

/** Objective addition for missing objectives */
/** Task item reference for added objectives (allows name-only references) */
export interface TaskItemRefAdd {
  id?: string;
  name: string;
  shortName?: string;
}

/** Objective addition for missing objectives */
export interface ObjectiveAdd extends Omit<
  Partial<TaskObjective>,
  'id' | 'description' | 'items' | 'zones' | 'possibleLocations'
> {
  id: string;
  description: string;
  items?: TaskItemRefAdd[];
  zones?: ObjectiveZoneAdd[];
  possibleLocations?: ObjectivePossibleLocationAdd[];
}

/** Task requirement reference */
export interface TaskRequirement {
  task: { id: string; name: string };
  status?: string[];
  /** Optional upstream explanation/provenance for the requirement. */
  notes?: string;
}

/**
 * An OR group of task requirements. Entries in the normal `taskRequirements`
 * array are ANDed; a group is used when one of several task IDs satisfies the
 * same slot in an unlock path. The status array on each entry is itself an OR
 * over the accepted statuses for that task.
 */
export type TaskRequirementGroup = TaskRequirement[];

/** A map/key pair needed to enter a raid for a task objective. */
export interface TaskKeyRequirement {
  map: { id: string; name: string };
  keys: TaskItemRef[];
}

/** A task's dialogue flag requirement as served by json.tarkov.dev. */
export interface TaskDialogueRequirement {
  id: string;
  type: 'dialogue';
  traders: Array<{ id: string; name: string }>;
}

/** An overlay start gate tied to a specific story objective, not chapter completion. */
export interface TaskStoryObjectiveRequirement {
  id: string;
  type: 'storyObjective';
  storyChapter: { id: string; name: string };
  objective: { id: string; name: string };
}

/** A task's persistent numeric global-variable requirement. */
export interface TaskGlobalVariableRequirement {
  id: string;
  type: 'globalVariable';
  variableId: string;
  compareMethod: TraderRequirementCompareMethod | '==';
  value: number;
}

/**
 * Future/unknown upstream requirement types are retained instead of being
 * silently discarded. The unlock evaluator treats them as unknown until a
 * consumer supplies a state adapter for that type.
 */
export interface TaskUnknownOtherRequirement {
  id: string;
  type: string;
  [key: string]: unknown;
}

export type TaskOtherRequirement =
  | TaskDialogueRequirement
  | TaskGlobalVariableRequirement
  | TaskStoryObjectiveRequirement
  | TaskUnknownOtherRequirement;

/**
 * Comparison methods json.tarkov.dev serves for trader requirements. Loyalty
 * Level (`level`) entries use `>=`; reputation entries use `>=`, `<=`, and `<`.
 */
export type TraderRequirementCompareMethod = '>=' | '<=' | '>' | '<' | '=';

/** Shared fields for trader requirements in json.tarkov.dev's discriminated shape. */
interface TraderRequirementBase {
  id: string;
  trader: { id: string; name: string };
}

/** Trader Loyalty Level requirement (LL1-LL4). */
export interface TraderLevelRequirement extends TraderRequirementBase {
  requirementType: 'level';
  compareMethod: '>=';
  value: 1 | 2 | 3 | 4;
}

/** Trader reputation threshold requirement (trader rep / scav karma). */
export interface TraderReputationRequirement extends TraderRequirementBase {
  requirementType: 'reputation';
  compareMethod: TraderRequirementCompareMethod;
  value: number;
}

/**
 * Trader requirement in json.tarkov.dev's discriminated shape.
 *
 * `id` is an upstream requirement id or a deterministic synthetic id (see
 * `SYNTHETIC_REQUIREMENT_ID_PREFIX`). The adapter also assigns synthetic ids
 * when an upstream requirement has no id. The id is the merge identity
 * consumers use to patch-by-id rather than replace the whole array.
 */
export type TraderRequirement = TraderLevelRequirement | TraderReputationRequirement;

/**
 * Prefix identifying deterministic synthetic requirement ids. Synthetic ids
 * may be authored in overlay data or assigned by the API adapter when an
 * upstream requirement omits its id.
 */
export const SYNTHETIC_REQUIREMENT_ID_PREFIX = 'overlay.';

/** Task addition structure for new tasks not in tarkov.dev */
export interface TaskAddition {
  id: string;
  name: string;
  wikiLink: string;
  trader: { id?: string; name: string };
  map?: { id: string; name: string } | null;
  minPlayerLevel?: number;
  factionName?: string;
  requiredPrestige?: { id?: string; name: string; prestigeLevel: number };
  objectives: TaskObjectiveAdd[];
  /** Other task completions that fail this task. */
  failConditions?: Array<{
    id: string;
    type: 'taskStatus';
    description?: string;
    task: TaskRequirement['task'];
    status: ['complete'];
  }>;
  taskRequirements?: TaskRequirement[];
  taskRequirementGroups?: TaskRequirementGroup[];
  traderRequirements?: TraderRequirement[];
  otherRequirements?: TaskOtherRequirement[];
  neededKeys?: TaskKeyRequirement[];
  availableDelaySecondsMin?: number;
  availableDelaySecondsMax?: number;
  experience?: number;
  startRewards?: TaskRewards;
  finishRewards?: TaskRewards;
  kappaRequired?: boolean;
  lightkeeperRequired?: boolean;
  disabled?: boolean;
}

/** Objective definition for task additions */
export interface TaskObjectiveAdd extends Omit<
  Partial<TaskObjective>,
  'id' | 'description' | 'zones' | 'possibleLocations'
> {
  id: string;
  description: string;
  zones?: ObjectiveZoneAdd[];
  possibleLocations?: ObjectivePossibleLocationAdd[];
}

/** Task data from tarkov.dev API */
export interface TaskData {
  /** Present only when upstream explicitly exposes gameplay visibility. */
  disabled?: boolean;
  id: string;
  name: string;
  /** Trader that offers the task. */
  trader?: { id: string; name: string };
  minPlayerLevel?: number;
  wikiLink?: string;
  map?: { id: string; name: string } | null;
  kappaRequired?: boolean;
  lightkeeperRequired?: boolean;
  factionName?: string;
  requiredPrestige?: { id?: string; name: string; prestigeLevel: number };
  taskRequirements?: TaskRequirement[];
  taskRequirementGroups?: TaskRequirementGroup[];
  traderRequirements?: TraderRequirement[];
  /** Hidden start conditions (dialogue flags and global variables). */
  otherRequirements?: TaskOtherRequirement[];
  /** Keys needed for the task's raid/objective, not a task-unlock condition. */
  neededKeys?: TaskKeyRequirement[];
  /** Timing metadata for delayed availability after the start gate is met. */
  availableDelaySecondsMin?: number;
  availableDelaySecondsMax?: number;
  objectives?: TaskObjective[];
  experience?: number;
  startRewards?: TaskRewards;
  finishRewards?: TaskRewards;
}

/** Validation result for a single override */
export interface ValidationResult {
  id: string;
  name: string;
  status: ValidationStatus;
  stillNeeded: boolean;
  details: ValidationDetail[];
  comparison?: OverlayComparisonDetail[];
}

/** Possible validation statuses */
export type ValidationStatus = 'NEEDED' | 'FIXED' | 'NOT_FOUND' | 'REMOVED_FROM_API';

/** Detail about a specific field validation */
export interface ValidationDetail {
  field: string;
  status: 'needed' | 'fixed' | 'check' | 'info';
  message: string;
}
