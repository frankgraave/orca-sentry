// PROTOTYPE, throw away. Sentry panel prototype for "Panel and triage UX" (issue #6):
// three structurally different layouts on one panel, switched by the bar at the bottom.
// Mock data only; triage actions show what the real plugin would send.
import { atom, read, set, Box, IconButton, Row, Separator, Stack, Text } from 'orca'
import { VARIANTS } from './variants'

const KEYS = Object.keys(VARIANTS) as (keyof typeof VARIANTS)[]
const variant = atom<keyof typeof VARIANTS>('prototype.variant', 'C2', { persist: 'plugin' })

function Switcher() {
  const cur = read(variant)
  const i = KEYS.indexOf(cur)
  const step = (d: number) => set(variant, KEYS[(i + d + KEYS.length) % KEYS.length])
  return (
    <Box border="accent" radius="full" paddingX="sm" paddingY="xs" background="accent">
      <Row justify="between">
        <IconButton icon="collapse" label="Previous variant" size="xs" onPress={() => step(-1)} />
        <Text size="xs" weight="semibold">PROTOTYPE {cur} ({VARIANTS[cur].name})</Text>
        <IconButton icon="next" label="Next variant" size="xs" onPress={() => step(1)} />
      </Row>
    </Box>
  )
}

export default function Panel() {
  return (
    <Stack gap="md">
      <Switcher />
      <Separator />
      {VARIANTS[read(variant)].render()}
    </Stack>
  )
}
