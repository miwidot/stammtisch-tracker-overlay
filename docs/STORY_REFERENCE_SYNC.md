# Updating story coverage

`completionPolicy: 'tutorial'` declares an effective completed baseline for the
exact Escape Ground Zero objective `6895bc04162304804bdc056e` in Tour. The accepted
gameplay report covers all characters in PvP, PvE and Seasonal, including older
characters and after prestige: the mandatory tutorial grants completion even
when leaving or disconnecting. This is user-confirmed evidence, not an inference
or independent proof from the captured finish condition. Talk to Therapist
(`68c81d6e82b7593afaa638e0`) remains separately required.

Generation preserves this evidenced policy from `objectiveCompletionPolicies`
in chapter metadata. Consumers derive a checked, read-only objective with a
"Completed during tutorial" explanation, count it in effective progress, and do
not create, clear or timestamp a saved mark. Raw backup marks stay faithful and
can become visible again if the policy is corrected. The policy never completes
a subquest, conversation or chapter. Missing/unknown policies must fall back to
ordinary tracked completion; clients must not match objective wording or IDs to
invent a baseline. All modes inherit this policy from the shared addition;
Seasonal capture exclusion still applies to selecting shared quest templates.

The storyline uses a hash-locked primary capture plus optional hash-locked
supplemental captures. A newer login can contain fewer story templates because
the client returns subquests according to character progress. Replacing a broad
capture with a newer partial one would erase existing branches.

Supplemental references fill missing quest templates by their bare source ID.
The primary owns overlapping templates; supplements are considered in explicit
manifest order, with the first occurrence owning a previously missing template.
They do not overwrite existing objectives or change primary field authority.
When current in-game evidence contradicts an older capture's displayed requirement,
`scripts/story-chapter-meta.json` can declare `objectiveDescriptionCorrections`
keyed by stable objective ID, with a corrected `description` and its `evidence`.
Generation matches the capture text against the wiki to classify optional flags.
A correction can also supply `wikiMatchText` when a generic capture label such as
"Find the item in raid: PMC dogtag" fails to match its specific optional wiki
objective. The match text controls classification without replacing the displayed
description. Optional flags default to the wiki; evidenced `objectiveOptionalCorrections`
can override classification for specific stable IDs. Objective IDs and
source-subquest links stay capture-derived.

`parentObjectiveId` is generated from each optional condition's raw `parentId`,
after optional/main classification. It groups an optional under a main objective
in the same chapter and source subquest; several optionals can share a parent.
It is presentation metadata, not a completion dependency, shared counter, or
automatic completion rule. Visibility conditions and matching item/count pairs
are not used to guess parents. For example, Tour's dogtag collection belongs to
the Shoreline access step in the capture, even though those items can be handed
over to Prapor. The keycard and both Lab entrance options share the facility
access parent.

Generation reports link counts per chapter and warns about parent IDs that do
not resolve to a main objective. Those optionals remain ungrouped. The generator,
writer, source validator and overlay build reject invalid emitted references.
Every generation recomputes parents from the locked references, so a newly
selected capture can move, add or remove links without an ID mapping to maintain.
The existing primary/supplement ownership rules still apply: adding a newer
supplement does not replace a parent's definition in the primary capture.
Updating capture provenance does not remove evidenced description corrections;
review and retire those only when the new source actually supports the displayed
requirement. Parent grouping never rewrites quantities.

Tour's Lighthouse cash objectives use 8,000 USD based on a 1.2.0 Seasonal
in-game screenshot and a user confirmation covering all modes, superseding the
20,000 USD in older PvP/PvE captures. No mode-specific difference is reported.
Tour also records 250,000 RUB, 5 building materials or tools, 2 weapons, 3 Woods
targets and 5 PMC dogtags from the pinned quest conditions. Materials and weapons
must be found in raid for hand-in; the dogtag hand-in does not require that flag.
Curated `objectiveOrder` lists existing stable IDs in player-facing narrative order,
including access checks alongside the stages they introduce. Tour places each optional
collection immediately before its paired hand-in, refining wiki bullet order into a
logical progression without changing optional flags or quest prerequisites. Accidental
Witness follows its complete uniquely matched cached wiki sequence. Labyrinth moves
investigating the lab staff bodies before the locked office and tape, while preserving
obtain-before-read for the research report where cached wiki order is inconsistent. Unlisted future objectives
remain in capture order after the curated list; ordering never adds or removes an ID.
Generation warns when curated ordering, unlock or optionality IDs are unresolved in the
reference, allowing legitimate partial captures while making curation drift visible.
`objectiveUnlocks` places explicit stage rewards on the last required narrative objective.
These are stage-completion rewards, not rewards for that objective in isolation: notes
explain the multi-objective requirement. In-game stage rewards establish Ground Zero's
Therapist/Ragman/Interchange access, then Streets, Skier/Customs, Mechanic/Factory,
Prapor/Woods, Peacekeeper/Shoreline, Reserve, Lighthouse and The Lab. Factory represents
both daytime and nighttime access; it stays one chapter map entry. Chapter-level rewards
and unlock summaries remain available to consumers. Tour completion itself grants only the
Pathfinder achievement; trader and map rewards come from the preceding stages.

All five separate Interchange, Customs, Factory, Woods and Shoreline Visit counters are
optional alternatives with a count of 3: in-game conditions set `CounterCreator.value: 3`,
`isNecessary: false` and link `parentId`
to the corresponding survive/extract counter. Shoreline's optional display is also
corroborated by an in-game screenshot. Corrections name only those five stable IDs;
no general rule classifies other Visit objectives.

Only regular and PvE captures can supplement the shared storyline. Seasonal
captures can corroborate overlapping data but cannot define shared-mode content.

`scripts/story-reference.lock.json` records the primary capture's original hash
and coverage, each supplemental capture's hash and provenance, and
`combinedCoverage` for the merged quest templates. Capture inputs stay under the
gitignored `data/reference/` directory. Derived outputs remain in `data/eft/`.
Top-level `eft/` is retired and is never used as a fallback.
The generation sidecar binds the entire lock to the
exact emitted payload before the writer can publish it.

To add or replace supplements in PowerShell 7.4 or newer (required for
byte-preserving native-command redirection):

```powershell
$env:STORY_REFERENCE_UPDATE_LOCK = '1'
$env:STORY_REFERENCE = 'data/reference/quest_list.rollinglatest.modified.json'
$env:STORY_REFERENCE_SUPPLEMENTS = '["data/reference/story-supplements/pve.quest_list.json","data/reference/story-supplements/regular.quest_list.json"]'
node --import tsx scripts/eft-story-wiki.ts
node --import tsx scripts/eft-story-locations.ts
if ($LASTEXITCODE -ne 0) { throw 'Story location audit failed' }
node --import tsx scripts/eft-story-generate.ts > data/eft/story-final.json
if ($LASTEXITCODE -ne 0) { throw 'Story generation failed' }
node --import tsx scripts/eft-story-write.ts
Remove-Item Env:STORY_REFERENCE_UPDATE_LOCK, Env:STORY_REFERENCE, Env:STORY_REFERENCE_SUPPLEMENTS
```

Keep the primary capture at the existing locked path, or explicitly select it
within `data/reference/` with `STORY_REFERENCE` when re-pinning. Without an explicit primary selection,
re-pinning uses the generator's coverage ranking. Passing `[]` as the supplement
list explicitly clears the supplements. Normal regeneration uses the complete
committed manifest and refuses missing or hash-mismatched inputs.

Before publishing, compare objective IDs, texts, optional flags, exclusions and
per-chapter coverage against the previous output. A missing template in a partial
capture is not evidence that an existing objective was removed. Run validation,
tests and a second generation to confirm deterministic data and lock output.

## Story pickup locations

Run `npm run eft:story-locations` from the repository root with the pinned quest
references available. The audit reads the same chapter expansion as the generator.
It downloads public data only. It never uploads captures. A cold run caches
hash-checked SPT Git LFS objects under `data/cache/story-loot/`.

- Review `data/eft/story-location-audit.json` for each condition, visibility
  references, unresolved targets, trigger matches and coordinates by map.
- `data/eft/story-locations.json` is the offline generator input. Its keys include
  the source quest, objective, condition type and item. Both files stay local.
- To refresh, set `sptRevision` in `scripts/story-locations.lock.json` to the
  reviewed [SPT commit](https://github.com/SP-Tushonka/server-csharp/tree/f43145c6ad0f85dbf537c0e808ddd4d5fc8c569e/Libraries/SPTushonka.Server.Assets/SPT_Data/database/locations).
  Run the audit, inspect changes against the existing chapter data and update
  `sha256` from the summary only after review. Rerun the generator and writer
  above. A digest mismatch stops publication. Never commit the raw inputs.

The initial pass matched 102 of 437 conditions to 92 target items and 145 distinct
map positions. All 102 agree with SPT quest templates on condition type, pickup
target and visibility gates. The audit reports missing SPT conditions separately.
It excludes contradictions, including the different visibility requirements
for "Arrive at the icebreaker". SPT is corroboration, not a live player profile.

Only single-unit FindItem targets in both regular and PvE quest
item catalogs or positive CompletableItem targets qualify. A document can have
separate pickup and reading steps. Seasonal data is comparison-only.
SPT forced spawns and single-item always-spawn entries supply root items.
Positive-weight group members replace the group origin. Compare finite XYZ
coordinates against the [map feed](https://json.tarkov.dev/regular/maps) spawn
and loose-loot extents with 25 m padding for sparse or clustered edge samples.
This checks plausibility. It cannot confirm the room, floor, keys or live spawn.

The [Blue Fire guide](https://escapefromtarkov.fandom.com/wiki/Blue_Fire) distinguishes
the activation leaflet from the Item 1156 note. The latter matches Lighthouse,
Ground Zero 21+ and The Lab. SPT also lists the dark Lab variant. The sole public
task zone ID match, `q14_10_kill_ice`, has both Shoreline and Interchange geometry.
Keep it unresolved pending evidence for the intended map. Seven conditions lack
a fixed spawn, including decryption and reading steps. Do not copy positions from
a preceding pickup.

**Consumer contract**. Filter by active mode, source quest, chapter, branch and
incomplete status before displaying a marker. Hide uncertain availability by
default. `visibilityConditionIds` lists explicit CompleteCondition gates only.
An empty list or omitted field cannot prove availability. Never infer progression
from array order or layout parents. Treat all `possibleLocations` on one objective
as alternatives. Stack coincident pins without merging independent progress.
Opening or reading an item can still be required after pickup.
