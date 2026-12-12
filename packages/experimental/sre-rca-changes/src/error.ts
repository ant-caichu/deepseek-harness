/**
 * Typed failures for the sre-rca-changes capability.
 * @module @deepseek-ai/dsh-sre-rca-changes/error
 */

import { HarnessError } from '@deepseek-ai/dsh-error'

/** Stable failure codes carried by {@link RecentChangesError}. */
export const RECENT_CHANGES_CODES = {
  CREDENTIAL_MISSING: 'RECENT_CHANGES_CREDENTIAL_MISSING',
  CREDENTIAL_UNAVAILABLE: 'RECENT_CHANGES_CREDENTIAL_UNAVAILABLE',
  UNAUTHORIZED: 'RECENT_CHANGES_UNAUTHORIZED',
  HTTP_ERROR: 'RECENT_CHANGES_HTTP_ERROR',
  TIMEOUT: 'RECENT_CHANGES_TIMEOUT',
  NETWORK_ERROR: 'RECENT_CHANGES_NETWORK_ERROR',
  INVALID_RESPONSE: 'RECENT_CHANGES_INVALID_RESPONSE',
  RESPONSE_TOO_LARGE: 'RECENT_CHANGES_RESPONSE_TOO_LARGE',
} as const

/** One stable failure code. */
export type RecentChangesErrorCode = typeof RECENT_CHANGES_CODES[keyof typeof RECENT_CHANGES_CODES]

/**
 * A failure to obtain or interpret recent changes. Messages are safe to show
 * the model: they never contain the endpoint, token, or response body.
 */
export class RecentChangesError extends HarnessError {
  declare readonly code: RecentChangesErrorCode
}
