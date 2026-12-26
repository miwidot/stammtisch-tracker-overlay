/** Locale patch for a single objective's locale-sensitive text */
export interface ObjectiveLocaleOverride {
  description?: string;
}

/** Locale patch for a single task's locale-sensitive fields */
export interface TaskLocaleOverride {
  name?: string;
  wikiLink?: string;
  /** ID-keyed objective locale patches */
  objectives?: Record<string, ObjectiveLocaleOverride>;
}

/** Locale patch for a single item's locale-sensitive fields */
export interface ItemLocaleOverride {
  name?: string;
  shortName?: string;
  description?: string;
  wikiLink?: string;
}

/** Locale patch for a single trader's locale-sensitive fields */
export interface TraderLocaleOverride {
  name?: string;
  description?: string;
}

/** Locale patch for a single map's locale-sensitive fields */
export interface MapLocaleOverride {
  name?: string;
  description?: string;
}

/** Locale patch for a single prestige level's locale-sensitive fields */
export interface PrestigeLocaleOverride {
  name?: string;
}

/** Locale patch for a single story objective unlock's locale-sensitive text */
export interface StoryUnlockLocaleOverride {
  note?: string;
}

/** Locale patch for a single story objective's locale-sensitive text */
export interface StoryObjectiveLocaleOverride extends ObjectiveLocaleOverride {
  notes?: string;
  /** Unlock locale patches keyed by the unlock ID within the objective */
  unlocks?: Record<string, StoryUnlockLocaleOverride>;
}

/** Locale patch for a single story chapter's locale-sensitive fields */
export interface StoryChapterLocaleOverride {
  name?: string;
  description?: string;
  notes?: string;
  activation?: { summary?: string };
  rewards?: { description?: string };
  /** ID-keyed objective locale patches */
  objectives?: Record<string, StoryObjectiveLocaleOverride>;
}

/**
 * Corrections for a single broken locale bundle, keyed by entity type then
 * entity ID. Distinct from data overrides: these apply only when the consumer
 * renders the matching locale. Not mode-specific (locale bundles are shared
 * across game modes).
 */
export interface LocaleOverlay {
  tasks?: Record<string, TaskLocaleOverride>;
  items?: Record<string, ItemLocaleOverride>;
  traders?: Record<string, TraderLocaleOverride>;
  maps?: Record<string, MapLocaleOverride>;
  prestige?: Record<string, PrestigeLocaleOverride>;
  storyChapters?: Record<string, StoryChapterLocaleOverride>;
}
