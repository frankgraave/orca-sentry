// Shows the plugin's panel through Orca's `orca` CLI (spec §6.7 Click target, §14 item 18): the
// host API can't, but the worker keeps ORCA_USER_DATA_PATH so the CLI reaches the running app.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pluginKeyFor } from './plugin-key'

const TIMEOUT_MS = 10_000
const PANEL_ID = 'sentry'

/** Resolves with null once the panel is shown, or with why it isn't. */
export function showPanel(): Promise<string | null> {
  const key = pluginKeyFor(fileURLToPath(import.meta.url), process.env.ORCA_USER_DATA_PATH)
  const args = ['plugin', 'open', key, '--panel', PANEL_ID]
  const cli = bundledCli()
  const [file, argv] = cli ? [process.execPath, [cli, ...args]] : ['orca', args]
  return new Promise((resolve) => {
    execFile(file, argv, { timeout: TIMEOUT_MS }, (error, _stdout, stderr) => {
      resolve(error ? `orca ${args.join(' ')} failed: ${String(stderr).trim() || error.message}` : null)
    })
  })
}

/** Orca's bundled CLI, beside the worker's host entry, when this runs as a real Orca worker. */
function bundledCli(): string | null {
  const entry = process.argv[1]
  if (!entry?.endsWith('plugin-host-entry.js')) return null
  const cli = join(dirname(entry), '..', 'cli', 'index.js')
  return existsSync(cli) ? cli : null
}
