/**
 * Recent change activity for operational objects: a task-start summary and a
 * drill-down tool.
 * @module @deepseek-ai/dsh-sre-rca-changes
 */

import type { Context } from '@deepseek-ai/cordis'
import { resolveCredentialRef } from '@deepseek-ai/dsh-credentials'
import type { ContextFormed } from '@deepseek-ai/dsh-llm'
declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'sre-rca-changes': { kind: 'sre-rca-changes' } & ContextFormed
  }
}

import { Config, resolveConfig } from './config.ts'
import { install } from './plugin.ts'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'sre-rca-changes'

/** Services this plugin reads. */
export const inject = ['agents', 'tools']

export { Config }
export type { Config as ConfigShape } from './config.ts'

/**
 * Mount the task-start summary and the `sre_rca_changes` tool.
 * @param ctx - plugin context; every registration is disposed with it.
 * @param config - deployment configuration accepted by the Loader.
 * @returns when the plugin is ready.
 */
export function apply(ctx: Context, config: Config): void {
  const resolved = resolveConfig(config)
  const tokenRef = resolved.tokenRef
  install(ctx, resolved, tokenRef === undefined
    ? {}
    : { resolveToken: () => resolveCredentialRef(ctx, tokenRef) })
}
