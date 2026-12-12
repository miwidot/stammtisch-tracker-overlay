import { writeFileSync } from 'fs';
import { printSuccess, SUPPORTED_GAME_MODES, type GameMode } from '../../src/lib/index.js';
import { referenceDirectory, resolveReferenceDirectory } from '../local-reference.js';
import { loadEftTasks, requireMatchingReferenceMode, type EftTask } from './eft-reference.js';

/** Options shared by the eft:* CLI tools. */
interface ModeCliOptions {
  eftDir: string;
  /** Every positional argument, each resolved under data/reference/ (eftDir is the last). */
  positionals?: string[];
  mode: GameMode;
  jsonOut?: string;
  /** Boolean flags (from `booleanFlags`) present on the CLI. */
  flags: Set<string>;
}

/**
 * Parse the common `[eftDir] [--mode pve|regular] [--json out.json]` CLI shape
 * shared by eft:compare / eft:audit / eft:wiki. Extra boolean flags can be
 * declared via `booleanFlags` and are surfaced in `flags`.
 */
export function parseModeArgs(argv: string[], booleanFlags: string[] = []): ModeCliOptions {
  let eftDir = referenceDirectory();
  let mode: GameMode = 'pve';
  let jsonOut: string | undefined;
  const flags = new Set<string>();
  const positionals: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--mode') {
      const value = argv[(i += 1)];
      // Captures exist for every mode tarkov.dev serves, so --mode accepts the
      // full SUPPORTED_GAME_MODES list. requireMatchingReferenceMode() still
      // refuses a mode with no matching capture in the given directory, which
      // is what actually prevents cross-mode false positives.
      if (!(SUPPORTED_GAME_MODES as readonly string[]).includes(value)) {
        throw new Error(`--mode must be one of ${SUPPORTED_GAME_MODES.join(', ')}, got '${value}'`);
      }
      mode = value as GameMode;
    } else if (arg === '--json') {
      jsonOut = argv[(i += 1)];
    } else if (booleanFlags.includes(arg)) {
      flags.add(arg);
    } else if (!arg.startsWith('--')) {
      eftDir = arg;
      positionals.push(resolveReferenceDirectory(arg));
    }
  }

  return {
    eftDir: resolveReferenceDirectory(eftDir),
    positionals,
    mode,
    jsonOut,
    flags,
  };
}

/**
 * Load the quest reference for a CLI run and validate the mode match. Throws
 * when no reference is present so callers can funnel the failure through their
 * standard error path. Shared by eft:audit and eft:wiki, which previously
 * duplicated this load + guard sequence.
 */
export function loadReferenceTasks(
  opts: ModeCliOptions,
  hint?: string
): { tasks: Map<string, EftTask>; refMode: GameMode | null } {
  const tasks = loadEftTasks(opts.eftDir, opts.mode);
  if (!tasks) {
    throw new Error(`No quest reference file found in ${opts.eftDir}${hint ? `. ${hint}` : ''}`);
  }
  const refMode = requireMatchingReferenceMode(opts.eftDir, opts.mode);
  return { tasks, refMode };
}

/**
 * Write result rows to `--json` output when requested. Shared by the eft:*
 * CLI scripts so the write-file + success-message pattern stays in one place.
 */
export function writeJsonOutput(path: string | undefined, rows: unknown[], noun: string): void {
  if (!path) return;
  writeFileSync(path, JSON.stringify(rows, null, 2));
  printSuccess(`Wrote ${rows.length} ${noun} to ${path}`);
}
