import { formatCountLabel, printCountSection } from '../../src/lib/index.js';

export function summaryOnly(): boolean {
  return process.argv.includes('--summary');
}

/** Keep the real total without printing a misleading "None" for hidden rows. */
export function printInformationalSection(
  label: string,
  color: Parameters<typeof printCountSection>[1],
  items: string[],
  icon: string,
  count = items.length
): void {
  if (!summaryOnly()) return printCountSection(label, color, items, icon, count);
  console.log(`${formatCountLabel(label, count, color)} : ${icon}\n`);
}

function routineRow(section: string, line: string): boolean {
  if (section === 'Addition contracts') {
    return /^[^\s/]+\/[^\s/]+\/.+: UNVERIFIED - /.test(line) && !line.includes(': INVALID - ');
  }
  return /^pvp-season: [^:]+: (?:\S+ (?:SAME|UNVERIFIED) — |raw effects UNSUPPORTED upstream; values not verified$)/.test(
    line
  );
}

/**
 * These standalone checks log directly, without a reporter parameter. Filter
 * only known routine rows during their calls. Forward unknown formats intact.
 */
export async function reportSection<T>(
  section: 'Addition contracts' | 'Supplements',
  check: () => Promise<T>
): Promise<T> {
  if (!summaryOnly()) return check();
  const log = console.log;
  let omitted = 0;
  console.log = (...args) => {
    const [line] = args;
    if (args.length === 1 && typeof line === 'string' && routineRow(section, line)) omitted++;
    else log(...args);
  };
  try {
    const result = await check();
    log(`${section}: ${omitted} routine detail row(s) omitted\n`);
    return result;
  } finally {
    console.log = log;
  }
}
