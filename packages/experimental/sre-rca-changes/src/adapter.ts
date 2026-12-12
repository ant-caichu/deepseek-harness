/**
 * The only module that knows the external change-system wire format.
 * @module @deepseek-ai/dsh-sre-rca-changes/adapter
 */

import { z } from 'zod'
import { RECENT_CHANGES_CODES, RecentChangesError } from './error.ts'
import type { ChangeRecord } from './types.ts'

/** Change-service endpoint appended to the configured base URL. */
const CHANGES_PATH = '/api/v1/changes'

/** Maximum retained code points for short identifiers and labels. */
const SHORT_TEXT_LIMIT = 256

/** Maximum retained code points for one change summary. */
const SUMMARY_LIMIT = 500

/** Maximum retained characters for one change URL. */
const URL_LIMIT = 2_048

const changeSchema = z.object({
  id: z.union([z.string(), z.number()]),
  objectType: z.string(),
  objectId: z.union([z.string(), z.number()]).optional(),
  objectName: z.string(),
  changeType: z.string(),
  summary: z.string(),
  startedAt: z.string(),
  status: z.string().optional(),
  operator: z.string().optional(),
  url: z.string().optional(),
})

const responseSchema = z.object({ changes: z.array(changeSchema) })

/** One parsed wire change. */
type WireChange = z.infer<typeof changeSchema>

/**
 * Build the changes URL. The service exposes one endpoint and does not accept a
 * window or pagination; the client filters the returned records by time.
 * @param baseUrl - normalized service root, possibly with a path prefix.
 * @returns the absolute request URL.
 */
export function buildChangesUrl(baseUrl: string): string {
  return `${baseUrl}${CHANGES_PATH}`
}

/**
 * Remove control characters, collapse whitespace, neutralize frame delimiters,
 * and cap the retained code points.
 * @param value - untrusted external text.
 * @param limit - maximum retained code points.
 * @returns sanitized single-line text.
 */
function normalizeText(value: string, limit: number): string {
  const collapsed = value
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const escaped = collapsed.replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  return Array.from(escaped).slice(0, limit).join('')
}

/**
 * Accept an HTTP(S) URL without embedded credentials, capped in length.
 * @param value - untrusted external URL.
 * @returns the URL, or undefined when it must not be surfaced.
 */
function normalizeUrl(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  let url: URL
  try {
    url = new URL(value)
  } catch (_invalidUrl) {
    return undefined
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
  if (url.username !== '' || url.password !== '') return undefined
  const text = url.toString()
  return text.length > URL_LIMIT ? undefined : text
}

/**
 * Normalize one wire record, rejecting an unparseable timestamp.
 * @param raw - validated wire record.
 * @returns the domain record.
 * @throws RecentChangesError when a required text field is empty or the timestamp is invalid.
 */
function toChangeRecord(raw: WireChange): ChangeRecord {
  const id = normalizeText(String(raw.id), SHORT_TEXT_LIMIT)
  const objectType = normalizeText(raw.objectType, SHORT_TEXT_LIMIT)
  const objectName = normalizeText(raw.objectName, SHORT_TEXT_LIMIT)
  const changeType = normalizeText(raw.changeType, SHORT_TEXT_LIMIT)
  const summary = normalizeText(raw.summary, SUMMARY_LIMIT)
  if (id === '' || objectType === '' || objectName === '' || changeType === '' || summary === '') {
    throw new RecentChangesError(
      'sre-rca-changes: change response contains an empty required field',
      RECENT_CHANGES_CODES.INVALID_RESPONSE,
    )
  }
  const startedAtMs = Date.parse(raw.startedAt)
  if (!Number.isFinite(startedAtMs)) {
    throw new RecentChangesError(
      'sre-rca-changes: change response contains an invalid startedAt',
      RECENT_CHANGES_CODES.INVALID_RESPONSE,
    )
  }
  const objectId = raw.objectId === undefined
    ? undefined
    : normalizeText(String(raw.objectId), SHORT_TEXT_LIMIT)
  const url = normalizeUrl(raw.url)
  return {
    id,
    objectType,
    objectName,
    changeType,
    summary,
    startedAt: new Date(startedAtMs).toISOString(),
    ...(objectId === undefined ? {} : { objectId }),
    ...(raw.status === undefined ? {} : { status: normalizeText(raw.status, SHORT_TEXT_LIMIT) }),
    ...(raw.operator === undefined ? {} : { operator: normalizeText(raw.operator, SHORT_TEXT_LIMIT) }),
    ...(url === undefined ? {} : { url }),
  }
}

/**
 * Validate and normalize a raw change-system response.
 * @param input - untrusted JSON value.
 * @returns normalized records in wire order.
 * @throws RecentChangesError when the response does not match the wire contract.
 */
export function parseChangesResponse(input: unknown): ChangeRecord[] {
  const parsed = responseSchema.safeParse(input)
  if (!parsed.success) {
    /* v8 ignore next -- a failed zod parse always reports at least one issue */
    const path = parsed.error.issues[0]?.path.join('.') ?? 'response'
    throw new RecentChangesError(
      `sre-rca-changes: change response is invalid at ${path}`,
      RECENT_CHANGES_CODES.INVALID_RESPONSE,
      { cause: parsed.error },
    )
  }
  return parsed.data.changes.map(toChangeRecord)
}
