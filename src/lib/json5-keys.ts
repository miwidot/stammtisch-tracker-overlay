/**
 * JSON5 keeps only the last value of a repeated key. Scan the original text
 * for duplicates while leaving syntax validation to JSON5.parse.
 */

/** A key seen more than once under the same parent. */
export interface DuplicateKey {
  /** Readable location, e.g. `tasks/5ae4.../objectives/6a54...` */
  path: string;
  /** Just the repeated key, for reporting */
  key: string;
  count: number;
}

// Match whole comments and quoted strings before punctuation and bare tokens.
// A bare token can include Unicode identifier characters and \uXXXX escapes.
// Only the token before a colon needs decoding, never a string value.
const TOKEN =
  /\/\/.*|\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|[{}[\],:]|[^\s{}[\],:/"']+/g;

const SINGLE_ESCAPES: Record<string, string> = {
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
  v: '\v',
  '0': '\0',
  '\r\n': '',
  '\r': '',
  '\n': '',
  '\u2028': '',
  '\u2029': '',
};

function decodeEscape(_match: string, escape: string): string {
  // Only uXXXX and xXX are longer than a CRLF continuation.
  if (escape.length > 2) return String.fromCharCode(parseInt(escape.slice(1), 16));
  return SINGLE_ESCAPES[escape] ?? escape;
}

function decodeKey(token: string): string {
  const key = token[0] === '"' || token[0] === "'" ? token.slice(1, -1) : token;
  // Consume CRLF together and decode each escape only once, including \\.
  if (!key.includes('\\')) return key;
  return key.replace(/\\(u[\da-fA-F]{4}|x[\da-fA-F]{2}|\r\n|[\s\S])/g, decodeEscape);
}

// Each object owns its keys. Repeated parents and slashes in display paths
// cannot make keys in different objects count as duplicates.
type Frame =
  { path: string; index: number } | { path: string; key: string; seen: Map<string, DuplicateKey> };

function childPath(parent: Frame | undefined): string {
  if (!parent) return '';
  const segment = 'index' in parent ? `[${parent.index}]` : parent.key;
  return `${parent.path}${segment}/`;
}

function recordKey(frame: Frame, key: string, duplicates: DuplicateKey[]): void {
  if ('index' in frame) return;
  frame.key = key;
  const entry = frame.seen.get(key);
  if (!entry) {
    frame.seen.set(key, { path: frame.path + key, key, count: 1 });
    return;
  }
  entry.count++;
  if (entry.count === 2) duplicates.push(entry);
}

/** Every key that appears more than once in the same object. */
export function findDuplicateKeys(source: string): DuplicateKey[] {
  const duplicates: DuplicateKey[] = [];
  const stack: Frame[] = [];
  let previous = '';
  for (const [token] of source.matchAll(TOKEN)) {
    if (token.startsWith('/')) continue;
    const frame = stack.at(-1);
    switch (token) {
      case '{':
        stack.push({ path: childPath(frame), key: '', seen: new Map() });
        break;
      case '[':
        stack.push({ path: childPath(frame), index: 0 });
        break;
      case '}':
      case ']':
        stack.pop();
        break;
      case ',':
        if (frame && 'index' in frame) frame.index++;
        break;
      case ':':
        if (frame) recordKey(frame, decodeKey(previous), duplicates);
        break;
      default:
        previous = token;
    }
  }
  return duplicates;
}
