# tarkov-data-overlay

Community-maintained data overlay for [tarkov.dev](https://tarkov.dev) API corrections and additions.

## Why?

The tarkov.dev API is an excellent resource, but game updates sometimes outpace data updates. This overlay provides:

- **Corrections**: Fix incorrect data (task levels, map requirements, etc.)
- **Additions**: New data types not in tarkov.dev (game editions, etc.)

## Usage

Fetch the overlay from jsDelivr CDN:

```text
https://cdn.jsdelivr.net/gh/tarkovtracker-org/tarkov-data-overlay@main/dist/overlay.json
```

The `@main` URL tracks the rolling repository state. Pin an immutable release tag or commit when
using the overlay in production; the embedded digest detects corruption or stale data but does not
prove the CDN response's authenticity.

Then merge it with tarkov.dev responses. See [Integration Guide](docs/INTEGRATION.md) for details.
Language-neutral consumers use the versioned `dist/overlay-neutral.json` artifact.
Its string tables, locale bindings, integrity checks, and release order are documented in
[Language-neutral overlay contract](docs/NEUTRAL_OVERLAY.md).
For accurate task visibility and unlock-state tracking, see
[Task availability and unlock tracking](docs/TASK_AVAILABILITY.md).
Use `evaluateTaskProgression` for verified progress-based counters and explicit
unknown results; see the [counter data contract](docs/GLOBAL_VARIABLES.md).

## Maintenance

The overlay is compared against current `json.tarkov.dev` data in each supported mode:

```bash
npm run check-overrides
```

The command reports upstream adoption, stale corrections, and differences that
require supporting evidence. See the [validation guide](docs/VALIDATION.md) for
comparison rules, mode-specific guards, and retirement criteria.

By default the command only reports. CI enables `--strict --fail-on-stale`;
upstream data-quality regressions remain separately opt-in. Each gate is opt-in:

| Flag                 | Fails on                                          | Exit code |
| -------------------- | ------------------------------------------------- | --------- |
| `--strict`           | Overlay inconsistency, or data served incorrectly | 2         |
| `--fail-on-stale`    | Overlay carries data tarkov.dev now supplies      | 3         |
| `--fail-on-upstream` | Upstream data-quality regression                  | 4         |

Exit `0` means no enabled gate found a problem; exit `1` is a script or network
error. `--fail-on-upstream` is intentionally excluded from CI: those problems
originate in tarkov.dev's data, so no change in this repository can clear one and
gating pull requests on it would block every merge until upstream recovered. The
diagnostic is printed either way. When several gates would fail, every summary is
printed and the most specific code wins (4, then 2, then 3).

For local checks:

```bash
npm run validate
npm run typecheck
npm test
```

Validation rejects source files without a registered schema, including empty
files. Item, trader and hideout corrections validate the documented ID-to-object
envelope while keeping API-specific fields extensible. Wiki-incorrect suppressions
validate ID-to-field-name arrays and are checked alongside task suppressions;
unknown files, including nested JSON5 files anywhere under `src/`, fail validation too.

## Contributing

Found incorrect data? See [Contributing Guide](docs/CONTRIBUTING.md).
For issue requirements and maintainer triage, see the [Issue Triage Guide](docs/TRIAGE.md).

## Data Governance

- This is **community-maintained, best-effort** data
- All corrections require proof (wiki links, screenshots)
- Not a replacement for tarkov.dev - a bridge during data gaps
- Transparent history via Git

## License

This repository is dual-licensed:

- **Code** (`scripts/`, `src/lib/`, `src/schemas/`, `examples/`, `tests/`, and
  tooling): [MIT](LICENSE).
- **Data** (`src/overrides/`, `src/additions/`, `src/divergences/`, `src/suppressions/`, and the
  built `dist/overlay.json`): [CC BY-NC 4.0](LICENSE-DATA).

Using the data requires visible attribution, for example:

> Data corrections from [tarkov-data-overlay](https://github.com/tarkovtracker-org/tarkov-data-overlay)
> by TarkovTracker.org, licensed under CC BY-NC 4.0.

Commercial use of the data needs written permission from TarkovTracker.org. Open an issue to ask.

Data published before this change remains available under the MIT terms it was released with.
