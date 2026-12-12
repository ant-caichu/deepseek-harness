import { describe, expect, it } from 'vitest'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import { MAX_WINDOW_MINUTES, resolveConfig } from '../src/config.ts'

const BASE = 'https://changes.example.com'

describe('resolveConfig', () => {
  it('applies the two-hour window and transport defaults', () => {
    const resolved = resolveConfig({ baseUrl: BASE })

    expect(resolved.baseUrl).toBe(BASE)
    expect(resolved.windowMinutes).toBe(120)
    expect(resolved.timeoutMs).toBe(5_000)
    expect(resolved.maxItems).toBe(50)
    expect(resolved.maxResponseBytes).toBe(1_000_000)
    expect(resolved.maxSummaryChars).toBe(4_000)
    expect(resolved.tokenRef).toBeUndefined()
  })

  it('normalizes a trailing slash', () => {
    expect(resolveConfig({ baseUrl: `${BASE}/` }).baseUrl).toBe(BASE)
  })

  it('keeps a deployment path prefix', () => {
    expect(resolveConfig({ baseUrl: `${BASE}/ops/` }).baseUrl).toBe(`${BASE}/ops`)
  })

  it('turns tokenEnv into a credential reference', () => {
    expect(resolveConfig({ baseUrl: BASE, tokenEnv: 'CHANGES_TOKEN' }).tokenRef)
      .toBe('CHANGES_TOKEN')
  })

  it('rejects a base URL that is not http or https', () => {
    expect(() => resolveConfig({ baseUrl: 'ftp://changes.example.com' })).toThrow(/http/)
  })

  it('rejects credentials embedded in the base URL', () => {
    expect(() => resolveConfig({ baseUrl: 'https://user:secret@changes.example.com' }))
      .toThrow(/username or password/)
  })

  it('rejects a non-integer or zero bound', () => {
    expect(() => resolveConfig({ baseUrl: BASE, windowMinutes: 0 })).toThrow(/windowMinutes/)
    expect(() => resolveConfig({ baseUrl: BASE, maxItems: 1.5 })).toThrow(/maxItems/)
    expect(() => resolveConfig({ baseUrl: BASE, timeoutMs: Number.NaN })).toThrow(/timeoutMs/)
  })

  it('rejects an unparseable base URL', () => {
    expect(() => resolveConfig({ baseUrl: 'not a url' })).toThrow(/valid URL/)
  })

  it('rejects a base URL carrying a query or fragment', () => {
    expect(() => resolveConfig({ baseUrl: `${BASE}/?env=prod` })).toThrow(/query or fragment/)
    expect(() => resolveConfig({ baseUrl: `${BASE}/#top` })).toThrow(/query or fragment/)
  })

  it('rejects a window beyond the Date range and a timeout beyond the timer limit', () => {
    expect(() => resolveConfig({ baseUrl: BASE, windowMinutes: MAX_WINDOW_MINUTES + 1 }))
      .toThrow(/windowMinutes/)
    expect(() => resolveConfig({ baseUrl: BASE, timeoutMs: MAX_TIMER_DELAY_MS + 1 }))
      .toThrow(/timeoutMs/)
  })
})
