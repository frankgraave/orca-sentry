// Records the fake Sentry server's fixtures from a real Sentry org (spec §12.1). Opt-in, by hand,
// against a dedicated sentry.io test org; never in CI. The diff of the fixture files shows API drift.
//
//   SENTRY_URL=https://sentry.io SENTRY_TOKEN=… npm run record-fixtures
//
// SENTRY_ORG picks the org when the token reaches several. Fixtures are committed to a public
// repo, so people (names, usernames, emails, avatars) and the token are scrubbed before writing.
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export type RecordOptions = {
  /** Where account-level calls go, e.g. `https://sentry.io`. */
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
  const get = async (base: string, route: string, path: string): Promise<Fixture> => {
    const response = await fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${token}` } })
    if (!response.ok) throw new Error(`${route} (${path}) answered ${response.status}`)
    const headers: Record<string, string> = {}
    for (const name of KEPT_HEADERS) {
      const value = response.headers.get(name)
      if (value !== null) headers[name] = value
    }
    return { route, status: response.status, headers, body: scrub(await response.json(), token) }
  }

  const fixtures: Record<string, Fixture> = {}
  fixtures.root = await get(baseUrl, 'GET /api/0/', '/api/0/')
  fixtures.organizations = await get(baseUrl, 'GET /api/0/organizations/', '/api/0/organizations/')

  const chosen = pickOrg(fixtures.organizations.body as Org[], org)
  const region = chosen.links.regionUrl
  const slug = encodeURIComponent(chosen.slug)
  fixtures.organization = await get(region, 'GET /api/0/organizations/{org}/', `/api/0/organizations/${slug}/`)
  fixtures.repos = await get(region, 'GET /api/0/organizations/{org}/repos/', `/api/0/organizations/${slug}/repos/`)
  fixtures['code-mappings'] = await get(
    region,
    'GET /api/0/organizations/{org}/code-mappings/',
    `/api/0/organizations/${slug}/code-mappings/`
  )
  fixtures.projects = await get(
    region,
    'GET /api/0/organizations/{org}/projects/',
    `/api/0/organizations/${slug}/projects/`
  )
  const [project] = fixtures.projects.body as { slug: string }[]
  if (!project) throw new Error(`${chosen.slug} has no projects to record a project repo link from`)
  fixtures['project-repo'] = await get(
    region,
    'GET /api/0/projects/{org}/{proj}/repo/',
    `/api/0/projects/${slug}/${encodeURIComponent(project.slug)}/repo/`
  )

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
const PERSON_FIELDS: Record<string, unknown> = {
  name: 'Test User',
  username: 'user@example.com',
  avatarUrl: 'https://example.com/avatar.png'
}

/** Replaces people's details and the token, keeping every value's place and type. */
function scrub(value: unknown, token: string): unknown {
  if (typeof value === 'string') {
    return value.split(token).join('<token>').replace(EMAIL, 'user@example.com')
  }
  if (Array.isArray(value)) return value.map((item) => scrub(item, token))
  if (value === null || typeof value !== 'object') return value
  const record = value as Record<string, unknown>
  const isPerson = 'email' in record || 'username' in record
  const out: Record<string, unknown> = {}
  for (const [key, field] of Object.entries(record)) {
    out[key] =
      isPerson && key in PERSON_FIELDS && typeof field === 'string' ? PERSON_FIELDS[key] : scrub(field, token)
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
