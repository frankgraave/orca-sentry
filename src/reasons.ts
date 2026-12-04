// Why a Sentry issue is listed (spec §7.3, §7.4): its label, colour and icon, shared by the Inbox
// rows and the Issue screen's reason badge.
import type { IconName, Tone } from 'orca'

export type Reason = { label: string; tone: Tone; icon: IconName }

export const REASONS: Record<string, Reason> = {
  regressed: { label: 'Regression', tone: 'danger', icon: 'warning' },
  escalating: { label: 'Escalating', tone: 'warning', icon: 'zap' },
  new: { label: 'New', tone: 'accent', icon: 'bell' }
}
export const UNRESOLVED: Reason = { label: 'Unresolved', tone: 'neutral', icon: 'bug' }
