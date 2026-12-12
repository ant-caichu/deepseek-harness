import { describe, expect, it } from 'vitest'
import type { ChangeRecord } from '../src/types.ts'
import {
  capChanges,
  dedupeById,
  filterWindow,
  findById,
  groupByObject,
  matchObject,
  sortByRecency,
} from '../src/view.ts'

function change(id: string, startedAt: string, overrides: Partial<ChangeRecord> = {}): ChangeRecord {
  return {
    id,
    objectType: 'service',
    objectName: 'checkout-api',
    changeType: 'deploy',
    summary: `change ${id}`,
    startedAt,
    ...overrides,
  }
}

const EARLY = change('early', '2026-12-12T09:00:00.000Z')
const MIDDLE = change('middle', '2026-12-12T10:30:00.000Z')
const LATE = change('late', '2026-12-12T11:30:00.000Z')

describe('filterWindow', () => {
  it('keeps only changes inside the inclusive window', () => {
    const kept = filterWindow(
      [EARLY, MIDDLE, LATE],
      new Date('2026-12-12T10:00:00.000Z'),
      new Date('2026-12-12T11:30:00.000Z'),
    )

    expect(kept.map(item => item.id)).toEqual(['middle', 'late'])
  })
})

describe('dedupeById', () => {
  it('keeps the last occurrence of a repeated id', () => {
    const first = change('same', '2026-12-12T10:00:00.000Z', { summary: 'first' })
    const last = change('same', '2026-12-12T11:00:00.000Z', { summary: 'last' })

    expect(dedupeById([first, last])).toEqual([last])
  })
})

describe('sortByRecency', () => {
  it('sorts newest first and breaks ties by id', () => {
    const alpha = change('alpha', '2026-12-12T10:00:00.000Z')
    const beta = change('beta', '2026-12-12T10:00:00.000Z')

    expect(sortByRecency([EARLY, alpha, beta]).map(item => item.id))
      .toEqual(['alpha', 'beta', 'early'])
  })
})

describe('capChanges', () => {
  it('reports truncation only when a change is dropped', () => {
    expect(capChanges([EARLY, MIDDLE], 2)).toEqual({ changes: [EARLY, MIDDLE], truncated: false })
    expect(capChanges([EARLY, MIDDLE], 1)).toEqual({ changes: [EARLY], truncated: true })
  })
})

describe('groupByObject', () => {
  it('groups by type, id, and name, ordered by most recent change', () => {
    const checkout = change('checkout', '2026-12-12T11:00:00.000Z')
    const node = change('node', '2026-12-12T10:00:00.000Z', {
      objectType: 'host',
      objectId: 'node-17',
      objectName: 'node-17',
    })
    const checkoutOlder = change('checkout-old', '2026-12-12T09:30:00.000Z')

    const groups = groupByObject([node, checkoutOlder, checkout])

    expect(groups.map(group => group.objectName)).toEqual(['checkout-api', 'node-17'])
    expect(groups[0]?.changes.map(item => item.id)).toEqual(['checkout', 'checkout-old'])
  })

  it('keeps objects with the same name but different types separate', () => {
    const service = change('service', '2026-12-12T11:00:00.000Z')
    const host = change('host', '2026-12-12T10:00:00.000Z', { objectType: 'host' })

    expect(groupByObject([service, host])).toHaveLength(2)
  })
})

describe('matchObject', () => {
  const group = groupByObject([
    change('one', '2026-12-12T11:00:00.000Z', { objectId: 'CHK-1' }),
  ])[0]

  it('matches names and ids case-insensitively and partially', () => {
    expect(group).toBeDefined()
    expect(matchObject(group!, 'CHECK')).toBe(true)
    expect(matchObject(group!, 'chk-')).toBe(true)
    expect(matchObject(group!, '  checkout  ')).toBe(true)
    expect(matchObject(group!, 'payments')).toBe(false)
  })
})

describe('findById', () => {
  it('finds one change by id', () => {
    expect(findById([EARLY, LATE], 'late')).toEqual(LATE)
    expect(findById([EARLY], 'missing')).toBeUndefined()
  })
})

describe('group ordering ties', () => {
  it('orders objects with the same newest time by name', () => {
    const beta = change('beta', '2026-12-12T11:00:00.000Z', { objectName: 'beta' })
    const alpha = change('alpha', '2026-12-12T11:00:00.000Z', { objectName: 'alpha' })

    expect(groupByObject([beta, alpha]).map(group => group.objectName)).toEqual(['alpha', 'beta'])
  })
})

describe('matchObject edge cases', () => {
  it('treats an empty query as matching every object', () => {
    const group = groupByObject([change('one', '2026-12-12T11:00:00.000Z')])[0]

    expect(group).toBeDefined()
    expect(matchObject(group!, '   ')).toBe(true)
  })

  it('does not match a nameless object id when the object has none', () => {
    const group = groupByObject([change('one', '2026-12-12T11:00:00.000Z')])[0]

    expect(group).toBeDefined()
    expect(matchObject(group!, 'missing-id')).toBe(false)
  })
})
