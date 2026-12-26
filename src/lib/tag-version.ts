import { execFileSync } from 'node:child_process';

const VERSION_TAG_PATTERN =
  /^v(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\.(0|[1-9]\d*))?(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

type VersionTag = NonNullable<ReturnType<typeof parseVersionTag>>;

function isDigits(value: string) {
  for (const character of value) {
    if (character < '0' || character > '9') return false;
  }
  return value.length > 0;
}

function hasLetterOrHyphen(value: string) {
  for (const character of value) {
    if (
      (character >= 'A' && character <= 'Z') ||
      (character >= 'a' && character <= 'z') ||
      character === '-'
    ) {
      return true;
    }
  }
  return false;
}

/** Parse the supported release-tag formats into comparable version parts. */
function parseVersionTag(tag: string) {
  const match = VERSION_TAG_PATTERN.exec(tag);
  if (!match) return undefined;
  const prerelease = match[4]?.split('.');
  if (
    prerelease?.some((identifier) =>
      isDigits(identifier)
        ? identifier.length > 1 && identifier.startsWith('0')
        : !hasLetterOrHyphen(identifier)
    )
  ) {
    return undefined;
  }
  const parts = [match[1], match[2], match[3] || '0'].map(Number);
  if (!parts.every(Number.isSafeInteger)) return undefined;
  return {
    tag,
    major: parts[0],
    minor: parts[1],
    patch: parts[2],
    prerelease,
  };
}

/** Compare numeric prerelease identifiers without losing precision. */
function compareNumericPrerelease(left: string, right: string) {
  const normalizedLeft = left.replace(/^0+(?=\d)/, '');
  const normalizedRight = right.replace(/^0+(?=\d)/, '');
  if (normalizedLeft.length !== normalizedRight.length) {
    return normalizedLeft.length - normalizedRight.length;
  }
  if (normalizedLeft === normalizedRight) return 0;
  return normalizedLeft < normalizedRight ? -1 : 1;
}

function comparePrereleaseIdentifier(left: string, right: string): number {
  const leftNumeric = /^\d+$/.test(left);
  const rightNumeric = /^\d+$/.test(right);
  if (leftNumeric && rightNumeric) return compareNumericPrerelease(left, right);
  if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function comparePrerelease(left?: string[], right?: string[]): number {
  if (!left || !right) return Number(!left) - Number(!right);
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const difference = comparePrereleaseIdentifier(left[index], right[index]);
    if (difference !== 0) return difference;
  }
  return left.length - right.length;
}

/** Compare parsed release tags using semver precedence. */
function compareVersionTags(left: VersionTag, right: VersionTag): number {
  for (const key of ['major', 'minor', 'patch'] as const) {
    if (left[key] !== right[key]) return left[key] - right[key];
  }
  return comparePrerelease(left.prerelease, right.prerelease);
}

/** Return the highest supported release tag, or undefined when git is unavailable. */
export function getLatestTagVersion(cwd?: string): string | undefined {
  try {
    const tag = execFileSync('git', ['tag', '--merged', 'HEAD', '--list', 'v*'], {
      cwd: cwd || process.cwd(),
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .toString()
      .split('\n')
      .map((candidate) => candidate.trim())
      .map(parseVersionTag)
      .filter((tag) => tag !== undefined)
      .sort(compareVersionTags)
      .at(-1);
    return tag ? tag.tag.replace(/^v/, '') : undefined;
  } catch {
    return undefined;
  }
}

/** Return the next minor release tag, or the initial release tag when none exist. */
export function getNextTagVersion(cwd?: string): string {
  const latest = getLatestTagVersion(cwd);
  if (latest === undefined) return 'v1.0';

  const match = /^(\d+)\.(\d+)/.exec(latest);
  if (!match) throw new Error(`Unsupported latest release version: ${latest}`);

  const minor = Number(match[2]);
  if (!Number.isSafeInteger(minor) || minor === Number.MAX_SAFE_INTEGER) {
    throw new Error(`Latest release minor version cannot be incremented: ${latest}`);
  }
  return `v${match[1]}.${minor + 1}`;
}

function parseVersionString(value: unknown) {
  if (value === undefined || value === null) return undefined;
  const normalized = String(value).trim().replace(/^v/i, '');
  return normalized ? parseVersionTag(`v${normalized}`) : undefined;
}

/** Return whether a loaded overlay is behind the latest release. */
export function isVersionStale(metaVersion: unknown, latestVersion: unknown): boolean {
  if (!latestVersion) return false;
  if (!metaVersion) return true;

  const loaded = parseVersionString(metaVersion);
  const latest = parseVersionString(latestVersion);
  return !loaded || !latest || compareVersionTags(loaded, latest) < 0;
}
