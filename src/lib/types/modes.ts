export const SUPPORTED_GAME_MODES = ['regular', 'pve', 'pvp-season'] as const;

/** Entry rules exposed by json.tarkov.dev for one map. */
export interface MapAccessData {
  id: string;
  name: string;
  minPlayerLevel?: number;
  maxPlayerLevel?: number;
  accessKeys?: string[];
  accessKeysMinPlayerLevel?: number;
}

/** Loyalty-level thresholds exposed by json.tarkov.dev for one trader. */
export interface TraderAccessLevel {
  level: number;
  requiredPlayerLevel?: number;
  requiredReputation?: number;
  requiredCommerce?: number;
}

/** Static trader data; account-specific unlock state is intentionally absent. */
export interface TraderAccessData {
  id: string;
  name: string;
  levels: TraderAccessLevel[];
}

/** Mode-scoped map/trader entry metadata used by the availability report. */
export interface ModeAccessData {
  maps: Record<string, MapAccessData>;
  traders: Record<string, TraderAccessData>;
}

/** A game mode tarkov.dev serves upstream data for. */
export type GameMode = (typeof SUPPORTED_GAME_MODES)[number];

/**
 * Modes the mode-divergence registry adjudicates.
 *
 * Divergence is the artifact of tarkov.dev deriving one mode's numbers from the
 * other, historically between `regular` and `pve`; the registry is
 * intentionally scoped to that pair. Extend only with proof of a third-mode
 * mirror.
 */
export const DIVERGENCE_MODES = SUPPORTED_GAME_MODES;

/** A game mode the divergence registry records per-mode values for. */
export type DivergenceMode = GameMode;

/**
 * Canonical tarkov.dev map IDs mapped to their English names.
 *
 * Map references in overrides and additions are `{ id, name }` pairs, but only
 * `id` is the join key a consumer resolves. A pair whose name reads correctly
 * while its ID points at a different map is therefore silently wrong: the schema
 * only type-checks both as strings, so nothing else catches it.
 * `tests/entity-references.test.ts` validates every map reference in `src/`
 * against this registry, which is why a corrected map must be looked up rather
 * than copied from a nearby entry.
 *
 * Captured from `json.tarkov.dev/regular/maps` + `/regular/maps_en` (v1.81).
 * When upstream adds a map the guard fails with the unknown ID; verify the new
 * ID against those endpoints and add it here.
 *
 * Typed `Partial` so indexing an unknown ID yields `string | undefined` rather
 * than a bare `string`. Prefer looking up through a `Map` built from these
 * entries when the key is data-derived, so an inherited key like `constructor`
 * cannot resolve to a prototype value.
 */
export const TARKOV_MAP_NAMES_BY_ID: Readonly<Partial<Record<string, string>>> = {
  '56f40101d2720b2a4d8b45d6': 'Customs',
  '55f2d3fd4bdc2d5f408b4567': 'Factory',
  '653e6760052c01c1c805532f': 'Ground Zero',
  '65b8d6f5cdde2479cb2a3125': 'Ground Zero 21+',
  '68236e8153654e8c1200798a': 'Ground Zero Tutorial',
  '69af492a4819ea4ba10a69c5': 'Icebreaker',
  '6a8dd1325e15a5ea2e010820': 'Infected Factory',
  '5714dbc024597771384a510d': 'Interchange',
  '5704e4dad2720bb55b8b4567': 'Lighthouse',
  '59fc81d786f774390775787e': 'Night Factory',
  '5704e5fad2720bc05b8b4567': 'Reserve',
  '5704e554d2720bac5b8b456e': 'Shoreline',
  '5714dc692459777137212e12': 'Streets of Tarkov',
  '65cc8f81a9aac3e77d0cfd3e': 'Terminal',
  '5b0fc42d86f7744a585f9105': 'The Lab',
  '6a294a5b5eb5f9a1700417b7': 'The Lab (Dark)',
  '6733700029c367a3d40b02af': 'The Labyrinth',
  '5704e3c2d2720bac5b8b4567': 'Woods',
};

/**
 * Canonical tarkov.dev trader IDs mapped to their English names.
 *
 * Same hazard as `TARKOV_MAP_NAMES_BY_ID`: `trader: { id, name }` pairs appear
 * throughout the task overrides (every `traderRequirements` entry carries one),
 * consumers resolve them by `id`, and the schemas only type-check both as
 * strings. A right-looking name beside the wrong ID would attribute a loyalty
 * gate to the wrong trader. `tests/entity-references.test.ts` validates these.
 *
 * Captured from `json.tarkov.dev/regular/traders` + `/regular/traders_en`
 * (v1.81). When upstream adds a trader the guard fails with the unknown ID;
 * verify against those endpoints and add it here.
 */
export const TARKOV_TRADER_NAMES_BY_ID: Readonly<Partial<Record<string, string>>> = {
  '656f0f98d80a697f855d34b1': 'BTR Driver',
  '579dc571d53a0658a154fbec': 'Fence',
  '5c0647fdd443bc2504c2d371': 'Jaeger',
  '638f541a29ffd1183d187f57': 'Lightkeeper',
  '5a7c2eca46aef81a7ca2145d': 'Mechanic',
  '688246518448b05efd61d461': 'Mr. Kerman',
  '5935c25fb3acc3127c3d8cd9': 'Peacekeeper',
  '54cb50c76803fa8b248b4571': 'Prapor',
  '68fe15990f29ba3fdbba9d55': 'Radio station',
  '5ac3b934156ae10c4430e83c': 'Ragman',
  '6617beeaa9cfa777ca915b7c': 'Ref',
  '58330581ace78e27b8b10cee': 'Skier',
  '69e0d6cc77b63940375b9173': 'Survivor',
  '68fe15910f29ba3fdbba9d54': 'Taran',
  '54cb57776803fa99248b456e': 'Therapist',
  '688246958448b05efd61d462': 'Voevoda',
};
