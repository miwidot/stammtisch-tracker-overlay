import { type GameMode } from './modes.js';

/** Correction to a single condition within a prestige level's requirements */
export interface PrestigeConditionOverride {
  type?: string;
  /** Corrected task reference for a taskStatus condition (tarkov.dev task id or overlay tasksAdd id) */
  task?: string;
  status?: string[];
  playerLevel?: number;
  skill?: string;
  level?: number;
}

/** Storyline requirement shown by the in-game prestige screen */
export type PrestigeStoryRequirement =
  | {
      type: 'storyChapterStatus';
      /** Story chapter id from storyChapters, e.g. tour */
      storyChapter: string;
      /** Display name from the in-game prestige screen */
      name: string;
      /** Required status for the story chapter */
      status: string[];
    }
  | {
      type: 'storyObjectiveStatus';
      /** Story chapter id from storyChapters, e.g. the-ticket */
      storyChapter: string;
      /** Objective id inside the story chapter when only one objective is required */
      objective: string;
      /** Display name from the in-game prestige screen */
      name: string;
      /** Required status for the story objective */
      status: string[];
    };

/** Correction to a single prestige level, keyed by tarkov.dev prestige id */
export interface PrestigeOverride {
  prestigeLevel?: number;
  name?: string;
  /** Per-condition patches keyed by the prestige condition id */
  conditions?: Record<string, PrestigeConditionOverride>;
  /** Authoritative story-chapter requirements; empty array means none */
  storyRequirements?: PrestigeStoryRequirement[];
}

/** Built overlay output structure */
/** Evidence-scoped mapping from a condition target to task or group completions. */
export interface ProgressionCounterDefinition {
  /** Informational pool identity; never an extra trader-loyalty gate or counting evidence. */
  pool?: { traderId: string; loyaltyLevel: number };
  /** Explicit compatibility revision; callers must select the same revision. */
  revision: string;
  verification: 'verified' | 'unresolved';
  coverage: 'complete' | 'partial';
  /** Candidates only unless verification and coverage permit evaluation. */
  derivation:
    | { type: 'distinctTaskCompletions'; taskIds: string[] }
    /**
     * One point per group; a task belongs to at most one group. A task-ID list earns its point
     * once every member is complete; `{ anyOf }` once any member is (alternatives such as faction
     * variants). The published Mechanic faction pairs all use `anyOf`.
     */
    | { type: 'taskGroupCompletions'; groups: Array<string[] | { anyOf: string[] }> };
  /** Public evidence for the mapping, including contribution and reset semantics. */
  proof: string[];
}

/** Mode -> condition variableId -> mapping. No cross-mode fallback. */
export type ProgressionCounterRegistry = Partial<
  Record<GameMode, Record<string, ProgressionCounterDefinition>>
>;

/**
 * The client's per-task `tierAccessory`: 0 is the "Essential Tasks" trader-list group and 1-4
 * are "Loyalty Level 1-4". Display grouping only, never an availability gate.
 */
export type TraderTaskGroup = 0 | 1 | 2 | 3 | 4;

/** Mode -> task id -> group. A missing task means its group is unknown. */
export type TraderTaskGroupRegistry = Partial<Record<GameMode, Record<string, TraderTaskGroup>>>;

export interface TaskIdAliasMapping {
  tasks: Record<string, string>;
  objectives: Record<string, { id: string; taskId: string }>;
}

/** Permanent identity mappings. No cross-mode fallback or inferred mappings. */
export interface TaskIdAliases {
  schemaVersion: 1;
  modes: Record<GameMode, TaskIdAliasMapping>;
}
