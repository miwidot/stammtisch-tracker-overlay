import { type TaskOverride, type TaskAddition } from './tasks.js';
import { type PrestigeOverride } from './progression.js';

export interface MapExtractAddition {
  id: string;
  name: string;
  faction: 'pmc' | 'scav' | 'shared';
  position: { x: number; y: number; z: number };
  top?: number;
  bottom?: number;
}

export interface MapOverride {
  disabled?: boolean;
  extractsAdd?: MapExtractAddition[];
}

/** Mode-specific overlay data */
export interface ModeOverlay {
  tasks?: Record<string, TaskOverride>;
  tasksAdd?: Record<string, TaskAddition>;
  prestige?: Record<string, PrestigeOverride>;
  maps?: Record<string, MapOverride>;
}

/**
 * Items/categories a seasonal-perk effect applies to, matching tarkov.dev's
 * served `ItemFilters` shape: arrays of tarkov.dev ids (item template ids for
 * items, item-category node ids for categories). Ids only - names resolve via
 * tarkov.dev's locale system, so no strings are hard-coded here.
 */
export interface SeasonalPerkItemFilter {
  allowedCategories?: string[];
  allowedItems?: string[];
  excludedCategories?: string[];
  excludedItems?: string[];
}

/** A single effect granted or imposed by a seasonal perk. */
export interface SeasonalPerkEffect {
  /** BSG effect identifier, e.g. "pmc_experience_multiplicator". */
  effectId: string;
  /** Multiplier applied by the effect, when it is multiplicative. */
  multiplicator?: number;
  multiplicatorPrimary?: number;
  multiplicatorSecondary?: number;
  /** Integer magnitude for effects like skill_level_preset. */
  intValue?: number;
  /** Skills the effect targets (skill_* effects). */
  skillIds?: string[];
  /** Items/categories the effect applies to (tarkov.dev ItemFilters shape). */
  itemFilter?: SeasonalPerkItemFilter;
  /** Pass any other BSG effect fields through untouched. */
  [key: string]: unknown;
}

/** Raw effects missing from upstream pvp-season/season, keyed by BSG perk id. */
export interface SeasonalPerk {
  id: string;
  effects: SeasonalPerkEffect[];
}

/** An input or output item of a craft (tarkov.dev item id + count). */
export interface CraftItemRef {
  item: string;
  count: number;
  /** e.g. `{ tool: true }` for a returned tool. */
  attributes?: Record<string, unknown>;
}

/**
 * A hideout craft missing from tarkov.dev, in tarkov.dev's craft shape so it can
 * be merged into the crafts list and adopted upstream directly.
 */
export interface CraftAddition {
  id: string;
  /** tarkov.dev hideout station id. */
  station: string;
  /** Required station level. */
  level: number;
  /**
   * Id of the task that unlocks the craft. `null` on quest-gated crafts whose
   * unlocking task id is not yet known (fillable placeholder); omitted when the
   * craft has no task unlock, matching tarkov.dev.
   */
  taskUnlock?: string | null;
  /** Production time in seconds. */
  duration: number;
  requiredItems: CraftItemRef[];
  requiredQuestItems?: unknown[];
  gameEditions?: string[];
  productItem: CraftItemRef;
}

export interface ItemAddition {
  id: string;
  name: string;
  shortName?: string;
  [field: string]: unknown;
}
export interface Edition {
  id: string;
  title: string;
  value: number;
  defaultStashLevel: number;
  defaultCultistCircleLevel: number;
  traderRepBonus: Record<string, number>;
  excludedTaskIds?: string[];
  exclusiveTaskIds?: string[];
  [field: string]: unknown;
}
export interface ExtractCueEntry {
  name: string;
  reference: string;
  cues: (
    { type: 'key'; item: string } | { type: 'green_flare' | 'flare' | 'green_smoke'; item?: string }
  )[];
}
export type ExtractRule = {
  type: string;
  item?: string;
  count?: number;
  countPve?: number;
  vehicle?: boolean;
  slot?: string;
  percent?: number;
  percentPve?: number;
  min?: number;
  max?: number;
  minPve?: number;
  maxPve?: number;
};
export type ExtractEntry = {
  name: string;
  rules?: ExtractRule[];
  pvp?: ExtractRule[];
  seasonal?: ExtractRule[];
};

interface ExtractSource {
  clientBuild: string;
  definitionsSha256: string;
}
export interface ExtractRequirements {
  sources: { regular: ExtractSource; 'pvp-season'?: ExtractSource };
  maps: Record<string, Record<string, ExtractEntry>>;
}
