// Redraws the orca.dev directory's images (#82): the cover and the screenshots that orca-plugin.json
// lists. Needs the Orca desktop app (macOS for `sips`):
//
//   npm run shots
//   npm run shots -- --layout-only   # step 2 only, from the last panel shots in .orca/shots/listing
//
// 1. `orca plugin shot --scenario listing-*` draws the panel from made-up demo data
//    (src/listing-scenarios.ts). Orca draws these inside its own window, so the script waits until
//    you minimize it.
// 2. Orca's browser lays each panel shot out on a 1280×800 canvas (scripts/shots/*.html), captures
//    it at 2× and scales it down to 1280×800. The directory holds back versions with large images
//    for review ("size"), so the images stay at the directory's smallest screenshot size.
import { execFile } from 'node:child_process'
import { access, mkdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const root = fileURLToPath(new URL('..', import.meta.url))
const orca = process.env.ORCA_CLI_COMMAND ?? 'orca'
const raw = join(root, '.orca/shots/listing')

/** Each screenshot: its scenario, and the headline and line drawn beside the panel. orca-plugin.json
 *  lists them as assets/screenshots/<file>.png, with their alt text and caption. */
const SHOTS = [
  {
    scenario: 'listing-inbox',
    file: 'inbox',
    title: 'Sentry issues, next to your code',
    text: 'New, regressed and escalating Sentry issues of the repo you are working in, in Orca’s sidebar.'
  },
  {
    scenario: 'listing-issue',
    file: 'issue',
    title: 'The whole Sentry issue',
    text: 'The stack trace with your worktree’s source, breadcrumbs and activity. Resolve, archive, take or skip, each with Undo.'
  },
  {
    scenario: 'listing-fix',
    file: 'fix',
    title: 'Fix it in a worktree',
    text: 'A new worktree with Claude Code or Codex, a prompt built from the Sentry issue, and the two linked.'
  },
  {
    scenario: 'listing-on-merge',
    file: 'on-merge',
    title: 'Resolved when it’s merged',
    text: 'Once the branch is merged, its Linked issues are resolved in Sentry, in the next release. With Undo.'
  },
  {
    scenario: 'listing-repos',
    file: 'repos',
    title: 'Mapped from your git remotes',
    text: 'Most repos find their own Sentry projects from their git remotes. Choose per repo what a merge does.'
  }
]
const COVER_SCENARIO = 'listing-inbox'
/** The width every image is scaled down to (16:10, so 1280×800), and the directory's limit per image
 *  (manifest schema). */
const WIDTH = 1280
const SCREENSHOT = { limitKb: 1536 }
const COVER = { limitKb: 1024 }
/** How long the script waits for Orca's window to be minimized. */
const MINIMIZE_WAIT_MS = 2 * 60_000

/** Runs Orca's CLI with --json; its `result`, or throws its error message. */
async function call(args: string[]): Promise<Record<string, unknown>> {
  // Orca's CLI exits 1 on an error it still answers in JSON; anything else (no CLI, a crash) is thrown as is.
  const { stdout } = await run(orca, [...args, '--json'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).catch(
    (error: Error & { stdout?: string }) => {
      if (!error.stdout?.trim()) throw error
      return { stdout: error.stdout }
    }
  )
  const answer = JSON.parse(stdout) as { ok: boolean; result?: Record<string, unknown>; error?: { message: string } }
  if (!answer.ok) throw new Error(`orca ${args.slice(0, 2).join(' ')}: ${answer.error?.message ?? stdout}`)
  return answer.result ?? {}
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** One panel shot of a scenario, in the dark theme. While Orca's window is on screen, Orca refuses
 *  it (its message says the window must be "hidden or minimized"); the script waits for that. */
async function panel(scenario: string): Promise<string> {
  const out = join(raw, `${scenario}.png`)
  for (let asked = false, until = Date.now() + MINIMIZE_WAIT_MS; ; ) {
    try {
      await call(['plugin', 'shot', root, '--scenario', scenario, '--theme', 'dark', '--width', '440', '--out', out])
      return out
    } catch (error) {
      if (!String(error).includes('hidden or minimized') || Date.now() > until) throw error
      if (!asked) console.log('Minimize Orca’s window (⌘M) to take the panel shots…')
      asked = true
      await sleep(2000)
    }
  }
}

const kb = async (path: string) => (await stat(path)).size / 1024
const sips = (args: string[]) => run('sips', args)

/** Captures a layout at 2560×1600, once its panel image has loaded, and scales it down to WIDTH;
 *  throws if it still passes the kind's limit. */
async function capture(page: string, url: string, out: string, { limitKb }: typeof SCREENSHOT): Promise<void> {
  await call(['goto', '--page', page, '--url', url])
  await call(['exec', '--page', page, '--command', `wait --fn ${JSON.stringify("document.getElementById('panel').complete")}`])
  await call(['exec', '--page', page, '--command', `screenshot #canvas ${JSON.stringify(out)}`])
  await sips(['--resampleWidth', String(WIDTH), out])
  if ((await kb(out)) > limitKb) throw new Error(`${out} is ${Math.round(await kb(out))} KB, over ${limitKb} KB`)
}

await mkdir(raw, { recursive: true })
await mkdir(join(root, 'assets/screenshots'), { recursive: true })
const layoutOnly = process.argv.includes('--layout-only')
const panels = new Map<string, string>()
for (const { scenario } of SHOTS) {
  if (layoutOnly) {
    const shot = join(raw, `${scenario}.png`)
    await access(shot).catch(() => {
      throw new Error(`No panel shot ${shot}; run npm run shots without --layout-only first`)
    })
    panels.set(scenario, shot)
  } else {
    panels.set(scenario, await panel(scenario))
    console.log(`panel ${scenario}`)
  }
}
if (!layoutOnly) console.log('Panel shots done; you can bring Orca back.')

const layout = (name: string, params: Record<string, string>) =>
  `${pathToFileURL(join(root, 'scripts/shots', name)).href}?${new URLSearchParams(params)}`
const { browserPageId: page } = await call(['tab', 'create', '--url', 'about:blank'])
if (typeof page !== 'string') throw new Error('Orca opened no browser tab')
try {
  for (const shot of SHOTS) {
    const out = join(root, `assets/screenshots/${shot.file}.png`)
    const url = layout('canvas.html', { panel: pathToFileURL(panels.get(shot.scenario)!).href, title: shot.title, text: shot.text })
    await capture(page, url, out, SCREENSHOT)
    console.log(`assets/screenshots/${shot.file}.png`)
  }
  const cover = join(root, 'assets/cover.png')
  await capture(page, layout('cover.html', { panel: pathToFileURL(panels.get(COVER_SCENARIO)!).href }), cover, COVER)
  console.log('assets/cover.png')
} finally {
  await call(['tab', 'close', '--page', page]).catch(() => undefined)
}
