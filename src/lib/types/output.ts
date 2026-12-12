import {
  type TaskIdAliases,
  type ProgressionCounterRegistry,
  type TraderTaskGroupRegistry,
} from './progression.js';
import { type TaskOverride, type TaskAddition } from './tasks.js';
import {
  type MapOverride,
  type Edition,
  type ItemAddition,
  type SeasonalPerk,
  type CraftAddition,
  type ExtractRequirements,
  type ExtractCueEntry,
  type ModeOverlay,
} from './additions.js';
import { type StoryChapter } from './story.js';
import { type GameMode } from './modes.js';
import { type LocaleOverlay } from './locales.js';

export interface OverlayOutput {
  taskIdAliases?: TaskIdAliases;
  progressionCounters?: ProgressionCounterRegistry;
  traderTaskGroups?: TraderTaskGroupRegistry;
  tasks?: Record<string, TaskOverride>;
  tasksAdd?: Record<string, TaskAddition>;
  items?: Record<string, unknown>;
  traders?: Record<string, unknown>;
  hideout?: Record<string, unknown>;
  maps?: Record<string, MapOverride>;
  editions?: Record<string, Edition>;
  itemsAdd?: Record<string, ItemAddition>;
  storyChapters?: Record<string, StoryChapter>;
  /** Seasonal perks (BSG Seasonal Character mechanic); absent from tarkov.dev. */
  seasonalPerks?: Record<string, SeasonalPerk>;
  /** Hideout crafts missing from tarkov.dev, in tarkov.dev's craft shape. */
  craftsAdd?: Record<string, CraftAddition>;
  /** Extract requirement rules generated from the game's location definitions (eft:extracts). */
  extractRequirements?: ExtractRequirements;
  /** Hand-curated extract scene cues (flares, smoke, keys) keyed by map then extract ID. */
  extractCues?: Record<string, Record<string, ExtractCueEntry>>;
  /** One sparse overlay section for every mode advertised by tarkov.dev. */
  modes: Record<GameMode, ModeOverlay>;
  /** Per-locale corrections keyed by tarkov.dev locale code (en, de, fr, ...) */
  locales?: Record<string, LocaleOverlay>;
  $meta: OverlayMeta;
}

/** Overlay metadata */
export interface OverlayMeta {
  version: string;
  generated: string;
  sha256?: string;
}

/** Schema validation result */
export interface SchemaValidationResult {
  file: string;
  valid: boolean;
  errors?: string[];
}

/** Schema configuration for validation */
export interface SchemaConfig {
  /** Relative file path to match from src/ (e.g., "overrides/tasks.json5") */
  pattern: string;
  /** Path to schema file relative to schemas directory */
  schemaFile: string;
}

/** Shared dependencies registered before compiling source and output schemas. */
export const SHARED_SCHEMA_FILES = [
  'trader-requirement.schema.json',
  'task-shared.schema.json',
] as const;
