import { once } from 'node:events';
import { buffer } from 'node:stream/consumers';
import type { IncomingMessage } from 'node:http';
import https from 'node:https';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { writeFileAtomicSync } from './atomic-write.js';
import type { JsonRecord } from './story-objectives.js';

export const { sptRevision } = JSON.parse(
  readFileSync('scripts/story-locations.lock.json', 'utf8')
);
if (!/^[a-f0-9]{40}$/.test(sptRevision)) throw new Error('Invalid story SPT pin');
const root =
  '/SP-Tushonka/server-csharp/' +
  sptRevision +
  '/Libraries/SPTushonka.Server.Assets/SPT_Data/database/';

// Keep both authorities fixed. Native HTTPS does not follow redirects.
async function download(source: 'github' | 'lfs', path: string): Promise<Buffer> {
  const options = { path, signal: AbortSignal.timeout(90000) };
  const req =
    source === 'github'
      ? https.get('https://raw.githubusercontent.com', options)
      : https.get('https://lfs.sp-tushonka.com', options);
  const [response] = (await once(req, 'response')) as [IncomingMessage];
  if (response.statusCode !== 200) {
    response.resume();
    throw new Error('SPT ' + source + ' returned ' + response.statusCode);
  }
  return buffer(response);
}

export async function loot(map: string): Promise<JsonRecord> {
  if (!/^[a-z0-9_]+$/.test(map)) throw new Error('Invalid SPT map ' + map);
  return sptFile('locations/' + map + '/looseLoot.json');
}

export async function sptQuests(): Promise<JsonRecord[]> {
  return Object.values(await sptFile('templates/quests.json'));
}

async function sptFile(path: string): Promise<JsonRecord> {
  const pointer = (await download('github', root + path)).toString();
  if (!pointer.startsWith('version ')) return JSON.parse(pointer);
  const match = /oid sha256:([a-f0-9]{64})\s+size (\d+)/.exec(pointer);
  if (!match) throw new Error('Invalid LFS pointer for ' + path);
  const [, oid, bytes] = match;
  const cache = 'data/cache/story-loot/' + oid;
  let data: Buffer;
  if (existsSync(cache)) data = readFileSync(cache);
  else {
    data = await download('lfs', '/sp-tushonka/server-csharp/objects/' + oid);
  }
  if (data.length !== Number(bytes) || createHash('sha256').update(data).digest('hex') !== oid)
    throw new Error('Invalid SPT hash for ' + path);
  if (!existsSync(cache)) {
    mkdirSync('data/cache/story-loot', { recursive: true });
    writeFileAtomicSync(cache, data);
  }
  return JSON.parse(data.toString());
}
