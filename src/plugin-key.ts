// The worker isn't told its own plugin key (spec §14 item 18). Orca installs a plugin under
// <profile>/plugins/<key>/<hash>/, and a development folder anywhere else is `local.<id>`.
import { isAbsolute, join, relative, sep } from 'node:path'

export function pluginKeyFor(workerFile: string, profilePath: string | undefined): string {
  if (profilePath) {
    const inPlugins = relative(join(profilePath, 'plugins'), workerFile)
    if (inPlugins && !inPlugins.startsWith('..') && !isAbsolute(inPlugins)) {
      return inPlugins.split(sep)[0]!
    }
  }
  return 'local.sentry'
}
