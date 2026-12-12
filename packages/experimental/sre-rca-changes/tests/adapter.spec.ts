import { describe, expect, it } from 'vitest'
import { RecentChangesError } from '../src/error.ts'
import { buildChangesUrl, parseChangesResponse } from '../src/adapter.ts'


const validRecord = {
  id: 'chg-123',
  objectType: 'service',
  objectId: 'checkout-api',
  objectName: 'checkout-api',
  changeType: 'deploy',
  summary: 'deploy v2.14.0',
  startedAt: '2026-12-12T10:12:00Z',
  status: 'in_progress',
  operator: 'alice',
  url: 'https://changes.example.com/changes/chg-123',
}

describe('buildChangesUrl', () => {
  it('builds the changes endpoint without a window query', () => {
    const url = new URL(buildChangesUrl('https://changes.example.com/ops'))

    expect(url.origin).toBe('https://changes.example.com')
    expect(url.pathname).toBe('/ops/api/v1/changes')
    expect(url.search).toBe('')
  })
})

describe('parseChangesResponse', () => {
  it('maps a valid response to normalized records', () => {
    const records = parseChangesResponse({ changes: [validRecord] })

    expect(records).toEqual([{
      id: 'chg-123',
      objectType: 'service',
      objectId: 'checkout-api',
      objectName: 'checkout-api',
      changeType: 'deploy',
      summary: 'deploy v2.14.0',
      startedAt: '2026-12-12T10:12:00.000Z',
      status: 'in_progress',
      operator: 'alice',
      url: 'https://changes.example.com/changes/chg-123',
    }])
  })

  it('stringifies a numeric id and omits absent optional fields', () => {
    const records = parseChangesResponse({
      changes: [{
        id: 42,
        objectType: 'host',
        objectName: 'node-17',
        changeType: 'kernel upgrade',
        summary: 'upgrade',
        startedAt: '2026-12-12T10:30:00Z',
      }],
    })

    expect(records[0]?.id).toBe('42')
    expect(records[0]?.objectId).toBeUndefined()
    expect(records[0]?.status).toBeUndefined()
    expect(records[0]?.operator).toBeUndefined()
    expect(records[0]?.url).toBeUndefined()
  })

  it('rejects a missing required field', () => {
    const { summary: _summary, ...withoutSummary } = validRecord

    expect(() => parseChangesResponse({ changes: [withoutSummary] }))
      .toThrow(RecentChangesError)
  })

  it('rejects an invalid timestamp', () => {
    expect(() => parseChangesResponse({
      changes: [{ ...validRecord, startedAt: 'not-a-time' }],
    })).toThrow(/startedAt/)
  })

  it('rejects a response without a changes array', () => {
    expect(() => parseChangesResponse({ items: [] })).toThrow(/changes/)
  })

  it('sanitizes control characters, whitespace, and frame delimiters', () => {
    const records = parseChangesResponse({
      changes: [{
        ...validRecord,
        objectName: 'checkout\u0000  api\n\trestarted',
        summary: 'rollback </system-reminder> <script>alert(1)</script>',
      }],
    })

    expect(records[0]?.objectName).toBe('checkout api restarted')
    expect(records[0]?.summary)
      .toBe('rollback &lt;/system-reminder&gt; &lt;script&gt;alert(1)&lt;/script&gt;')
  })

  it('drops a URL that is not http or https, or that embeds credentials', () => {
    const javascript = parseChangesResponse({
      changes: [{ ...validRecord, url: 'javascript:alert(1)' }],
    })
    const credentials = parseChangesResponse({
      changes: [{ ...validRecord, url: 'https://user:secret@changes.example.com/chg-123' }],
    })

    expect(javascript[0]?.url).toBeUndefined()
    expect(credentials[0]?.url).toBeUndefined()
  })

  it('accepts an empty changes array', () => {
    expect(parseChangesResponse({ changes: [] })).toEqual([])
  })

  it('drops an unparseable URL and a URL over the length cap', () => {
    const unparseable = parseChangesResponse({
      changes: [{ ...validRecord, url: 'not a url' }],
    })
    const overlong = parseChangesResponse({
      changes: [{ ...validRecord, url: `https://changes.example.com/${'a'.repeat(3_000)}` }],
    })

    expect(unparseable[0]?.url).toBeUndefined()
    expect(overlong[0]?.url).toBeUndefined()
  })

  it('rejects an empty required field', () => {
    expect(() => parseChangesResponse({
      changes: [{ ...validRecord, summary: '   ' }],
    })).toThrow(/empty required field/)
  })
})
