import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage, LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { FetchLike } from '../src/client.ts'
import { resolveConfig } from '../src/config.ts'
import { install } from '../src/plugin.ts'

const NOW = new Date('2026-12-12T12:00:00.000Z')
const CHANGES = [{
  id: 'chg-123',
  objectType: 'service',
  objectId: 'checkout-api',
  objectName: 'checkout-api',
  changeType: 'deploy v2.14.0',
  summary: 'deploy v2.14.0',
  startedAt: '2026-12-12T11:00:00Z',
  status: 'in progress',
}]

class ScriptedAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []

  constructor(private readonly script: StreamChunk[][]) {
    super()
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    const chunks = this.script.shift()
    if (chunks === undefined) throw new Error('ScriptedAdapter: script exhausted')
    for (const chunk of chunks) yield chunk
  }
}

function textResponse(text: string): StreamChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

function toolCallResponse(): StreamChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    {
      type: 'block-end',
      index: 0,
      block: {
        type: 'tool-call',
        id: brandString<ToolCallId>('changes-1'),
        name: 'sre_rca_changes',
        arguments: '{}',
      },
    },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ]
}

function requestText(request: GenerateOptions): string {
  return request.messages
    .flatMap(message => message.content)
    .filter(block => block.type === 'text')
    .map(block => block.text)
    .join('\n')
}

describe('sre-rca-changes in a real agent loop', () => {
  it('injects the summary into the first model request and serves the tool from the same turn', async () => {
    const fetch: FetchLike = async () => new Response(JSON.stringify({ changes: CHANGES }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
    const adapter = new ScriptedAdapter([toolCallResponse(), textResponse('done')])
    const ctx = new Context()
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(AgentLoop, { agents: [] })
    ctx.llm.registerAdapter(['mock'], adapter)
    install(ctx, resolveConfig({ baseUrl: 'https://changes.example.com' }), {
      fetch,
      now: () => NOW,
    })
    const agent = await ctx.agentLoop.create(brandString<SessionId>('loop'), {
      provider: 'mock',
      model: 'mock',
    })

    agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'diagnose checkout-api' }],
      source: { kind: 'user' },
    }))
    await agent.whenIdle()

    expect(adapter.requests).toHaveLength(2)
    expect(requestText(adapter.requests[0]!)).toContain('Recent change activity in the last 120 minutes')
    expect(requestText(adapter.requests[0]!)).toContain('When diagnosing a fault')
    const sources = agent.session.snapshotEvents().flatMap((event) => {
      if (event.type !== 'user/message' || event.data.source.kind !== 'sre-rca-changes') return []
      return [event.data.source]
    })
    expect(sources).toHaveLength(1)
    expect(sources[0]).toMatchObject({ kind: 'sre-rca-changes', form: 'snapshot' })
    const toolResults = agent.session.snapshotEvents().filter(event => event.type === 'tool/result')
    expect(toolResults).toHaveLength(1)
    const result = toolResults[0]
    if (result?.type !== 'tool/result') throw new Error('missing tool result')
    expect(result.data.message.isError).toBe(false)
    await ctx.fiber.dispose()
  })
})
