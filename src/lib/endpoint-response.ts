type EndpointCache<T> = Map<string, Promise<T>>;

export const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;

function fatalResponseError(message: string) {
  return Object.assign(new Error(message), { fatal: true });
}

export function fetchCached<T>(
  cache: EndpointCache<T>,
  path: string,
  load: (path: string) => Promise<T>
): Promise<T> {
  const existing = cache.get(path);
  if (existing) return existing;
  const promise = load(path).catch((error) => {
    cache.delete(path);
    throw error;
  });
  cache.set(path, promise);
  return promise;
}

async function readResponseBody(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  path: string,
  maxBytes: number,
  source: string
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) {
        throw fatalResponseError(`Invalid ${source} response body for ${path}`);
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        throw fatalResponseError(
          `${source} response for ${path} exceeds the ${maxBytes}-byte limit`
        );
      }
      chunks.push(value);
    }
  } catch (error) {
    try {
      await reader.cancel();
    } catch {
      // Preserve the original read or validation error if cancellation fails.
    }
    throw error;
  } finally {
    reader.releaseLock();
  }

  const body = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return body;
}

/** Read a JSON response with a bounded body and a fatal validation error. */
export async function readResponseJson(
  response: Response,
  path: string,
  maxBytes = MAX_RESPONSE_BYTES,
  source = 'tarkov.dev'
): Promise<unknown> {
  const contentLength = response.headers?.get('content-length');
  if (contentLength !== null && contentLength !== undefined) {
    const length = Number(contentLength);
    if (Number.isSafeInteger(length) && length > maxBytes) {
      throw fatalResponseError(`${source} response for ${path} exceeds the ${maxBytes}-byte limit`);
    }
  }

  if (!response.body) {
    throw fatalResponseError(`Invalid ${source} response body for ${path}`);
  }

  const body = await readResponseBody(response.body.getReader(), path, maxBytes, source);
  try {
    return JSON.parse(new TextDecoder().decode(body));
  } catch {
    throw fatalResponseError(`Invalid JSON response from ${source} for ${path}`);
  }
}
