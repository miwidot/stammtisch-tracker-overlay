import { setTimeout as delay } from 'node:timers/promises';
import { fetchWikitext, WIKI_API_URL, WIKI_MAX_RESPONSE_BYTES } from '../scripts/lib/wiki-api.js';
import { afterEach, describe, expect, it, vi } from './test-support.js';

afterEach(() => vi.unstubAllGlobals());

function respond(response: Response): void {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
}

describe('fetchWikitext', () => {
  it('posts the literal endpoint with an encoded title and the requested user agent', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ parse: { title: 'Canonical', wikitext: { '*': '' } } }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchWikitext('A & B', { userAgent: 'overlay-test' })).resolves.toEqual({
      kind: 'found',
      title: 'Canonical',
      wikitext: '',
    });
    expect(WIKI_API_URL).toBe('https://escapefromtarkov.fandom.com/api.php');
    const [url, request] = fetchMock.mock.calls[0];
    expect(url).toBe(WIKI_API_URL);
    expect(request?.method).toBe('POST');
    expect(new Headers(request?.headers).get('Accept')).toBe('application/json');
    expect(new Headers(request?.headers).get('User-Agent')).toBe('overlay-test');
    expect(String(request?.body)).toBe('action=parse&page=A+%26+B&prop=wikitext&format=json');
  });

  it('rejects HTTP failure before reading the MediaWiki payload', async () => {
    respond(new Response('not JSON', { status: 503 }));
    await expect(fetchWikitext('Unavailable')).rejects.toThrow('HTTP 503');
  });

  it('preserves network errors', async () => {
    const error = new TypeError('fetch failed');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(error));
    await expect(fetchWikitext('Unavailable')).rejects.toBe(error);
  });

  it('preserves API errors independently from missing pages', async () => {
    respond(Response.json({ error: { code: 'permissiondenied', info: 'Permission denied' } }));
    await expect(fetchWikitext('Restricted')).resolves.toEqual({
      kind: 'api-error',
      info: 'Permission denied',
    });
  });

  it('recognizes a missing page', async () => {
    respond(Response.json({ error: { code: 'missingtitle', info: 'Page does not exist' } }));
    await expect(fetchWikitext('Missing')).resolves.toEqual({
      kind: 'missing',
      reason: 'page',
      info: 'Page does not exist',
    });
  });

  it('recognizes a page with no textual wikitext', async () => {
    respond(Response.json({ parse: { wikitext: { '*': 7 } } }));
    await expect(fetchWikitext('No wikitext')).resolves.toEqual({
      kind: 'missing',
      reason: 'wikitext',
    });
  });

  it('rejects a streaming body that exceeds the byte limit', async () => {
    respond(new Response(new Uint8Array(WIKI_MAX_RESPONSE_BYTES + 1)));
    await expect(fetchWikitext('Oversized')).rejects.toThrow(
      `exceeds the ${WIKI_MAX_RESPONSE_BYTES}-byte limit`
    );
  });

  it('aborts a stalled response body at the request deadline', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (_url, request) => {
        const signal = request?.signal;
        expect(signal).toBeInstanceOf(AbortSignal);
        return new Response(
          new ReadableStream({
            start(controller) {
              signal?.addEventListener('abort', () => controller.error(signal.reason), {
                once: true,
              });
            },
          })
        );
      })
    );

    // Keep the runner alive for AbortSignal.timeout's unreferenced timer and
    // ensure a missing deadline reaches the assertion instead of hanging.
    const result = Promise.race([
      fetchWikitext('Stalled', { timeoutMs: 5 }),
      delay(100).then(() => {
        throw new Error('Request did not time out');
      }),
    ]);
    await expect(result).rejects.toHaveProperty('name', 'TimeoutError');
  });
});
