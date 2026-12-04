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

/** GETs `<baseUrl>/api/0/<path>` with the token, within 10 s. */
export async function getJson<T>(baseUrl: string, path: string, token: string): Promise<SentryResult<T>> {
  let response: Response
  try {
    response = await fetch(`${baseUrl}/api/0/${path}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(TIMEOUT_MS)
    })
  } catch (error) {
    const timedOut = error instanceof Error && error.name === 'TimeoutError'
    return { kind: 'unreachable', reason: timedOut ? 'no answer within 10 s' : messageOf(error) }
  }
  if (!response.ok) return { kind: 'status', status: response.status }
  try {
    return { kind: 'ok', body: (await response.json()) as T }
  } catch {
    return { kind: 'unreachable', reason: UNEXPECTED }
  }
}

/** Every page of a list, following the `Link` header's next cursor while it has results. */
export async function getAllPages<T>(baseUrl: string, path: string, token: string): Promise<SentryResult<T[]>> {
  const items: T[] = []
  let url: string | null = `${baseUrl}/api/0/${path}`
  while (url) {
    let response: Response
    try {
      response = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(TIMEOUT_MS)
      })
    } catch (error) {
      const timedOut = error instanceof Error && error.name === 'TimeoutError'
      return { kind: 'unreachable', reason: timedOut ? 'no answer within 10 s' : messageOf(error) }
    }
    if (!response.ok) return { kind: 'status', status: response.status }
    let page: unknown
    try {
      page = await response.json()
    } catch {
      page = null
    }
    if (!Array.isArray(page)) return { kind: 'unreachable', reason: UNEXPECTED }
    items.push(...(page as T[]))
    url = nextPage(response.headers.get('link'))
  }
  return { kind: 'ok', body: items }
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
