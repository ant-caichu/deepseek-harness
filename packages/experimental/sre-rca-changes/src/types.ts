/**
 * Domain types shared by the sre-rca-changes adapter, client, view, and tool.
 * @module @deepseek-ai/dsh-sre-rca-changes/types
 */

/** One change to one operational object, normalized from the external system. */
export interface ChangeRecord {
  /** Stable change id from the change system. */
  readonly id: string
  /** Object class, such as `service` or `host`. */
  readonly objectType: string
  /** Stable object id when the system supplies one. */
  readonly objectId?: string
  /** Human-facing object name. */
  readonly objectName: string
  /** Change class, such as `deploy` or `config`. */
  readonly changeType: string
  /** One-line change description. */
  readonly summary: string
  /** ISO 8601 start time. */
  readonly startedAt: string
  /** Change-system status, such as `in progress` or `completed`. */
  readonly status?: string
  /** Operator recorded by the change system. */
  readonly operator?: string
  /** Link to the change when the system supplies an HTTP(S) URL. */
  readonly url?: string
}

/** One normalized snapshot of change activity. */
export interface ChangeSnapshot {
  /** ISO 8601 time the response was received. */
  readonly fetchedAt: string
  /** Lookback window used for this snapshot. */
  readonly windowMinutes: number
  /** Window-filtered, deduplicated, descending changes. */
  readonly changes: readonly ChangeRecord[]
  /** Whether the item cap dropped changes. */
  readonly truncated: boolean
}

/** Changes grouped under one operational object. */
export interface ObjectChangeGroup {
  /** Object class. */
  readonly objectType: string
  /** Stable object id when supplied. */
  readonly objectId?: string
  /** Human-facing object name. */
  readonly objectName: string
  /** Changes for this object, most recent first. */
  readonly changes: readonly ChangeRecord[]
}
