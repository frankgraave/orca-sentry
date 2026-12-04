// Matching a git remote to a Sentry repo (spec §5.1 "Matching a remote to a Sentry repo").

/** Hosts where a Sentry repo without `url` still matches by its name. */
const NAME_HOSTS = new Set(['github.com', 'gitlab.com', 'bitbucket.org'])

/** A remote or repo URL as `host/path`, without user, port, trailing `/` and `.git`, lowercased;
 *  null when it isn't one of the accepted forms. */
function normalise(url: string): { host: string; path: string } | null {
  const parsed =
    /^(?:https?|ssh):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(url) ??
    /^(?:[^@/]+@)?([^/:]+):(?!\/)(.+)$/.exec(url)
  if (!parsed) return null
  const [, host, rawPath] = parsed as unknown as [string, string, string]
  const path = rawPath.replace(/\/+$/, '').replace(/\.git$/i, '')
  return { host: host.toLowerCase(), path: path.toLowerCase() }
}

/** Whether a git remote URL points at this Sentry repo (§5.1 step 2). */
export function matchesSentryRepo(remoteUrl: string, repo: { name: string; url?: string | null }): boolean {
  const remote = normalise(remoteUrl)
  if (!remote) return false
  if (repo.url) {
    const sentry = normalise(repo.url)
    return sentry !== null && sentry.host === remote.host && sentry.path === remote.path
  }
  return NAME_HOSTS.has(remote.host) && repo.name.toLowerCase() === remote.path
}
