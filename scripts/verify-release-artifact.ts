import { appendFileSync, readFileSync } from 'node:fs';
import { verifyOverlaySha256 } from '../src/lib/overlay-digest.js';
import { isDirectExecution } from '../src/lib/script-utils.js';

const MAX_ARTIFACT_BYTES = 32 * 1024 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseArtifact(raw: Buffer): unknown {
  if (raw.length > MAX_ARTIFACT_BYTES) {
    throw new Error(`Overlay exceeds ${MAX_ARTIFACT_BYTES} bytes`);
  }
  try {
    return JSON.parse(raw.toString('utf8'));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Overlay is not valid JSON: ${message}`);
  }
}

export function verifyReleaseArtifact(raw: Buffer): string {
  const overlay = parseArtifact(raw);
  if (!isRecord(overlay)) throw new Error('Overlay must be a JSON object');

  const meta = overlay.$meta;
  if (!isRecord(meta)) throw new Error('Overlay metadata is missing');

  if (
    typeof meta.version !== 'string' ||
    !/^\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z.-]+)?$/.test(meta.version)
  ) {
    throw new Error(`Overlay version is invalid: ${String(meta.version)}`);
  }
  if (typeof meta.generated !== 'string' || !Number.isFinite(Date.parse(meta.generated))) {
    throw new Error('Overlay generated timestamp is invalid');
  }
  if (typeof meta.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(meta.sha256)) {
    throw new Error('Overlay SHA256 metadata is invalid');
  }
  if (!verifyOverlaySha256(overlay)) {
    throw new Error('Overlay SHA256 does not match its content');
  }
  return `v${meta.version}`;
}

if (isDirectExecution(import.meta.url)) {
  const tag = verifyReleaseArtifact(readFileSync('dist/overlay.json'));
  verifyReleaseArtifact(readFileSync('dist/overlay-neutral.json'));
  const output = process.env.GITHUB_OUTPUT;
  if (!output) throw new Error('GITHUB_OUTPUT is required');
  appendFileSync(output, `artifact_tag=${tag}\n`);
}
