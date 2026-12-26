import { createHash } from 'node:crypto';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Verify the build-time digest while preserving the exact JSON serialization. */
export function verifyOverlaySha256(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const metadata = value.$meta;
  if (
    !isRecord(metadata) ||
    typeof metadata.sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(metadata.sha256)
  ) {
    return false;
  }

  const { sha256, ...metadataWithoutHash } = metadata;
  const unsigned = { ...value, $meta: metadataWithoutHash };
  const actual = createHash('sha256')
    .update(JSON.stringify(unsigned, null, 2))
    .digest('hex');
  return actual === sha256;
}
