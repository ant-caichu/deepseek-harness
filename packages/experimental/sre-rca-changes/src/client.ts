/**
 * HTTP access to the external change system.
 * @module @deepseek-ai/dsh-sre-rca-changes/client
 */

import { normalizeApiKey } from '@deepseek-ai/dsh-credentials'
import { deadline, timeoutOf } from '@deepseek-ai/dsh-timeout'
import { buildChangesUrl, parseChangesResponse } from './adapter.ts'
import type { ResolvedConfig } from './config.ts'
import { RECENT_CHANGES_CODES, RecentChangesError } from './error.ts'
import type { ChangeSnapshot } from './types.ts'
import { capChanges, dedupeById, filterWindow, sortByRecency } from './view.ts'

/** The subset of `fetch` this client uses. */
export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

/** Injected dependencies and deterministic clock. */
export interface RecentChangesClientDeps {
  /** Fetch implementation; defaults to the process-wide `fetch`. */
  fetch?: FetchLike
  /** Resolve the configured credential once per request. */
  resolveToken?: () => Promise<string | undefined>
  /** Clock used for the request window and `fetchedAt`; defaults to `new Date()`. */
  now?: () => Date
}

/**
 * Read one bounded body, rejecting a body that exceeds the configured cap.
 * @param response - successful response.
 * @param requestSignal - fused caller and timeout signal.
 * @param callerSignal - caller cancellation signal.
 * @param maxBytes - response-body byte cap.
 * @returns the complete body bytes.
 * @throws RecentChangesError when the body exceeds the cap or cannot be read.
 */
async function readCapped(
  response: Response,
  requestSignal: AbortSignal,
  callerSignal: AbortSignal,
  maxBytes: number,
): Promise<Uint8Array> {
  const declared = response.headers.get('content-length')
  if (declared !== null) {
    const length = Number(declared)
    if (Number.isFinite(length) && length > maxBytes) {
      await response.body?.cancel()
      throw new RecentChangesError(
        `sre-rca-changes: the change service response exceeded ${maxBytes} bytes`,
        RECENT_CHANGES_CODES.RESPONSE_TOO_LARGE,
      )
    }
  }
  if (response.body === null) return new Uint8Array(0)

  const reader = response.body.getReader() as ReadableStreamDefaultReader<Uint8Array>
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (total + value.byteLength > maxBytes) {
        await reader.cancel()
        throw new RecentChangesError(
          `sre-rca-changes: the change service response exceeded ${maxBytes} bytes`,
          RECENT_CHANGES_CODES.RESPONSE_TOO_LARGE,
        )
      }
      chunks.push(value)
      total += value.byteLength
    }
  } catch (error: unknown) {
    if (error instanceof RecentChangesError) throw error
    if (timeoutOf(requestSignal, RECENT_CHANGES_CODES.TIMEOUT) !== undefined) {
      throw new RecentChangesError(
        'sre-rca-changes: the change service did not respond in time',
        RECENT_CHANGES_CODES.TIMEOUT,
        { cause: error },
      )
    }
    if (callerSignal.aborted) throw error
    throw new RecentChangesError(
      'sre-rca-changes: the change service could not be reached',
      RECENT_CHANGES_CODES.NETWORK_ERROR,
      { cause: error },
    )
  }

  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

/**
 * Read cancellation state without narrowing the signal for the rest of the operation.
 * @param signal - caller or request signal.
 * @returns whether the signal is aborted.
 */
function isAborted(signal: AbortSignal): boolean {
  return signal.aborted
}

/** Reads recent changes from the external change system. */
export class RecentChangesClient {
  readonly #config: ResolvedConfig
  readonly #deps: RecentChangesClientDeps

  /**
   * @param config - resolved deployment configuration.
   * @param deps - fetch, credential, and clock injection.
   */
  constructor(config: ResolvedConfig, deps: RecentChangesClientDeps = {}) {
    this.#config = config
    this.#deps = deps
  }

  /**
   * Resolve the configured credential.
   * @returns the token, or undefined when the deployment configures no authentication.
   * @throws RecentChangesError when a configured reference has no value or the store fails.
   */
  async #token(): Promise<string | undefined> {
    if (this.#config.tokenRef === undefined) return undefined
    try {
      const token = await this.#deps.resolveToken?.()
      if (token === undefined) {
        throw new RecentChangesError(
          'sre-rca-changes: no credential is configured',
          RECENT_CHANGES_CODES.CREDENTIAL_MISSING,
        )
      }
      const normalized = normalizeApiKey(token)
      if (!normalized.ok) {
        throw new RecentChangesError(
          'sre-rca-changes: the configured credential is not usable',
          RECENT_CHANGES_CODES.CREDENTIAL_UNAVAILABLE,
        )
      }
      return normalized.value
    } catch (error: unknown) {
      if (error instanceof RecentChangesError) throw error
      throw new RecentChangesError(
        'sre-rca-changes: the configured credential is unavailable',
        RECENT_CHANGES_CODES.CREDENTIAL_UNAVAILABLE,
        { cause: error },
      )
    }
  }

  /**
   * Fetch, normalize, and window one change snapshot.
   * @param input - requested window and caller cancellation.
   * @returns the normalized snapshot.
   * @throws RecentChangesError for credential, transport, and response failures.
   */
  async fetchChanges(input: { windowMinutes: number; signal: AbortSignal }): Promise<ChangeSnapshot> {
    const { windowMinutes, signal } = input
    /* v8 ignore next -- AbortSignal.reason is always set; the fallback guards a non-standard signal */
    if (signal.aborted) throw signal.reason ?? new Error('aborted')
    const token = await this.#token()
    const now = this.#deps.now?.() ?? new Date()
    const url = buildChangesUrl(this.#config.baseUrl)
    const headers: Record<string, string> = {
      accept: 'application/json',
      'user-agent': 'deepseek-harness',
    }
    if (token !== undefined) headers['API-KEY'] = token

    using requestDeadline = deadline(signal, this.#config.timeoutMs, RECENT_CHANGES_CODES.TIMEOUT)
    let response: Response
    try {
      response = await (this.#deps.fetch ?? fetch)(url, {
        method: 'GET',
        redirect: 'error',
        headers,
        signal: requestDeadline.signal,
      })
    } catch (error: unknown) {
      if (timeoutOf(requestDeadline.signal, RECENT_CHANGES_CODES.TIMEOUT) !== undefined) {
        throw new RecentChangesError(
          `sre-rca-changes: the change service did not respond within ${this.#config.timeoutMs} ms`,
          RECENT_CHANGES_CODES.TIMEOUT,
          { cause: error },
        )
      }
      if (isAborted(signal)) throw error
      throw new RecentChangesError(
        'sre-rca-changes: the change service could not be reached',
        RECENT_CHANGES_CODES.NETWORK_ERROR,
        { cause: error },
      )
    }

    if (!response.ok) {
      await response.body?.cancel()
      if (response.status === 401 || response.status === 403) {
        throw new RecentChangesError(
          'sre-rca-changes: the change service rejected the configured credential',
          RECENT_CHANGES_CODES.UNAUTHORIZED,
        )
      }
      throw new RecentChangesError(
        `sre-rca-changes: the change service returned HTTP ${response.status}`,
        RECENT_CHANGES_CODES.HTTP_ERROR,
      )
    }

    const bytes = await readCapped(response, requestDeadline.signal, signal, this.#config.maxResponseBytes)
    let text: string
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch (error: unknown) {
      throw new RecentChangesError(
        'sre-rca-changes: the change service returned an unreadable response',
        RECENT_CHANGES_CODES.INVALID_RESPONSE,
        { cause: error },
      )
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch (error: unknown) {
      throw new RecentChangesError(
        'sre-rca-changes: the change service returned an unreadable response',
        RECENT_CHANGES_CODES.INVALID_RESPONSE,
        { cause: error },
      )
    }

    const records = parseChangesResponse(parsed)
    const from = new Date(now.getTime() - windowMinutes * 60_000)
    const capped = capChanges(
      sortByRecency(dedupeById(filterWindow(records, from, now))),
      this.#config.maxItems,
    )
    return {
      fetchedAt: now.toISOString(),
      windowMinutes,
      changes: capped.changes,
      truncated: capped.truncated,
    }
  }
}
