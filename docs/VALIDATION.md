# Overlay comparison and validation

Run `npm run check-overrides` to compare the overlay with current upstream data. The [maintenance quick start](../README.md#maintenance) lists the available gates and exit codes.

Use `npm run check-overrides -- --summary` for section totals, review findings,
stale entries and upstream problems. It omits routine comparisons and unverified
field lists. Combine it with `--strict --fail-on-stale` or `--fail-on-upstream`
without changing checks or exit codes. Omit `--summary` for per-field evidence.

## Shared and mode-specific corrections

Mode-specific values that match upstream but cancel a different shared patch are
preserved as guards. Shared task corrections are removable only after checking
their effective behavior in every supported mode, including corrections masked
by mode-specific patches.

This command reports upstream comparison results and the limits of each check:

- ⚠️ Values that differ from upstream and require supporting correction evidence
- 🔄 Corrections that have been fixed upstream (can be removed)
- 🗑️ Tasks that have been removed from the API (can be deleted)
- ⚠️ Upstream data-quality regressions (reported for escalation, not actionable here)

## Field and reference checks

By default, every supplied field is reported, including nested objects, array members,
unknown extensions and unavailable upstream values. Items and crafts retain the
upstream field format; task additions retain the existing adapted overlay
contract for consumer compatibility. Format and reference checks validate item,
task, trader, map, station and perk references against the applicable mode and
its additions. Additions are reference targets, never evidence for their own
format or values. Unknown raw seasonal filter IDs remain unverified because the
upstream item catalog does not establish all game template identities.

## Identity and section coverage

Task additions match canonical IDs before wiki links or names. An adopted ID
flags a duplicate addition independently of its values. Full retirement requires
all supplied values to match; differing or unavailable values require review and
only proven corrections should become overrides. Array comparisons preserve
membership and cardinality, align unique IDs, and reject ambiguous identity
matches. Maps include
extract additions and effective shared/mode patches. Seasonal supplements check
perk IDs and raw effects when upstream exposes them; progression counters check
task references and exposed variable references. Counter pool membership,
unexposed raw effects, editions and story data are explicitly reported as not
comparable, rather than verified. Endpoint discovery flags potential new upstream
edition/story sources for review without gating unrelated PRs.

## Items, translations, and incomplete snapshots

Item adoption checks include the mode's items, quest items and usable item-name
entries in both English translation dictionaries. Dictionary-only identities must
be item IDs, excluding generic labels and known task IDs. Incomplete item sources or
malformed translations fail validation; unresolved translation placeholders do
not establish field values. Empty task snapshots also fail validation. Missing
objective lists and unexposed disabled flags remain unverified, and disabling a
task does not skip its other field comparisons.
Comparison snapshots preserve raw evidence separately from display fallbacks:
filtered malformed collections and unresolved or blank translations cannot prove
an empty list or matching text. Task status aliases and equivalent trader merge
identities retain their existing semantics while checking all supplied nested
names and extension fields. Shared corrections retire only when every mode is
covered by upstream data or a task mode correction that remains independently needed;
identical shared/mode values cannot be retired together. Stale counts include
matching nested leaves within corrections that still differ elsewhere. Shared
map/entity fields and additions require evidence in every applicable mode, and
stale counts identify physical source units instead of counting each mode again. Supplied
typed task requirements enforce their conditional contract fields.

Counter checks reuse the main audit's task snapshots; standalone checks fetch
independent modes concurrently.

## Evidence and failure conditions

A difference alone does not establish that the overlay is correct. Missing local
reference evidence is reported as `UNVERIFIED`; numeric objective contradictions
with an applicable reference count toward `--strict`. API failures, malformed
responses, unhandled source files and unhandled task fields fail validation, so
new published data cannot silently bypass comparison. Internal `NEEDED` statuses
mean "not redundant", not "independently proven correct".
