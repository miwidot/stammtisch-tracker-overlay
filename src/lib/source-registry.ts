import { SUPPORTED_GAME_MODES } from './types/modes.js';
import type {
  SchemaConfig,
  StoryChapter,
  TaskIdAliases,
  ProgressionCounterRegistry,
} from './types.js';
import { assertTaskIdAliases } from './task-id-aliases.js';
import { assertStoryObjectiveParents } from './story-objective-parents.js';
import { assertDisjointCounterGroups } from './task-progression.js';

interface SourceSection extends SchemaConfig {
  /** Includes explicit reports for sources with no upstream counterpart. */
  comparison: boolean;
  /** Empty JSON5 objects are allowed unless explicitly forbidden. */
  allowEmpty?: boolean;
  assert?: (value: unknown) => void;
}

export const SOURCE_REGISTRY: SourceSection[] = [
  {
    pattern: 'additions/taskIdAliases.json5',
    allowEmpty: false,
    assert: (value) => assertTaskIdAliases(value as TaskIdAliases),
    schemaFile: 'task-id-aliases.schema.json',
    comparison: true,
  },
  {
    pattern: 'overrides/items.json5',
    schemaFile: 'entity-overrides.schema.json',
    comparison: true,
  },
  {
    pattern: 'overrides/traders.json5',
    schemaFile: 'entity-overrides.schema.json',
    comparison: true,
  },
  {
    pattern: 'overrides/hideout.json5',
    schemaFile: 'entity-overrides.schema.json',
    comparison: true,
  },
  {
    pattern: 'additions/progressionCounters.json5',
    assert: (value) => assertDisjointCounterGroups(value as ProgressionCounterRegistry),
    schemaFile: 'progression-counter.schema.json',
    comparison: true,
  },
  {
    pattern: 'additions/traderTaskGroups.json5',
    schemaFile: 'trader-task-group.schema.json',
    comparison: true,
  },
  { pattern: 'overrides/tasks.json5', schemaFile: 'task-override.schema.json', comparison: true },
  { pattern: 'overrides/maps.json5', schemaFile: 'map-override.schema.json', comparison: true },
  ...SUPPORTED_GAME_MODES.flatMap((mode) => [
    {
      pattern: `overrides/modes/${mode}/tasks.json5`,
      schemaFile: 'task-override.schema.json',
      comparison: true,
    },
    {
      pattern: `overrides/modes/${mode}/maps.json5`,
      schemaFile: 'map-override.schema.json',
      comparison: true,
    },
    {
      pattern: `additions/modes/${mode}/tasksAdd.json5`,
      schemaFile: 'task-additions.schema.json',
      comparison: true,
    },
  ]),
  {
    pattern: 'additions/tasksAdd.json5',
    schemaFile: 'task-additions.schema.json',
    comparison: true,
  },
  { pattern: 'additions/editions.json5', schemaFile: 'edition.schema.json', comparison: true },
  {
    pattern: 'additions/seasonalPerks.json5',
    schemaFile: 'seasonal-perk.schema.json',
    comparison: true,
  },
  {
    pattern: 'previews/untar-control.json',
    allowEmpty: false,
    schemaFile: 'season-preview.schema.json',
    comparison: false,
  },
  {
    pattern: 'additions/craftsAdd.json5',
    schemaFile: 'craft-additions.schema.json',
    comparison: true,
  },
  {
    pattern: 'additions/storyChapters.json5',
    assert: (value) => assertStoryObjectiveParents(value as Record<string, StoryChapter>),
    schemaFile: 'story-chapter.schema.json',
    comparison: true,
  },
  {
    pattern: 'additions/itemsAdd.json5',
    schemaFile: 'item-additions.schema.json',
    comparison: true,
  },
  {
    pattern: 'additions/extractRequirements.json5',
    schemaFile: 'extract-requirements.schema.json',
    comparison: true,
  },
  {
    pattern: 'additions/extractCues.json5',
    schemaFile: 'extract-cues.schema.json',
    comparison: true,
  },
  {
    pattern: 'overrides/modes/regular/prestige.json5',
    schemaFile: 'prestige-override.schema.json',
    comparison: true,
  },
  {
    pattern: 'overrides/locales/*.json5',
    schemaFile: 'locale-override.schema.json',
    comparison: true,
  },
  {
    pattern: 'suppressions/tasks.json5',
    schemaFile: 'task-suppressions.schema.json',
    comparison: false,
  },
  {
    pattern: 'suppressions/wiki-incorrect.json5',
    schemaFile: 'wiki-incorrect.schema.json',
    comparison: false,
  },
  {
    pattern: 'divergences/tasks.json5',
    schemaFile: 'task-divergence.schema.json',
    comparison: false,
  },
];

export const SCHEMA_CONFIGS: SchemaConfig[] = SOURCE_REGISTRY.map(({ pattern, schemaFile }) => ({
  pattern,
  schemaFile,
}));
export function sourceSection(path: string) {
  const wildcard = path.replace(/[^/]+\.json5$/, '*.json5');
  return (
    SOURCE_REGISTRY.find((s) => s.pattern === path) ??
    SOURCE_REGISTRY.find((s) => s.pattern === wildcard)
  );
}
