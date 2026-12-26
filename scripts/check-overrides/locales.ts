import {
  type LocaleVerdict,
  colors,
  icons,
  type LocaleValidationResult,
  printHeader,
  formatCountLabel,
  formatValue,
  bold,
  dim,
  type EndpointCache,
  loadAllJson5FromDir,
  printProgress,
  SUPPORTED_GAME_MODES,
  fetchLocaleBundle,
  printSuccess,
  validateLocaleOverrides,
  type LocaleOverlay,
} from '../../src/lib/index.js';
import { prefetch } from './prefetch.js';
import { summaryOnly } from './summary.js';
import { join } from 'path';
import { srcDir } from './loaders.js';

const LOCALE_VERDICT_ORDER: LocaleVerdict[] = ['STALE', 'REMOVED', 'NEEDED', 'UNVERIFIABLE'];

const LOCALE_VERDICT_META: Record<
  LocaleVerdict,
  { icon: string; color: keyof typeof colors; label: string }
> = {
  STALE: {
    icon: icons.sync,
    color: 'yellow',
    label: 'Bundle fixed upstream, can remove',
  },
  REMOVED: {
    icon: icons.trash,
    color: 'red',
    label: 'Entity removed from API, delete from overlay',
  },
  NEEDED: {
    icon: icons.success,
    color: 'green',
    label: 'Bundle still broken, override required',
  },
  UNVERIFIABLE: {
    icon: icons.info,
    color: 'cyan',
    label: 'Overlay-authored (storyChapters), cannot verify',
  },
};

function obsoleteLocalePatch({ verdict }: LocaleValidationResult): boolean {
  return verdict === 'STALE' || verdict === 'REMOVED';
}

function printLocaleDetail(result: LocaleValidationResult): void {
  const { entityType, entityId, field, overrideValue, bundleValue, message } = result;
  console.log(`  - ${entityType}/${entityId} ${bold(field)}`);
  if (overrideValue !== undefined) {
    const bundle = bundleValue === undefined ? dim('(not found)') : formatValue(bundleValue);
    console.log(`      override: ${formatValue(overrideValue)}`);
    console.log(`      bundle:   ${bundle}`);
  }
  console.log(`      ${dim(message)}`);
}

export function printLocaleResults(locale: string, results: LocaleValidationResult[]): void {
  printHeader(`LOCALE OVERRIDES CHECK (${locale})`);

  for (const verdict of LOCALE_VERDICT_ORDER) {
    const subset = results.filter((r) => r.verdict === verdict);
    const meta = LOCALE_VERDICT_META[verdict];
    console.log(`${formatCountLabel(meta.label, subset.length, meta.color)} : ${meta.icon}`);
    if (summaryOnly() && (verdict === 'NEEDED' || verdict === 'UNVERIFIABLE')) continue;
    subset.forEach(printLocaleDetail);
    if (subset.length === 0) console.log(`  ${dim('None')}`);
    console.log();
  }

  const obsolete = results.filter(obsoleteLocalePatch).length;
  if (obsolete > 0) {
    console.log(`${bold('RECOMMENDATION')} : ${icons.lightbulb}`);
    console.log(
      `   Update src/overrides/locales/${locale}.json5 to remove ${obsolete} obsolete patch(es)`
    );
    console.log();
  }
}

/**
 * Check every locale override file against the live tarkov.dev bundles for the
 * same locale. Locale bundles are shared across game modes, but the entities
 * they translate are not: a PvE ZONE task exists only in the `pve` bundle. Every
 * supported mode is therefore fetched and consulted before a patch is reported
 * as removed.
 */
export function prefetchLocaleOverrides(
  cache: EndpointCache,
  loadLocales = () => loadAllJson5FromDir(join(srcDir, 'overrides', 'locales')),
  fetchBundle = fetchLocaleBundle
) {
  let localeOverrides;
  try {
    localeOverrides = loadLocales();
  } catch (error) {
    // Parsing now starts early too. Report failures only at the locale step.
    return async () => {
      throw error;
    };
  }
  const locales = Object.keys(localeOverrides).sort();
  // Each locale already fans out across every mode and translation endpoint.
  const batchSize = 2;
  const startBatch = (offset: number) =>
    prefetch(locales.slice(offset, offset + batchSize), (locale) =>
      Promise.all(SUPPORTED_GAME_MODES.map((mode) => fetchBundle(mode, locale, cache)))
    );
  const firstBatch = startBatch(0);

  return async function checkLocaleOverrides(): Promise<number> {
    let getBundles = firstBatch;
    let stale = 0;
    for (const [index, locale] of locales.entries()) {
      if (index && index % batchSize === 0) getBundles = startBatch(index);
      printProgress(`Fetching ${locale} locale bundles from tarkov.dev...`);
      const bundles = await getBundles(locale);
      printSuccess(`Fetched ${locale} bundle for ${SUPPORTED_GAME_MODES.length} mode(s)\n`);

      const results = validateLocaleOverrides(
        locale,
        localeOverrides[locale] as LocaleOverlay,
        bundles
      );
      printLocaleResults(locale, results);
      stale += results.filter(obsoleteLocalePatch).length;
    }
    return stale;
  };
}
