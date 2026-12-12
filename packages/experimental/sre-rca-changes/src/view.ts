/**
 * Pure transformations over normalized change records.
 * @module @deepseek-ai/dsh-sre-rca-changes/view
 */

import type { ChangeRecord, ObjectChangeGroup } from './types.ts'

/**
 * Keep changes whose start falls inside the inclusive window.
 * @param changes - normalized records.
 * @param from - window start.
 * @param to - window end.
 * @returns records inside the window, in input order.
 */
export function filterWindow(
  changes: readonly ChangeRecord[],
  from: Date,
  to: Date,
): ChangeRecord[] {
  const fromMs = from.getTime()
  const toMs = to.getTime()
  return changes.filter((change) => {
    const startedAt = Date.parse(change.startedAt)
    return startedAt >= fromMs && startedAt <= toMs
  })
}

/**
 * Keep the last occurrence of each change id.
 * @param changes - normalized records.
 * @returns deduplicated records in first-seen order.
 */
export function dedupeById(changes: readonly ChangeRecord[]): ChangeRecord[] {
  const byId = new Map<string, ChangeRecord>()
  for (const change of changes) byId.set(change.id, change)
  return [...byId.values()]
}

/**
 * Sort changes newest first, breaking ties by id.
 * @param changes - normalized records.
 * @returns a sorted copy.
 */
export function sortByRecency(changes: readonly ChangeRecord[]): ChangeRecord[] {
  return [...changes].sort((left, right) => {
    const byTime = Date.parse(right.startedAt) - Date.parse(left.startedAt)
    return byTime === 0 ? left.id.localeCompare(right.id) : byTime
  })
}

/**
 * Cap the retained changes.
 * @param changes - normalized records.
 * @param maxItems - maximum retained records.
 * @returns the retained records and whether any were dropped.
 */
export function capChanges(
  changes: readonly ChangeRecord[],
  maxItems: number,
): { changes: ChangeRecord[]; truncated: boolean } {
  return {
    changes: changes.slice(0, maxItems),
    truncated: changes.length > maxItems,
  }
}

/** Mutable group used while building {@link ObjectChangeGroup}s. */
interface MutableGroup {
  readonly objectType: string
  readonly objectId?: string
  readonly objectName: string
  readonly changes: ChangeRecord[]
  newestStartedAt: number
}

/**
 * Group changes by object identity and order groups by their newest change.
 * @param changes - normalized records.
 * @returns groups with newest-first changes.
 */
export function groupByObject(changes: readonly ChangeRecord[]): ObjectChangeGroup[] {
  const groups = new Map<string, MutableGroup>()
  for (const change of changes) {
    const key = `${change.objectType}\u0000${change.objectId ?? ''}\u0000${change.objectName}`
    let group = groups.get(key)
    if (group === undefined) {
      group = {
        objectType: change.objectType,
        objectName: change.objectName,
        ...(change.objectId === undefined ? {} : { objectId: change.objectId }),
        changes: [],
        newestStartedAt: Date.parse(change.startedAt),
      }
      groups.set(key, group)
    }
    group.changes.push(change)
    group.newestStartedAt = Math.max(group.newestStartedAt, Date.parse(change.startedAt))
  }
  return [...groups.values()]
    .map(group => ({ ...group, changes: sortByRecency(group.changes) }))
    .sort((left, right) => {
      const byTime = right.newestStartedAt - left.newestStartedAt
      return byTime === 0 ? left.objectName.localeCompare(right.objectName) : byTime
    })
}

/**
 * Whether an object matches a case-insensitive partial query over its name or id.
 * @param group - object group.
 * @param query - model-supplied object query.
 * @returns whether the group matches.
 */
export function matchObject(group: ObjectChangeGroup, query: string): boolean {
  const normalized = query.trim().toLowerCase()
  if (normalized === '') return true
  return group.objectName.toLowerCase().includes(normalized)
    || (group.objectId?.toLowerCase().includes(normalized) ?? false)
}

/**
 * Find one change by id.
 * @param changes - normalized records.
 * @param id - change id.
 * @returns the matching change, if present.
 */
export function findById(changes: readonly ChangeRecord[], id: string): ChangeRecord | undefined {
  return changes.find(change => change.id === id)
}
