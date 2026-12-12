/**
 * The `sre_rca_changes` drill-down tool.
 * @module @deepseek-ai/dsh-sre-rca-changes/tool
 */

import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { ResolvedConfig } from './config.ts'
import { renderToolResult } from './render.ts'
import type { ToolChange, ToolObjectGroup } from './render.ts'
import type { ChangeRecord, ChangeSnapshot, ObjectChangeGroup } from './types.ts'
import { filterWindow, findById, groupByObject, matchObject } from './view.ts'

/** Model-facing tool name. */
export const RECENT_CHANGES_TOOL_NAME = 'sre_rca_changes'

/** Supplies change snapshots to the tool. */
export interface RecentChangesSource {
  /**
   * Read one change snapshot.
   * @param input - requested window, calling agent, and cancellation.
   * @returns the normalized snapshot.
   */
  changes(input: { agent?: Agent; windowMinutes: number; signal: AbortSignal }): Promise<ChangeSnapshot>
}

/** Dependencies for the tool definition. */
export interface RecentChangesToolOptions {
  /** Resolved deployment configuration. */
  readonly config: ResolvedConfig
  /** Snapshot source, usually the per-turn cache plus the HTTP client. */
  readonly source: RecentChangesSource
}

/**
 * Project a normalized change onto the tool's lean output value.
 * @param change - normalized change.
 * @returns the tool change.
 */
function toToolChange(change: ChangeRecord): ToolChange {
  return {
    id: change.id,
    changeType: change.changeType,
    summary: change.summary,
    startedAt: change.startedAt,
    ...(change.status === undefined ? {} : { status: change.status }),
    ...(change.operator === undefined ? {} : { operator: change.operator }),
    ...(change.url === undefined ? {} : { url: change.url }),
  }
}

/**
 * Project one object group onto the tool's lean output value.
 * @param group - normalized group.
 * @param changes - retained normalized changes.
 * @returns the tool object group.
 */
function toToolGroup(group: ObjectChangeGroup, changes: readonly ChangeRecord[]): ToolObjectGroup {
  return {
    objectType: group.objectType,
    ...(group.objectId === undefined ? {} : { objectId: group.objectId }),
    objectName: group.objectName,
    changes: changes.map(toToolChange),
  }
}

/**
 * Cap changes across object groups while preserving grouping.
 * @param groups - selected groups.
 * @param limit - maximum changes across all groups.
 * @returns the capped groups and whether any change was dropped.
 */
function capGroups(
  groups: readonly ObjectChangeGroup[],
  limit: number,
): { objects: ToolObjectGroup[]; truncated: boolean } {
  const objects: ToolObjectGroup[] = []
  let remaining = limit
  let truncated = false
  for (const group of groups) {
    if (remaining <= 0) {
      truncated = true
      break
    }
    const changes = group.changes.slice(0, remaining)
    if (changes.length < group.changes.length) truncated = true
    objects.push(toToolGroup(group, changes))
    remaining -= changes.length
  }
  return { objects, truncated }
}

/**
 * Build the `sre_rca_changes` tool definition.
 * @param options - resolved config and snapshot source.
 * @returns the model-facing tool definition.
 */
export function createRecentChangesTool(options: RecentChangesToolOptions): ToolDefinition {
  const { config, source } = options
  return defineTool({
    name: RECENT_CHANGES_TOOL_NAME,
    environment: 'independent',
    description: 'List recent changes to services, hosts, and other operational objects so a fault can be checked '
      + 'against change activity. Use it when diagnosing an incident: first see whether the failing object is among '
      + `objects changed in the last ${config.windowMinutes} minutes, then read the matching changes. Without object, `
      + 'it returns every changed object in the window, most recent first. Pass object to narrow by name or id, or '
      + 'change_id to read one change.',
    parameters: {
      object: {
        type: 'string',
        description: 'Service, host, or other object name or id to match. Matching is case-insensitive and partial. '
          + 'Omit to list every changed object.',
      },
      change_id: {
        type: 'string',
        description: 'Return only the change with this id. Do not combine with object.',
      },
      window_minutes: {
        type: 'integer',
        description: 'How far back to look, in minutes. Defaults to the configured window and cannot exceed it.',
      },
      limit: {
        type: 'integer',
        description: 'Maximum changes to return. Defaults to the configured limit.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          windowMinutes: { type: 'integer', required: true },
          fetchedAt: { type: 'string', required: true },
          truncated: { type: 'boolean', required: true },
          snapshotTruncated: { type: 'boolean', required: true },
          objects: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                objectType: { type: 'string', required: true },
                objectId: { type: 'string' },
                objectName: { type: 'string', required: true },
                changes: {
                  type: 'array',
                  required: true,
                  items: {
                    type: 'object',
                    additionalProperties: false,
                    properties: {
                      id: { type: 'string', required: true },
                      changeType: { type: 'string', required: true },
                      summary: { type: 'string', required: true },
                      startedAt: { type: 'string', required: true },
                      status: { type: 'string' },
                      operator: { type: 'string' },
                      url: { type: 'string' },
                    },
                  },
                },
              },
            },
          },
        },
      },
      render: (args, value) => [{ type: 'text', text: renderToolResult(value, args.object, args.change_id) }],
    },
    presentCall: args => ({
      card: 'generic',
      title: args.object === undefined ? 'Check SRE RCA changes' : `Check SRE RCA changes for ${args.object}`,
      kind: 'search',
      rawInput: args.object,
    }),
    async execute(args, exec) {
      const windowMinutes = args.window_minutes ?? config.windowMinutes
      if (!Number.isSafeInteger(windowMinutes) || windowMinutes < 1 || windowMinutes > config.windowMinutes) {
        throw new ToolArgsError([
          `window_minutes must be an integer between 1 and ${config.windowMinutes}`,
        ])
      }
      const limit = args.limit ?? config.maxItems
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > config.maxItems) {
        throw new ToolArgsError([`limit must be an integer between 1 and ${config.maxItems}`])
      }
      const objectQuery = args.object
      const changeId = args.change_id
      if (objectQuery !== undefined && changeId !== undefined) {
        throw new ToolArgsError(['object and change_id are mutually exclusive'])
      }

      const snapshot = await source.changes({
        ...(exec.agent === undefined ? {} : { agent: exec.agent }),
        windowMinutes,
        signal: exec.signal,
      })
      const windowed = windowMinutes === snapshot.windowMinutes
        ? snapshot.changes
        : filterWindow(
          snapshot.changes,
          new Date(Date.parse(snapshot.fetchedAt) - windowMinutes * 60_000),
          new Date(snapshot.fetchedAt),
        )
      const groups = groupByObject(windowed)
      let selected: ObjectChangeGroup[]
      if (changeId !== undefined) {
        const change = findById(windowed, changeId)
        const group = change === undefined
          ? undefined
          : groups.find(candidate => candidate.changes.some(item => item.id === change.id))
        selected = change === undefined || group === undefined
          ? []
          : [{ ...group, changes: [change] }]
      } else if (objectQuery !== undefined) {
        selected = groups.filter(group => matchObject(group, objectQuery))
      } else {
        selected = groups
      }
      const capped = capGroups(selected, limit)
      return {
        windowMinutes,
        fetchedAt: snapshot.fetchedAt,
        truncated: capped.truncated,
        snapshotTruncated: snapshot.truncated,
        objects: capped.objects,
      }
    },
  })
}
