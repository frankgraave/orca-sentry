// Records the fake Sentry server's fixtures from a real Sentry org (spec §12.1). Opt-in, by hand,
// against a dedicated sentry.io test org; never in CI. The diff of the fixture files shows API drift.
//
//   SENTRY_URL=https://sentry.io SENTRY_TOKEN=… npm run record-fixtures
//
// SENTRY_ORG picks the org when the token reaches several. It records the first page of each
// endpoint, Sentry's project repo links for the org's first project only, and the detail and
// recommended event of one Sentry issue. Fixtures are
// committed to a public repo, so people (names, usernames, emails, avatars, login dates and
// timezone) and the token are scrubbed before writing.
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export type RecordOptions = {
  /** Where the calls that aren't org-scoped go, e.g. `https://sentry.io`. */
  baseUrl: string
  token: string
  /** The org slug; needed only when the token reaches several orgs. */
  org?: string
  outDir: string
}

/** What one fixture file holds: the route it answers, and the response. */
export type Fixture = {
  route: string
  status: number
  headers: Record<string, string>
  body: unknown
}

/** The response headers worth keeping: paging and hit counts. */
const KEPT_HEADERS = ['link', 'x-hits', 'x-max-hits']

export async function recordFixtures({ baseUrl, token, org, outDir }: RecordOptions): Promise<void> {
  /** Fetches `route` (`GET /path/` with `{org}` / `{proj}` segments) with those segments filled in,
   *  and `query` as its query string. */
  const get = async (
    base: string,
    route: string,
    values: Record<string, string> = {},
    query: Record<string, string> = {}
  ): Promise<Fixture> => {
    const path = route
      .slice('GET '.length)
      .replace(/\{(\w+)\}/g, (_, name: string) => encodeURIComponent(values[name] ?? ''))
    const search = new URLSearchParams(query).toString()
    const url = `${base}${path}${search ? `?${search}` : ''}`
    const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } })
    if (!response.ok) throw new Error(`${route} (${path}) answered ${response.status}`)
    const headers: Record<string, string> = {}
    for (const name of KEPT_HEADERS) {
      const value = response.headers.get(name)
      if (value !== null) headers[name] = value
    }
    return { route, status: response.status, headers, body: scrub(await response.json(), token, false) }
  }

  const fixtures: Record<string, Fixture> = {}
  fixtures.root = await get(baseUrl, 'GET /api/0/')
  fixtures.organizations = await get(baseUrl, 'GET /api/0/organizations/')

  const chosen = pickOrg(fixtures.organizations.body as Org[], org)
  const region = chosen.links.regionUrl
  const inOrg = { org: chosen.slug }
  fixtures.organization = await get(region, 'GET /api/0/organizations/{org}/', inOrg)
  fixtures.repos = await get(region, 'GET /api/0/organizations/{org}/repos/', inOrg)
  fixtures['code-mappings'] = await get(region, 'GET /api/0/organizations/{org}/code-mappings/', inOrg)
  fixtures.projects = await get(region, 'GET /api/0/organizations/{org}/projects/', inOrg)
  const [project] = fixtures.projects.body as { slug: string }[]
  if (!project) throw new Error(`${chosen.slug} has no projects to record Sentry's project repos from`)
  fixtures['project-repo'] = await get(region, 'GET /api/0/projects/{org}/{proj}/repo/', {
    ...inOrg,
    proj: project.slug
  })
  // The org's unresolved issues in every project: the shape of the Inbox, Mine and All lists (§6.2).
  fixtures.issues = await get(region, 'GET /api/0/organizations/{org}/issues/', inOrg, {
    project: '-1',
    query: 'is:unresolved',
    sort: 'date',
    limit: '100'
  })
  // The detail and event of one Sentry issue, a regressed one when there is one (for its
  // set_regression activity): the Issue screen's shapes (§6.3, §7.4).
  const listed = fixtures.issues.body as { id: string; substatus?: string }[]
  const issue = listed.find((i) => i.substatus === 'regressed') ?? listed[0]
  if (issue) {
    const inIssue = { ...inOrg, id: issue.id }
    fixtures.issue = await get(region, 'GET /api/0/organizations/{org}/issues/{id}/', inIssue)
    const recommended = 'GET /api/0/organizations/{org}/issues/{id}/events/recommended/'
    // Where the server has no recommended event, the latest stands in, served at the same route.
    fixtures.event = await get(region, recommended, inIssue).catch(async () => ({
      ...(await get(region, 'GET /api/0/organizations/{org}/issues/{id}/events/latest/', inIssue)),
      route: recommended
    }))
  }

  await mkdir(outDir, { recursive: true })
  for (const [name, fixture] of Object.entries(fixtures)) {
    await writeFile(join(outDir, `${name}.json`), `${JSON.stringify(fixture, null, 2)}\n`)
  }
}

type Org = { slug: string; links: { regionUrl: string } }

function pickOrg(orgs: Org[], slug: string | undefined): Org {
  if (slug !== undefined) {
    const org = orgs.find((candidate) => candidate.slug === slug)
    if (!org) throw new Error(`The token can't reach the org ${slug}`)
    return org
  }
  if (orgs.length !== 1) {
    throw new Error(
      `The token reaches ${orgs.length} orgs (${orgs.map((o) => o.slug).join(', ')}); set SENTRY_ORG`
    )
  }
  return orgs[0]!
}

const EMAIL = /[^\s@"<>]+@[^\s@"<>]+\.[a-z]{2,}/gi
const SCRUBBED_DATE = '2026-01-01T00:00:00Z'
/** A person's fields and what they become; `timezone` also anywhere inside the person. */
const PERSON_FIELDS: Record<string, string> = {
  name: 'Test User',
  username: 'user@example.com',
  avatarUrl: 'https://example.com/avatar.png',
  dateJoined: SCRUBBED_DATE,
  lastLogin: SCRUBBED_DATE,
  lastActive: SCRUBBED_DATE
}

/** Replaces people's details and the token, keeping every value's place and type. */
function scrub(value: unknown, token: string, inPerson: boolean): unknown {
  if (typeof value === 'string') {
    return value.split(token).join('<token>').replace(EMAIL, 'user@example.com')
  }
  if (Array.isArray(value)) return value.map((item) => scrub(item, token, inPerson))
  if (value === null || typeof value !== 'object') return value
  const record = value as Record<string, unknown>
  const isPerson = 'email' in record || 'username' in record
  const out: Record<string, unknown> = {}
  for (const [key, field] of Object.entries(record)) {
    if (typeof field === 'string' && isPerson && key in PERSON_FIELDS) out[key] = PERSON_FIELDS[key]
    else if (typeof field === 'string' && (isPerson || inPerson) && key === 'timezone') out[key] = 'UTC'
    else out[key] = scrub(field, token, isPerson || inPerson)
  }
  return out
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { SENTRY_URL, SENTRY_TOKEN, SENTRY_ORG } = process.env
  if (!SENTRY_URL || !SENTRY_TOKEN) {
    console.error('Set SENTRY_URL (e.g. https://sentry.io) and SENTRY_TOKEN.')
    process.exit(1)
  }
  const outDir = fileURLToPath(new URL('../test/fixtures/sentry/', import.meta.url))
  await recordFixtures({ baseUrl: SENTRY_URL.replace(/\/+$/, ''), token: SENTRY_TOKEN, org: SENTRY_ORG, outDir })
  console.log(`Recorded the fixtures into ${outDir}`)
}
