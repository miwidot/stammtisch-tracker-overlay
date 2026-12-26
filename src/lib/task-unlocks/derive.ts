import {
  isRecord,
  denseArray,
  type TaskUnlockCondition,
  isTaskRef,
  unknownRequirementCondition,
  isNonEmptyString,
  isFiniteNumber,
  isCompareMethod,
  type TaskUnlockDerivationOptions,
  isValidPrestigeRequirement,
  type TaskUnlockTiming,
  isInvalidTiming,
  hasPositiveTiming,
  type TaskUnlockDefinition,
} from './model.js';
import {
  type TraderRequirement,
  type TaskOtherRequirement,
  type TaskDialogueRequirement,
  type TaskStoryObjectiveRequirement,
  type TaskUnknownOtherRequirement,
  type TaskGlobalVariableRequirement,
  type TaskData,
} from '../types.js';

const DEFAULT_TASK_STATUSES = ['complete'];

/** Normalize the statuses accepted by one upstream task prerequisite. */
function statusesFor(requirement: unknown): string[] | undefined {
  if (!isRecord(requirement) || requirement.status === undefined) {
    return [...DEFAULT_TASK_STATUSES];
  }
  if (!Array.isArray(requirement.status)) return undefined;
  const statuses = denseArray(requirement.status);
  if (statuses.some((status) => typeof status !== 'string')) return undefined;

  return [...new Set(statuses)];
}

/** Convert one task prerequisite into a task-status unlock condition. */
function taskRequirementCondition(requirement: unknown): TaskUnlockCondition {
  if (!isRecord(requirement) || !isTaskRef(requirement.task)) {
    return unknownRequirementCondition(
      isRecord(requirement) ? requirement.id : undefined,
      'taskRequirement'
    );
  }
  const statuses = statusesFor(requirement);
  if (statuses === undefined) {
    return unknownRequirementCondition(requirement.id, 'taskRequirementStatus');
  }
  return {
    type: 'taskStatus',
    task: requirement.task,
    statuses,
  };
}

function invalidTraderRequirement(requirement: TraderRequirement): boolean {
  return (
    !isRecord(requirement) ||
    !isNonEmptyString(requirement.id) ||
    !isTaskRef(requirement.trader) ||
    !isFiniteNumber(requirement.value) ||
    !isCompareMethod(requirement.compareMethod) ||
    (requirement.requirementType !== 'level' && requirement.requirementType !== 'reputation')
  );
}

/** Convert one trader-level or trader-reputation prerequisite into a condition. */
function traderRequirementCondition(requirement: TraderRequirement): TaskUnlockCondition {
  if (invalidTraderRequirement(requirement)) {
    return unknownRequirementCondition(
      isRecord(requirement) ? requirement.id : undefined,
      isRecord(requirement) ? requirement.requirementType : undefined
    );
  }

  if (requirement.requirementType === 'level') return traderLevelCondition(requirement);

  return {
    type: 'traderReputation',
    requirementId: requirement.id,
    trader: requirement.trader,
    compareMethod: requirement.compareMethod,
    value: requirement.value,
  };
}

function traderLevelCondition(
  requirement: Extract<TraderRequirement, { requirementType: 'level' }>
): TaskUnlockCondition {
  if (
    requirement.compareMethod !== '>=' ||
    !Number.isInteger(requirement.value) ||
    requirement.value < 1 ||
    requirement.value > 4
  ) {
    return unknownRequirementCondition(requirement.id, requirement.requirementType);
  }
  return {
    type: 'traderLevel',
    requirementId: requirement.id,
    trader: requirement.trader,
    compareMethod: requirement.compareMethod,
    value: requirement.value,
  };
}

function dialogueCondition(
  dialogue: TaskDialogueRequirement | TaskUnknownOtherRequirement
): TaskUnlockCondition {
  if (
    !isNonEmptyString(dialogue.id) ||
    !Array.isArray(dialogue.traders) ||
    dialogue.traders.length === 0 ||
    denseArray(dialogue.traders).some((trader) => !isTaskRef(trader))
  ) {
    return unknownRequirementCondition(dialogue.id, dialogue.type);
  }
  return {
    type: 'dialogue',
    requirementId: dialogue.id,
    traders: dialogue.traders,
  };
}

function globalVariableCondition(
  globalVariable: TaskGlobalVariableRequirement | TaskUnknownOtherRequirement
): TaskUnlockCondition {
  if (
    !isNonEmptyString(globalVariable.id) ||
    !isNonEmptyString(globalVariable.variableId) ||
    !isCompareMethod(globalVariable.compareMethod) ||
    !isFiniteNumber(globalVariable.value)
  ) {
    return unknownRequirementCondition(globalVariable.id, globalVariable.type);
  }
  return {
    type: 'globalVariable',
    requirementId: globalVariable.id,
    variableId: globalVariable.variableId,
    compareMethod: globalVariable.compareMethod,
    value: globalVariable.value,
  };
}

function storyObjectiveCondition(
  requirement: TaskStoryObjectiveRequirement | TaskUnknownOtherRequirement
): TaskUnlockCondition {
  if (
    !isNonEmptyString(requirement.id) ||
    !isTaskRef(requirement.storyChapter) ||
    !isTaskRef(requirement.objective)
  ) {
    return unknownRequirementCondition(requirement.id, requirement.type);
  }
  return {
    type: 'storyObjective',
    requirementId: requirement.id,
    storyChapter: requirement.storyChapter,
    objective: requirement.objective,
  };
}

/** Convert a known or future hidden requirement into an unlock condition. */
function otherRequirementCondition(requirement: TaskOtherRequirement): TaskUnlockCondition {
  if (!isRecord(requirement) || typeof requirement.type !== 'string') {
    return unknownRequirementCondition(
      isRecord(requirement) ? requirement.id : undefined,
      isRecord(requirement) ? requirement.type : undefined
    );
  }

  if (requirement.type === 'storyObjective') return storyObjectiveCondition(requirement);

  if (requirement.type === 'dialogue') return dialogueCondition(requirement);

  if (requirement.type === 'globalVariable') return globalVariableCondition(requirement);

  return unknownRequirementCondition(requirement.id, requirement.type);
}

/** Return the story branches that explicitly name a task as their unlock. */
function storyAlternativeConditions(
  taskId: string,
  storyChapters: TaskUnlockDerivationOptions['storyChapters']
): TaskUnlockCondition[][] {
  const alternatives: TaskUnlockCondition[][] = [];
  const seenChapterIds = new Set<string>();

  for (const chapter of Object.values(storyChapters ?? {})) {
    if (!isRecord(chapter)) continue;
    if (
      !Array.isArray(chapter.questUnlocks) ||
      !chapter.questUnlocks.some((quest) => isRecord(quest) && quest.id === taskId)
    ) {
      continue;
    }

    if (typeof chapter.id !== 'string' || chapter.id.length === 0) {
      alternatives.push([unknownRequirementCondition(undefined, 'malformed-story-chapter')]);
      continue;
    }

    const chapterId = chapter.id;
    const chapterName = typeof chapter.name === 'string' ? chapter.name : chapterId;
    if (seenChapterIds.has(chapterId)) continue;

    seenChapterIds.add(chapterId);
    alternatives.push([
      {
        type: 'storyChapterProgress',
        storyChapter: { id: chapterId, name: chapterName },
      },
    ]);
  }

  return alternatives;
}

/** Convert a possibly malformed task-requirement array without failing open. */
function taskRequirementConditions(value: unknown): TaskUnlockCondition[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return [unknownRequirementCondition(undefined, 'taskRequirements')];
  return denseArray(value).map(taskRequirementCondition);
}

/** Convert OR groups while preserving an unknown state for malformed input. */
function taskRequirementGroupConditions(value: unknown): TaskUnlockCondition[][] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    return [[unknownRequirementCondition(undefined, 'taskRequirementGroups')]];
  }
  return denseArray(value).map((group) =>
    Array.isArray(group) && group.length > 0
      ? denseArray(group).map(taskRequirementCondition)
      : [unknownRequirementCondition(undefined, 'taskRequirementGroup')]
  );
}

/** Derive the minimum-player-level condition when the task declares one. */
function playerLevelCondition(task: TaskData): TaskUnlockCondition | undefined {
  if (task.minPlayerLevel === undefined) return undefined;
  if (!isFiniteNumber(task.minPlayerLevel)) {
    return unknownRequirementCondition(undefined, 'playerLevel');
  }
  if (task.minPlayerLevel === 0) return undefined;
  if (task.minPlayerLevel < 0) return unknownRequirementCondition(undefined, 'playerLevel');
  return { type: 'playerLevel', compareMethod: '>=', value: task.minPlayerLevel };
}

/** Derive the faction condition when the task is faction-specific. */
function factionCondition(task: TaskData): TaskUnlockCondition | undefined {
  if (task.factionName === undefined) return undefined;
  if (typeof task.factionName !== 'string') {
    return unknownRequirementCondition(undefined, 'faction');
  }
  if (task.factionName.toLowerCase() === 'any') return undefined;
  if (task.factionName.length === 0) {
    return unknownRequirementCondition(undefined, 'faction');
  }
  return { type: 'faction', faction: task.factionName };
}

/** Derive the prestige condition when the task requires a prestige level. */
function prestigeCondition(task: TaskData): TaskUnlockCondition | undefined {
  const prestige = task.requiredPrestige;
  if (prestige === undefined) return undefined;
  if (!isValidPrestigeRequirement(prestige)) {
    return unknownRequirementCondition(undefined, 'prestigeLevel');
  }
  return {
    type: 'prestigeLevel',
    prestige,
    compareMethod: '>=',
    value: prestige.prestigeLevel,
  };
}

/** Derive the task-level conditions shared by every unlock path. */
function deriveCommonUnlockConditions(task: TaskData): TaskUnlockCondition[] {
  const all = [playerLevelCondition(task), factionCondition(task), prestigeCondition(task)].filter(
    (condition): condition is TaskUnlockCondition => condition !== undefined
  );

  if (Array.isArray(task.traderRequirements)) {
    for (const requirement of task.traderRequirements) {
      all.push(traderRequirementCondition(requirement));
    }
  } else if (task.traderRequirements !== undefined) {
    all.push(unknownRequirementCondition(undefined, 'traderRequirements'));
  }

  if (Array.isArray(task.otherRequirements)) {
    for (const requirement of task.otherRequirements) {
      all.push(otherRequirementCondition(requirement));
    }
  } else if (task.otherRequirements !== undefined) {
    all.push(unknownRequirementCondition(undefined, 'otherRequirements'));
  }

  return all;
}

/** Derive timing metadata only when the task declares a positive delay. */
function deriveTaskTiming(task: TaskData): TaskUnlockTiming | undefined {
  const minSeconds = task.availableDelaySecondsMin;
  const maxSeconds = task.availableDelaySecondsMax;
  if (minSeconds === undefined && maxSeconds === undefined) return undefined;

  const timing = { minSeconds, maxSeconds };
  return isInvalidTiming(timing) || hasPositiveTiming(timing) ? timing : undefined;
}

/**
 * Convert the fields published by json.tarkov.dev into an explicit unlock
 * definition. No dependency is inferred from task order, name, map, or
 * objective text; story alternatives are taken only from explicit overlay
 * `storyChapters` data supplied through options.
 */
export function deriveTaskUnlockDefinition(
  task: TaskData,
  options: TaskUnlockDerivationOptions = {}
): TaskUnlockDefinition {
  const timing = deriveTaskTiming(task);
  const definition: TaskUnlockDefinition = {
    all: deriveCommonUnlockConditions(task),
    taskRequirements: taskRequirementConditions(task.taskRequirements),
    anyOf: taskRequirementGroupConditions(task.taskRequirementGroups),
    context: {},
  };

  if (task.trader !== undefined && isTaskRef(task.trader)) {
    definition.context.trader = task.trader;
  } else {
    // Every upstream task currently has a task giver. Missing or malformed
    // data must not silently remove the account-level trader gate.
    definition.all.push(unknownRequirementCondition(undefined, 'trader'));
  }
  if (task.map !== undefined && task.map !== null) {
    if (isTaskRef(task.map)) definition.context.map = task.map;
    else definition.all.push(unknownRequirementCondition(undefined, 'map'));
  }
  if (task.lightkeeperRequired === true) {
    definition.context.lightkeeperRequired = true;
  } else if (task.lightkeeperRequired !== undefined && task.lightkeeperRequired !== false) {
    definition.all.push(unknownRequirementCondition(undefined, 'lightkeeperRequired'));
  }

  if (timing) definition.timing = timing;

  if (task.neededKeys?.length) {
    definition.completion = { neededKeys: task.neededKeys };
  }

  const alternatives = storyAlternativeConditions(task.id, options.storyChapters);
  return alternatives.length
    ? withTaskUnlockAlternatives(definition, alternatives, true)
    : definition;
}

/**
 * Attach externally modeled alternatives, for example a story chapter that
 * unlocks a task. An alternative is explicit; this helper never derives one
 * from task order or from a global-variable ID.
 */
export function withTaskUnlockAlternatives(
  definition: TaskUnlockDefinition,
  alternatives: TaskUnlockCondition[][],
  exclusive = true
): TaskUnlockDefinition {
  if (
    !Array.isArray(alternatives) ||
    alternatives.length === 0 ||
    denseArray(alternatives).some((branch) => !Array.isArray(branch) || branch.length === 0)
  ) {
    throw new Error(
      'Task unlock alternatives must contain at least one branch and at least one condition per branch'
    );
  }

  return {
    ...definition,
    alternatives,
    alternativesExclusive: exclusive,
  };
}
