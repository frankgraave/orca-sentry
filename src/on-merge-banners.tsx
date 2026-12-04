// The On-merge banners (spec §7.3, §9.5): every undismissed On-merge run, at the top of the Inbox
// screen whatever the shown repo, newest first. Undo, Change and Dismiss by the run's state.
import { atom, Button, Callout, plugin, read, Row, set, Stack, Text, type OnMergeBanner, type Tone } from 'orca'
import './protocol'

/** "N more on-merge results" was pressed: every banner shows. */
const expanded = atom(false)
/** The banner whose button is on its way, so it can't be pressed twice. */
const acting = atom<string | null>(null)
/** A refused Undo or Dismiss, under its banner. */
const refusal = atom<{ worktreeId: string; message: string } | null>(null)

const TONES: Record<OnMergeBanner['state'], Tone> = {
  pending: 'warning',
  'undo pending': 'warning',
  done: 'success',
  undone: 'neutral'
}

async function act(worktreeId: string, request: 'onMerge.undo' | 'onMerge.dismiss'): Promise<void> {
  set(acting, worktreeId)
  set(refusal, null)
  try {
    const result = await plugin.request(request, { worktreeId })
    if (!result.ok) set(refusal, { worktreeId, message: result.message })
  } finally {
    set(acting, null)
  }
}

function Banner({ banner, change }: { banner: OnMergeBanner; change: () => void }) {
  const waiting = read(acting) === banner.worktreeId
  const refused = read(refusal)
  const buttons = banner.undo || banner.change || banner.dismiss
  return (
    <Callout tone={TONES[banner.state]} title={banner.title}>
      <Stack gap="xs">
        {banner.lines.map((line) => (
          <Text key={line} size="sm">
            {line}
          </Text>
        ))}
        {refused?.worktreeId === banner.worktreeId ? <Text tone="danger">{refused.message}</Text> : null}
        {buttons ? (
          <Row gap="xs">
            {banner.undo ? (
              <Button size="sm" variant="outline" disabled={waiting} onPress={() => void act(banner.worktreeId, 'onMerge.undo')}>
                Undo
              </Button>
            ) : null}
            {banner.change ? (
              <Button size="sm" variant="ghost" onPress={change}>
                Change
              </Button>
            ) : null}
            {banner.dismiss ? (
              <Button size="sm" variant="ghost" disabled={waiting} onPress={() => void act(banner.worktreeId, 'onMerge.dismiss')}>
                Dismiss
              </Button>
            ) : null}
          </Row>
        ) : null}
      </Stack>
    </Callout>
  )
}

/** The banners, newest first; with three or more, the newest plus "N more on-merge results",
 *  which shows them all. **Change** opens Settings → Repos, where the repo's On-merge dropdown is
 *  (§9.5); the panel can't scroll to the row (#75). */
export function OnMergeBanners({ banners, openRepos }: { banners: OnMergeBanner[]; openRepos: () => void }) {
  if (banners.length === 0) return null
  const shown = banners.length >= 3 && !read(expanded) ? banners.slice(0, 1) : banners
  const more = banners.length - shown.length
  return (
    <Stack gap="sm">
      {shown.map((banner) => (
        <Banner key={banner.worktreeId} banner={banner} change={openRepos} />
      ))}
      {more > 0 ? (
        <Button size="sm" variant="ghost" onPress={() => set(expanded, true)}>
          {`${more} more on-merge results`}
        </Button>
      ) : null}
    </Stack>
  )
}
