import { describe, expect, it } from 'vitest'
import * as recentChanges from '@deepseek-ai/dsh-sre-rca-changes'

describe('sre-rca-changes plugin exports', () => {
  it('exports the loader metadata of a function plugin', () => {
    expect(recentChanges.name).toBe('sre-rca-changes')
    expect(recentChanges.inject).toEqual(['agents', 'tools'])
    expect(typeof recentChanges.apply).toBe('function')
    expect(recentChanges.Config).toBeDefined()
  })
})
