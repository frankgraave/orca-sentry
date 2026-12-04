// Sentry HTTP for the worker. Account-level calls go to sentry.io itself (§4.1); org calls go to the
// org's region URL. Tests point the sentry.io base at the fake Sentry (§12.1) with an environment
// variable; the panel never offers it.

const TIMEOUT_MS = 10_000

/** `https://sentry.io`, or the fake Sentry's URL under test. */
export function sentryIoUrl(): string {
  return process.env.ORCA_SENTRY_TEST_BASE_URL ?? 'https://sentry.io'
}

/** A call's outcome: the parsed body, Sentry's error status, or no answer at all. */
export type SentryResult<T> =
  | { kind: 'ok'; body: T }
  | { kind: 'status'; status: number }
  | { kind: 'unreachable'; reason: string }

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
  return { kind: 'ok', body: (await response.json()) as T }
}

function messageOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  const cause = (error as { cause?: unknown }).cause
  return cause instanceof Error ? cause.message : error.message
}
