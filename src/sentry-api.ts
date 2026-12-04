// Sentry HTTP for the worker. Account-level calls go to sentry.io itself (§4.1); org calls go to the
// org's region URL. Tests point the sentry.io base at the fake Sentry (§12.1) with an environment
// variable; the panel never offers it.

const TIMEOUT_MS = 10_000
/** The reason for an answer that isn't the JSON Sentry sends, e.g. a proxy's login page. */
export const UNEXPECTED = "Sentry's answer was unexpected"

/** `https://sentry.io`, or the fake Sentry's URL under test. */
export function sentryIoUrl(): string {
  return process.env.ORCA_SENTRY_TEST_BASE_URL ?? 'https://sentry.io'
}

/** A call's outcome: the parsed body, Sentry's error status, or no answer at all. */
export type SentryResult<T> =
  | { kind: 'ok'; body: T }
  | { kind: 'status'; status: number }
  | { kind: 'unreachable'; reason: string }

/** A write's method and JSON body; a plain GET without. */
export type Write = { method: 'PUT' | 'POST' | 'DELETE'; body?: unknown }

/** One authorised request within 10 s: the response, whatever its status, or no answer. */
async function send(url: string, token: string, write?: Write): Promise<Response | { kind: 'unreachable'; reason: string }> {
  try {
    return await fetch(url, {
      method: write?.method ?? 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        ...(write?.body !== undefined ? { 'Content-Type': 'application/json' } : {})
      },
      ...(write?.body !== undefined ? { body: JSON.stringify(write.body) } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS)
    })
  } catch (error) {
    const timedOut = error instanceof Error && error.name === 'TimeoutError'
    return { kind: 'unreachable', reason: timedOut ? 'no answer within 10 s' : messageOf(error) }
  }
}

/** The response's JSON, or undefined when it isn't JSON. */
async function jsonOf(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    return undefined
  }
}

/** A GET's body with its response headers (for `X-Hits`, `Link`, rate limits), or why it failed. */
export type SentryResponse<T> =
  | { kind: 'ok'; body: T; headers: Headers }
  | { kind: 'status'; status: number; headers: Headers; body?: unknown }
  | { kind: 'unreachable'; reason: string }

/** Sends a full Sentry URL with the token, within 10 s, keeping the headers: a GET, or `write`.
 *  A 204 answers with a null body; an error status keeps Sentry's JSON body, if it sent one. */
export async function request<T>(url: string, token: string, write?: Write): Promise<SentryResponse<T>> {
  const response = await send(url, token, write)
  if (!(response instanceof Response)) return response
  if (!response.ok) return { kind: 'status', status: response.status, headers: response.headers, body: await jsonOf(response) }
  if (response.status === 204) return { kind: 'ok', body: null as T, headers: response.headers }
  const body = await jsonOf(response)
  return body === undefined
    ? { kind: 'unreachable', reason: UNEXPECTED }
    : { kind: 'ok', body: body as T, headers: response.headers }
}

/** GETs `<baseUrl>/api/0/<path>` with the token, within 10 s. */
export async function getJson<T>(baseUrl: string, path: string, token: string): Promise<SentryResult<T>> {
  const response = await send(`${baseUrl}/api/0/${path}`, token)
  if (!(response instanceof Response)) return response
  if (!response.ok) return { kind: 'status', status: response.status }
  const body = await jsonOf(response)
  return body === undefined ? { kind: 'unreachable', reason: UNEXPECTED } : { kind: 'ok', body: body as T }
}

/** Every page of a list, following the `Link` header's next cursor while it has results. */
export async function getAllPages<T>(baseUrl: string, path: string, token: string): Promise<SentryResult<T[]>> {
  const items: T[] = []
  let url: string | null = `${baseUrl}/api/0/${path}`
  while (url) {
    const response = await send(url, token)
    if (!(response instanceof Response)) return response
    if (!response.ok) return { kind: 'status', status: response.status }
    const page = await jsonOf(response)
    if (!Array.isArray(page)) return { kind: 'unreachable', reason: UNEXPECTED }
    items.push(...(page as T[]))
    url = nextPage(response.headers.get('link'))
  }
  return { kind: 'ok', body: items }
}

/** The next page's cursor from a Sentry `Link` header, null on the last page (§6.6). */
export function nextCursor(link: string | null): string | null {
  const next = nextPage(link)
  return next === null ? null : new URL(next).searchParams.get('cursor')
}

/** The `rel="next"` URL of a Sentry `Link` header, when it says there are more results. */
function nextPage(link: string | null): string | null {
  for (const part of link?.split(',') ?? []) {
    const match = /<([^>]+)>;\s*rel="next";\s*results="true"/.exec(part)
    if (match) return match[1]!
  }
  return null
}

function messageOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  const cause = (error as { cause?: unknown }).cause
  return cause instanceof Error ? cause.message : error.message
}
