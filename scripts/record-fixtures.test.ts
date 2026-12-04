// The fixture recorder (spec §12.1), run against fakes standing in for sentry.io and a region.
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { startFakeSentry } from '../test/fake-sentry/fake-sentry'
import { recordFixtures } from './record-fixtures'

const TOKEN = 'sntryu_secret-test-token'
const PERSON = {
  id: '42',
  name: 'Ada Lovelace',
  username: 'ada@example.org',
  email: 'ada@example.org',
  emails: [{ id: '1', email: 'ada@example.org', is_verified: true }],
  avatarUrl: 'https://gravatar.com/avatar/abc123',
  avatar: { avatarType: 'letter_avatar', avatarUuid: null },
  dateJoined: '2026-12-03T22:07:53.110670Z',
  lastLogin: '2026-12-03T22:07:53.193551Z',
  lastActive: '2026-12-04T08:44:20.036459Z',
  options: { language: 'en', timezone: 'Europe/Amsterdam' }
}
const SCRUBBED_PERSON = {
  id: '42',
  name: 'Test User',
  username: 'user@example.com',
  email: 'user@example.com',
  emails: [{ id: '1', email: 'user@example.com', is_verified: true }],
  avatarUrl: 'https://example.com/avatar.png',
  avatar: { avatarType: 'letter_avatar', avatarUuid: null },
  dateJoined: '2026-01-01T00:00:00Z',
  lastLogin: '2026-01-01T00:00:00Z',
  lastActive: '2026-01-01T00:00:00Z',
  options: { language: 'en', timezone: 'UTC' }
}

test('records each endpoint from sentry.io and the org region, with people and the token scrubbed', async () => {
  const sentry = await startFakeSentry()
  const region = await startFakeSentry()
  const out = await mkdtemp(join(tmpdir(), 'fixtures-'))
  try {
    sentry.set('GET /api/0/', { version: '0', auth: { scopes: ['org:read'] }, user: PERSON })
    sentry.set('GET /api/0/organizations/', [
      { id: '1', slug: 'acme', name: 'Acme', links: { regionUrl: region.url } }
    ])
    region.set('GET /api/0/organizations/{org}/', {
      id: '1',
      slug: 'acme',
      onboardingTasks: [{ task: 'setup_release', user: PERSON }]
    })
    region.set('GET /api/0/organizations/{org}/repos/', [{ id: '7', name: 'acme/api' }], {
      status: 200,
      headers: { Link: '<x>; rel="next"; results="false"', 'X-Hits': '1', 'X-Other': 'dropped' }
    })
    region.set('GET /api/0/organizations/{org}/code-mappings/', [{ id: '3', projectId: '11', repoId: '7' }])
    region.set('GET /api/0/organizations/{org}/projects/', [{ id: '11', slug: 'api' }])
    region.set('GET /api/0/projects/{org}/{proj}/repo/', [{ repositoryId: '7', repoName: 'acme/api' }])
    region.set(
      'GET /api/0/organizations/{org}/issues/',
      [
        { id: '5', shortId: 'API-1', substatus: 'new', assignedTo: PERSON },
        { id: '6', shortId: 'API-2', substatus: 'regressed' }
      ],
      { status: 200, headers: { 'X-Hits': '2' } }
    )
    region.set('GET /api/0/organizations/{org}/issues/{id}/', {
      id: '6',
      activity: [{ id: '90', type: 'set_regression', user: PERSON }]
    })
    // No recommended event on this server: the latest is recorded instead (§6.3).
    region.set('GET /api/0/organizations/{org}/issues/{id}/events/recommended/', { detail: 'Not found' }, { status: 404 })
    region.set('GET /api/0/organizations/{org}/issues/{id}/events/latest/', { eventID: 'abc', entries: [] })

    await recordFixtures({ baseUrl: sentry.url, token: TOKEN, outDir: out })

    assert.deepEqual((await readdir(out)).sort(), [
      'code-mappings.json',
      'event.json',
      'issue.json',
      'issues.json',
      'organization.json',
      'organizations.json',
      'project-repo.json',
      'projects.json',
      'repos.json',
      'root.json'
    ])
    const root = JSON.parse(await readFile(join(out, 'root.json'), 'utf8'))
    assert.deepEqual(root, {
      route: 'GET /api/0/',
      status: 200,
      headers: {},
      body: { version: '0', auth: { scopes: ['org:read'] }, user: SCRUBBED_PERSON }
    })
    const organization = JSON.parse(await readFile(join(out, 'organization.json'), 'utf8'))
    assert.deepEqual(organization.body.onboardingTasks[0].user, SCRUBBED_PERSON)
    const repos = JSON.parse(await readFile(join(out, 'repos.json'), 'utf8'))
    assert.deepEqual(repos, {
      route: 'GET /api/0/organizations/{org}/repos/',
      status: 200,
      headers: { link: '<x>; rel="next"; results="false"', 'x-hits': '1' },
      body: [{ id: '7', name: 'acme/api' }]
    })
    const issues = JSON.parse(await readFile(join(out, 'issues.json'), 'utf8'))
    assert.equal(issues.route, 'GET /api/0/organizations/{org}/issues/')
    assert.deepEqual(issues.body[0].assignedTo, SCRUBBED_PERSON)
    assert.deepEqual(region.requests.find((r) => r.path.endsWith('/issues/'))?.query, {
      project: '-1',
      query: 'is:unresolved',
      sort: 'date',
      limit: '100'
    })
    // The detail and event of a regressed Sentry issue: the Issue screen's shapes (§6.3, §7.4).
    const issue = JSON.parse(await readFile(join(out, 'issue.json'), 'utf8'))
    assert.equal(issue.route, 'GET /api/0/organizations/{org}/issues/{id}/')
    assert.deepEqual(issue.body.activity[0].user, SCRUBBED_PERSON)
    const event = JSON.parse(await readFile(join(out, 'event.json'), 'utf8'))
    assert.equal(event.route, 'GET /api/0/organizations/{org}/issues/{id}/events/recommended/')
    assert.equal(event.body.eventID, 'abc')
    const projectRepo = JSON.parse(await readFile(join(out, 'project-repo.json'), 'utf8'))
    assert.equal(projectRepo.route, 'GET /api/0/projects/{org}/{proj}/repo/')

    for (const file of await readdir(out)) {
      const text = await readFile(join(out, file), 'utf8')
      assert.ok(!text.includes(TOKEN), `${file} holds the token`)
      assert.ok(!text.includes('ada@example.org') && !text.includes('Lovelace'), `${file} holds a person`)
    }
    assert.deepEqual(
      sentry.requests.map((r) => r.path),
      ['/api/0/', '/api/0/organizations/']
    )
    assert.deepEqual(
      region.requests.map((r) => r.path),
      [
        '/api/0/organizations/acme/',
        '/api/0/organizations/acme/repos/',
        '/api/0/organizations/acme/code-mappings/',
        '/api/0/organizations/acme/projects/',
        '/api/0/projects/acme/api/repo/',
        '/api/0/organizations/acme/issues/',
        '/api/0/organizations/acme/issues/6/',
        '/api/0/organizations/acme/issues/6/events/recommended/',
        '/api/0/organizations/acme/issues/6/events/latest/'
      ]
    )
    for (const request of [...sentry.requests, ...region.requests]) {
      assert.equal(request.authorization, `Bearer ${TOKEN}`)
    }
  } finally {
    await sentry.close()
    await region.close()
    await rm(out, { recursive: true, force: true })
  }
})
