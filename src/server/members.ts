import type { Response } from 'express'
import type { AppContext } from './types'
import { cleanMemberName } from '../shared/library'
import { lanAccessIncludes, type LanAccessLevel } from '../shared/lanPolicy'

/** The LAN session fields server routes rely on (set by lanSecurity). */
export interface LanSessionInfo {
  name?: string
  accessLevel?: LanAccessLevel
}

/** Who is making this request: a paired LAN device's name, or the desktop user's name. */
export function requestOwner(ctx: AppContext, res: Response): string {
  const session = res.locals.lanSession as LanSessionInfo | undefined
  if (session) return cleanMemberName(session.name, 'Guest device')
  return cleanMemberName(ctx.state.backendConfig.memberName, 'Desktop')
}

/**
 * Guard for configuration endpoints: the desktop loopback always passes, and
 * a paired LAN session only when it carries the admin access level.
 */
export function isDesktopOrAdmin(res: Response): boolean {
  const session = res.locals.lanSession as LanSessionInfo | undefined
  if (!session) return true
  return lanAccessIncludes(session.accessLevel, 'admin')
}
