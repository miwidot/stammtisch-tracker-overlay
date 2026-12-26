import { FETCH_TIMEOUT_MS, MAX_RESPONSE_BYTES, readResponseJson } from '../../src/lib/index.js';

export const WIKI_API_URL = 'https://escapefromtarkov.fandom.com/api.php';
export const WIKI_MAX_RESPONSE_BYTES = Math.min(MAX_RESPONSE_BYTES, 8 * 1024 * 1024);

interface WikiRequestOptions {
  timeoutMs?: number;
  userAgent?: string;
}

type WikitextResult =
  | { kind: 'found'; title: string; wikitext: string }
  | { kind: 'missing'; reason: 'page' | 'wikitext'; info?: string }
  | { kind: 'api-error'; info?: string };

export async function fetchWikiJson(
  params: URLSearchParams,
  { timeoutMs = FETCH_TIMEOUT_MS, userAgent }: WikiRequestOptions = {}
): Promise<unknown> {
  const headers = new Headers({ Accept: 'application/json' });
  if (userAgent) headers.set('User-Agent', userAgent);
  const response = await fetch(WIKI_API_URL, {
    method: 'POST',
    headers,
    body: params,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    throw new Error(
      `Wiki request failed: HTTP ${response.status} ${response.statusText}`.trimEnd()
    );
  }
  return readResponseJson(response, WIKI_API_URL, WIKI_MAX_RESPONSE_BYTES, 'wiki');
}

/** Transport failures throw. MediaWiki parse outcomes remain available to the caller. */
export async function fetchWikitext(
  page: string,
  options?: WikiRequestOptions
): Promise<WikitextResult> {
  const params = new URLSearchParams({ action: 'parse', page, prop: 'wikitext', format: 'json' });
  const data = (await fetchWikiJson(params, options)) as {
    parse?: { title?: string; wikitext?: { '*': unknown } };
    error?: { code?: string; info?: string };
  } | null;
  if (data?.error) {
    const { code, info } = data.error;
    if (code === 'missingtitle') return { kind: 'missing', reason: 'page', info };
    return { kind: 'api-error', info };
  }
  const wikitext = data?.parse?.wikitext?.['*'];
  if (typeof wikitext !== 'string') return { kind: 'missing', reason: 'wikitext' };
  return { kind: 'found', title: data?.parse?.title ?? page, wikitext };
}
