export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

export const defaultFetcher: Fetcher = (url, init) => fetch(url, init);

export async function getJSON<T>(fetcher: Fetcher, url: string, headers: Record<string, string> = {}, timeoutMs = 15_000): Promise<T> {
  return requestJSON<T>(fetcher, url, { method: 'GET', headers }, timeoutMs);
}

export async function postJSON<T>(fetcher: Fetcher, url: string, body: unknown, headers: Record<string, string> = {}, timeoutMs = 20_000): Promise<T> {
  return requestJSON<T>(fetcher, url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) }, timeoutMs);
}

async function requestJSON<T>(fetcher: Fetcher, url: string, init: RequestInit, timeoutMs: number): Promise<T> {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : undefined;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : undefined;
  try {
    const res = await fetcher(url, { ...init, signal: ctrl?.signal });
    const text = await res.text();
    if (!res.ok) {
      let detail = text.slice(0, 200);
      try {
        const j = JSON.parse(text);
        detail = j.error ?? j.message ?? detail;
      } catch {
        /* not JSON */
      }
      throw new HttpError(res.status, `HTTP ${res.status} : ${detail}`);
    }
    return JSON.parse(text) as T;
  } catch (e) {
    if (e instanceof HttpError) throw e;
    if ((e as Error)?.name === 'AbortError') throw new HttpError(0, 'Délai dépassé (pas de réponse du serveur).');
    throw new HttpError(0, `Réseau indisponible : ${(e as Error)?.message ?? e}`);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
