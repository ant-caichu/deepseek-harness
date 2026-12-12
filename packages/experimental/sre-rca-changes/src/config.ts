/**
 * Deployment configuration for the sre-rca-changes plugin.
 * @module @deepseek-ai/dsh-sre-rca-changes/config
 */

import z from '@deepseek-ai/schemastery'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import type { CredentialRef } from '@deepseek-ai/dsh-credentials'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'

/** The default lookback window, in minutes. */
export const DEFAULT_WINDOW_MINUTES = 120

/** The default per-request deadline, in milliseconds. */
export const DEFAULT_TIMEOUT_MS = 5_000

/** The default maximum number of changes retained in one snapshot. */
export const DEFAULT_MAX_ITEMS = 50

/** The default response-body byte cap. */
export const DEFAULT_MAX_RESPONSE_BYTES = 1_000_000

/** The default cap on the complete injected summary text. */
export const DEFAULT_MAX_SUMMARY_CHARS = 4_000

/** Largest lookback whose start still falls inside the JavaScript Date range. */
export const MAX_WINDOW_MINUTES = Math.floor(8.64e15 / 60_000)

/** Deployment-varying configuration accepted from `cordis.yml`. */
export interface Config {
  /** Change-service root URL; the client appends `/api/v1/changes`. */
  baseUrl: string
  /** Credential reference holding an API key. Omit for an unauthenticated service. */
  tokenEnv?: string
  /** Lookback window in minutes; defaults to 120. */
  windowMinutes?: number
  /** Per-request deadline in milliseconds; defaults to 5000. */
  timeoutMs?: number
  /** Maximum changes retained in one snapshot; defaults to 50. */
  maxItems?: number
  /** Response-body byte cap; defaults to 1000000. */
  maxResponseBytes?: number
  /** Cap on the complete injected summary text; defaults to 4000. */
  maxSummaryChars?: number
}

/** Schemastery validation for {@link Config}. */
export const Config: z<Config> = z.object({
  baseUrl: z.string().required(),
  tokenEnv: z.string().role('credential-ref'),
  windowMinutes: z.number().step(1).min(1).default(DEFAULT_WINDOW_MINUTES),
  timeoutMs: z.number().step(1).min(1).default(DEFAULT_TIMEOUT_MS),
  maxItems: z.number().step(1).min(1).default(DEFAULT_MAX_ITEMS),
  maxResponseBytes: z.number().step(1).min(1).default(DEFAULT_MAX_RESPONSE_BYTES),
  maxSummaryChars: z.number().step(1).min(1).default(DEFAULT_MAX_SUMMARY_CHARS),
})

/** Configuration with every default applied and every value validated. */
export interface ResolvedConfig {
  readonly baseUrl: string
  readonly tokenRef: CredentialRef | undefined
  readonly windowMinutes: number
  readonly timeoutMs: number
  readonly maxItems: number
  readonly maxResponseBytes: number
  readonly maxSummaryChars: number
}

/**
 * Normalize the change-service root URL.
 * @param value - configured root URL.
 * @returns the URL without a trailing slash.
 * @throws TypeError when the URL is not HTTP(S), embeds credentials, or carries a query or fragment.
 */
function normalizeBaseUrl(value: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch (error: unknown) {
    throw new TypeError(`sre-rca-changes: baseUrl is not a valid URL: ${JSON.stringify(value)}`, { cause: error })
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new TypeError(`sre-rca-changes: baseUrl must use http or https, got ${url.protocol}`)
  }
  if (url.username !== '' || url.password !== '') {
    throw new TypeError('sre-rca-changes: baseUrl must not embed a username or password; configure tokenEnv instead')
  }
  if (url.search !== '' || url.hash !== '') {
    throw new TypeError('sre-rca-changes: baseUrl must not carry a query or fragment')
  }
  const pathname = url.pathname.replace(/\/+$/, '')
  return `${url.origin}${pathname}`
}

/**
 * Require a positive safe integer.
 * @param field - configuration field name for the diagnostic.
 * @param value - candidate value.
 * @returns the value.
 * @throws TypeError when the value is not a positive safe integer.
 */
function positiveInteger(field: string, value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new TypeError(`sre-rca-changes: ${field} must be a positive safe integer, got ${String(value)}`)
  }
  return value
}

/**
 * Apply defaults and validate one plugin configuration.
 * @param config - configuration accepted from the Loader or a test.
 * @returns the resolved configuration.
 * @throws TypeError when a value is invalid.
 */
export function resolveConfig(config: Config): ResolvedConfig {
  const windowMinutes = positiveInteger('windowMinutes', config.windowMinutes ?? DEFAULT_WINDOW_MINUTES)
  if (windowMinutes > MAX_WINDOW_MINUTES) {
    throw new TypeError(`sre-rca-changes: windowMinutes must not exceed ${MAX_WINDOW_MINUTES}`)
  }
  const timeoutMs = positiveInteger('timeoutMs', config.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  if (timeoutMs > MAX_TIMER_DELAY_MS) {
    throw new TypeError(`sre-rca-changes: timeoutMs must not exceed ${MAX_TIMER_DELAY_MS}`)
  }
  return {
    baseUrl: normalizeBaseUrl(config.baseUrl),
    tokenRef: config.tokenEnv === undefined ? undefined : credentialRef(config.tokenEnv),
    windowMinutes,
    timeoutMs,
    maxItems: positiveInteger('maxItems', config.maxItems ?? DEFAULT_MAX_ITEMS),
    maxResponseBytes: positiveInteger('maxResponseBytes', config.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES),
    maxSummaryChars: positiveInteger('maxSummaryChars', config.maxSummaryChars ?? DEFAULT_MAX_SUMMARY_CHARS),
  }
}
