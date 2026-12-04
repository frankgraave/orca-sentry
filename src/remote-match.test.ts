// Matching a git remote to a Sentry repo (spec §5.1 "Matching a remote to a Sentry repo", §12.5 item 5).
import { assert, test } from 'orca/testing'
import { matchesSentryRepo } from './remote-match'

const GITHUB = { name: 'acme/api', url: 'https://github.com/acme/api' }

const cases: { remote: string; repo: { name: string; url?: string | null }; match: boolean; why: string }[] = [
  { why: 'scp form', remote: 'git@github.com:acme/api.git', repo: GITHUB, match: true },
  { why: 'ssh:// with port', remote: 'ssh://git@github.com:22/acme/api.git', repo: GITHUB, match: true },
  { why: 'https with user', remote: 'https://frank@github.com/acme/api', repo: GITHUB, match: true },
  { why: '.git and trailing /', remote: 'https://github.com/acme/api.git/', repo: GITHUB, match: true },
  { why: 'trailing / on the Sentry url', remote: 'https://github.com/acme/api', repo: { ...GITHUB, url: 'https://github.com/acme/api/' }, match: true },
  { why: 'mixed case', remote: 'git@GitHub.com:Acme/API.git', repo: GITHUB, match: true },
  { why: 'another repo', remote: 'git@github.com:acme/web.git', repo: GITHUB, match: false },
  { why: 'another host, same path', remote: 'git@gitlab.com:acme/api.git', repo: GITHUB, match: false },
  {
    why: 'self-hosted GitLab through url',
    remote: 'ssh://git@gitlab.acme.dev:2222/platform/api.git',
    repo: { name: 'platform/api', url: 'https://gitlab.acme.dev/platform/api' },
    match: true
  },
  { why: 'no url: name on github.com', remote: 'git@github.com:acme/api.git', repo: { name: 'acme/api' }, match: true },
  { why: 'no url: name, mixed case', remote: 'https://gitlab.com/Acme/Api', repo: { name: 'acme/api', url: null }, match: true },
  { why: 'no url: name on bitbucket.org', remote: 'git@bitbucket.org:acme/api.git', repo: { name: 'Acme/Api' }, match: true },
  { why: 'no url: self-hosted host never matches by name', remote: 'git@git.acme.dev:acme/api.git', repo: { name: 'acme/api' }, match: false },
  { why: 'no url: another name', remote: 'git@github.com:acme/web.git', repo: { name: 'acme/api' }, match: false },
  { why: 'not a remote URL', remote: '/srv/git/api.git', repo: GITHUB, match: false }
]

test('a remote matches a Sentry repo by its normalised url, or by name on the big hosts (§5.1)', () => {
  for (const { why, remote, repo, match } of cases) {
    assert.equal(matchesSentryRepo(remote, repo), match, why)
  }
})
