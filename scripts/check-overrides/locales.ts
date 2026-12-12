import {
  type LocaleVerdict,
  colors,
  icons,
  type LocaleValidationResult,
  printHeader,
  formatCountLabel,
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

export function printLocaleResults(locale: string, results: LocaleValidationResult[]): void {
  printHeader(`LOCALE OVERRIDES CHECK (${locale})`);

  for (const verdict of LOCALE_VERDICT_ORDER) {
    const subset = results.filter((r) => r.verdict === verdict);
    const meta = LOCALE_VERDICT_META[verdict];
    console.log(`${formatCountLabel(meta.label, subset.length, meta.color)} : ${meta.icon}`);
    for (const r of subset) {
      console.log(`  - ${r.entityType}/${r.entityId} ${bold(r.field)}`);
      if (r.overrideValue !== undefined) {
        console.log(`      override: ${r.overrideValue}`);
        console.log(`      bundle:   ${r.bundleValue ?? dim('(not found)')}`);
      }
      console.log(`      ${dim(r.message)}`);
    }
    if (subset.length === 0) console.log(`  ${dim('None')}`);
    console.log();
  }

  const obsolete = results.filter((r) => r.verdict === 'STALE' || r.verdict === 'REMOVED').length;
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
export async function checkLocaleOverrides(cache: EndpointCache): Promise<number> {
  const localesDir = join(srcDir, 'overrides', 'locales');
  const localeOverrides = loadAllJson5FromDir(localesDir);
  const locales = Object.keys(localeOverrides).sort();
  if (locales.length === 0) return 0;

  let stale = 0;
  for (const locale of locales) {
    printProgress(`Fetching ${locale} locale bundles from tarkov.dev...`);
    const bundles = await Promise.all(
      SUPPORTED_GAME_MODES.map((mode) => fetchLocaleBundle(mode, locale, cache))
    );
    printSuccess(`Fetched ${locale} bundle for ${SUPPORTED_GAME_MODES.length} mode(s)\n`);

    const results = validateLocaleOverrides(
      locale,
      localeOverrides[locale] as LocaleOverlay,
      bundles
    );
    printLocaleResults(locale, results);
    stale += results.filter(
      (result) => result.verdict === 'STALE' || result.verdict === 'REMOVED'
    ).length;
  }
  return stale;
}
