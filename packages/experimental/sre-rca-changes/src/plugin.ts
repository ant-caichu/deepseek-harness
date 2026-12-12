/**
 * Plugin assembly: task-start injection, the per-turn snapshot cache, and the
 * drill-down tool.
 * @module @deepseek-ai/dsh-sre-rca-changes/plugin
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ResolvedConfig } from './config.ts'
import { RecentChangesClient } from './client.ts'
import type { RecentChangesClientDeps } from './client.ts'
import { RecentChangesError } from './error.ts'
import { renderFailureNotice, renderFailureSummary, renderInjection } from './render.ts'
import { createRecentChangesTool } from './tool.ts'
import type { RecentChangesSource } from './tool.ts'
import type { ChangeSnapshot } from './types.ts'

/**
 * Read cancellation state without narrowing the signal for the rest of the turn.
 * @param signal - caller signal.
 * @returns whether the signal is aborted.
 */
function isAborted(signal: AbortSignal): boolean {
  return signal.aborted
}

/** Snapshot cache entry for one Agent turn. */
interface TurnEntry {
  readonly turn: number
  readonly windowMinutes: number
  readonly snapshot: ChangeSnapshot
}

/**
 * Mount the task-start summary, the per-turn cache, and the `sre_rca_changes` tool.
 * @param ctx - plugin context; every registration is disposed with it.
 * @param config - resolved deployment configuration.
 * @param deps - fetch, credential, and clock injection for tests and alternate hosts.
 */
export function install(ctx: Context, config: ResolvedConfig, deps: RecentChangesClientDeps = {}): void {
  const client = new RecentChangesClient(config, deps)
  const snapshots = new WeakMap<Agent, TurnEntry>()

  const source: RecentChangesSource = {
    async changes({ agent, windowMinutes, signal }) {
      if (agent === undefined) return client.fetchChanges({ windowMinutes, signal })
      const turn = ctx.agents.turnBoundaryOf(agent.session).lastTurn
      const cached = snapshots.get(agent)
      if (cached !== undefined && cached.turn === turn && cached.windowMinutes >= windowMinutes) {
        return cached.snapshot
      }

      const snapshot = await client.fetchChanges({ windowMinutes, signal })
      snapshots.set(agent, { turn, windowMinutes, snapshot })
      return snapshot
    },
  }

  ctx.effect(
    () => ctx.tools.register(createRecentChangesTool({ config, source })),
    'sre-rca-changes: tool',
  )

  ctx.on('agent/pre-step', async ({ agent, turn, step, signal }, next) => {
    const decision = await next()
    if (decision.kind === 'reject' || signal.aborted) return decision
    if (step !== 1 || decision.messages.length === 0) return decision

    try {
      const snapshot = await client.fetchChanges({ windowMinutes: config.windowMinutes, signal })
      snapshots.set(agent, { turn, windowMinutes: config.windowMinutes, snapshot })
      const text = renderInjection(snapshot, config.maxSummaryChars)
      return {
        ...decision,
        messages: [
          ...decision.messages,
          createUserMessage({
            content: [{ type: 'text', text: `<system-reminder>\n${text}\n</system-reminder>` }],
            source: {
              kind: 'sre-rca-changes',
              form: 'snapshot',
              sections: [{ name: 'sre-rca-changes', text }],
            },
          }),
        ],
      }
    } catch (error: unknown) {
      if (isAborted(signal)) return decision
      /* v8 ignore next -- every client failure is a RecentChangesError; this preserves unexpected programming errors */
      if (!(error instanceof RecentChangesError)) throw error
      ctx.logger.warn('recent changes unavailable (%s): %s', error.code, error.message)
      const text = renderFailureNotice(error, config)
      return {
        ...decision,
        messages: [
          ...decision.messages,
          createUserMessage({
            content: [{ type: 'text', text: `<system-reminder>\n${text}\n</system-reminder>` }],
            source: {
              kind: 'sre-rca-changes',
              form: 'notice',
              summary: renderFailureSummary(error, config),
            },
          }),
        ],
      }
    }
  }, { prepend: true })
}
