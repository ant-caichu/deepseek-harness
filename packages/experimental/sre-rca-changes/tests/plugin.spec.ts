import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { agentEvents, AgentRegistry } from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import {
  createUnpublishedSession,
  MemorySessionDataService,
  unsupportedInbox,
  unsupportedModel,
} from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { credentialRef, resolveCredentialRef } from '@deepseek-ai/dsh-credentials'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { Session } from '@deepseek-ai/dsh-session-store'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import * as RecentChanges from '@deepseek-ai/dsh-sre-rca-changes'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { resolveConfig } from '../src/config.ts'
import type { FetchLike } from '../src/client.ts'
import { install } from '../src/plugin.ts'

const NOW = new Date('2026-12-12T12:00:00.000Z')
const SIGNAL = new AbortController().signal

const CHANGES = [
  {
    id: 'chg-123',
    objectType: 'service',
    objectId: 'checkout-api',
    objectName: 'checkout-api',
    changeType: 'deploy v2.14.0',
    summary: 'deploy v2.14.0',
    startedAt: '2026-12-12T11:00:00Z',
    status: 'in progress',
  },
  {
    id: 'chg-125',
    objectType: 'host',
    objectId: 'node-17',
    objectName: 'node-17',
    changeType: 'kernel upgrade',
    summary: 'kernel upgrade',
    startedAt: '2026-12-12T10:30:00Z',
  },
]

function sessionAgent(session: Session, id = 'agent'): Agent {
  return {
    id: brandString<SessionId>(id),
    options: {},
    session,
    model: unsupportedModel(),
    inbox: unsupportedInbox(),
    status: 'running',
    ctx: new Context(),
    send: () => {},
    followup: () => {},
    steer: () => {},
    inject: () => { throw new Error('sre-rca-changes must append directly to the open step') },
    cancel() {},
    runMaintenance: task => task(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
  }
}

function openMessageTurn(session: Session, turn: number): void {
  session.append('turn/start', { turn })
  session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: `turn ${turn}` }],
    source: { kind: 'user' },
  }), { surfaceOp: 'append' })
}

function jsonResponse(changes: unknown): Response {
  return new Response(JSON.stringify({ changes }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

async function mount(fetch: FetchLike) {
  const ctx = new Context()
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(AgentRegistry)
  const resolved = resolveConfig({ baseUrl: 'https://changes.example.com' })
  const plugin = Object.assign(
    (inner: Context) => { install(inner, resolved, { fetch, now: () => NOW }) },
    { inject: ['agents', 'tools'] },
  )
  const fiber = await ctx.plugin(plugin)
  return { ctx, fiber }
}

async function fire(
  ctx: Context,
  agent: Agent,
  turn: number,
  step: number,
  signal: AbortSignal = SIGNAL,
  fallback: 'enter' | 'reject' = 'enter',
  claimed?: ReturnType<typeof createUserMessage>[],
) {
  const proposed = createUserMessage({
    content: [{ type: 'text', text: 'request proposal' }],
    source: { kind: 'user' },
  })
  const messages = claimed ?? [proposed]
  const decision = await agentEvents(ctx, agent).waterfall(
    'agent/pre-step',
    { modelSelection: { provider: 'mock', model: 'mock' }, messages, turn, step, signal },
    () => Promise.resolve(fallback === 'enter'
      ? { kind: 'enter' as const, messages }
      : { kind: 'reject' as const }),
  )
  if (decision.kind === 'enter') {
    for (const message of decision.messages) {
      if (messages.includes(message)) continue
      agent.session.append('user/message', message, { surfaceOp: 'append' })
    }
  }
  return decision
}

function contextMessages(session: Session) {
  return session.snapshotEvents().flatMap((event) => {
    if (event.type !== 'user/message' || event.data.source.kind !== 'sre-rca-changes') return []
    return [event.data]
  })
}

describe('sre-rca-changes plugin', () => {
  it('injects one task-start snapshot at step 1 and none at step 2', async () => {
    const { ctx } = await mount(async () => jsonResponse(CHANGES))
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('one') })
    const agent = sessionAgent(session)
    openMessageTurn(session, 1)

    await fire(ctx, agent, 1, 1)
    await fire(ctx, agent, 1, 2)

    const messages = contextMessages(session)
    expect(messages).toHaveLength(1)
    expect(messages[0]?.source).toMatchObject({
      kind: 'sre-rca-changes',
      form: 'snapshot',
      sections: [{ name: 'sre-rca-changes' }],
    })
    expect(messages[0]?.content[0]).toMatchObject({ type: 'text' })
    const text = messages[0]?.content[0]?.type === 'text' ? messages[0].content[0].text : ''
    expect(text).toContain('2 objects changed')
    expect(text).toContain('When diagnosing a fault')
  })

  it('injects again in a new turn', async () => {
    const { ctx } = await mount(async () => jsonResponse(CHANGES))
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('two') })
    const agent = sessionAgent(session)

    openMessageTurn(session, 1)
    await fire(ctx, agent, 1, 1)
    openMessageTurn(session, 2)
    await fire(ctx, agent, 2, 1)

    expect(contextMessages(session)).toHaveLength(2)
  })

  it('injects a notice and continues when the change service fails', async () => {
    const { ctx } = await mount(async () => new Response('', { status: 503 }))
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('failure') })
    const agent = sessionAgent(session)
    openMessageTurn(session, 1)

    const decision = await fire(ctx, agent, 1, 1)

    expect(decision.kind).toBe('enter')
    const messages = contextMessages(session)
    expect(messages).toHaveLength(1)
    expect(messages[0]?.source).toMatchObject({
      kind: 'sre-rca-changes',
      form: 'notice',
    })
    const text = messages[0]?.content[0]?.type === 'text' ? messages[0].content[0].text : ''
    expect(text).toContain('Recent change activity is unavailable')
    expect(text).toContain('Do not conclude that no recent changes occurred')
  })

  it('injects nothing when the step is rejected or the caller aborts', async () => {
    const { ctx } = await mount(async () => jsonResponse(CHANGES))
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('skip') })
    const agent = sessionAgent(session)
    openMessageTurn(session, 1)
    const controller = new AbortController()
    controller.abort(new Error('cancelled'))

    await fire(ctx, agent, 1, 1, SIGNAL, 'reject')
    await fire(ctx, agent, 1, 1, controller.signal)

    expect(contextMessages(session)).toHaveLength(0)
  })

  it('reuses the turn snapshot in the tool and refetches in a new turn', async () => {
    let fetches = 0
    const { ctx } = await mount(async () => {
      fetches += 1
      return jsonResponse(CHANGES)
    })
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('cache') })
    const agent = sessionAgent(session)

    openMessageTurn(session, 1)
    await fire(ctx, agent, 1, 1)
    const first = await executeToolFixture(ctx, {
      signal: SIGNAL,
      callId: brandString<ToolCallId>('call-1'),
      name: 'sre_rca_changes',
      arguments: {},
      agent,
    })

    openMessageTurn(session, 2)
    await fire(ctx, agent, 2, 1)
    const second = await executeToolFixture(ctx, {
      signal: SIGNAL,
      callId: brandString<ToolCallId>('call-2'),
      name: 'sre_rca_changes',
      arguments: {},
      agent,
    })

    expect(fetches).toBe(2)
    expect(first.isError).toBe(false)
    expect(second.isError).toBe(false)
  })

  it('resolves a configured credential through the plugin apply path', async () => {
    const previous = process.env['CHANGES_TOKEN']
    process.env['CHANGES_TOKEN'] = 'secret-token'
    onTestFinished(() => {
      if (previous === undefined) delete process.env['CHANGES_TOKEN']
      else process.env['CHANGES_TOKEN'] = previous
    })
    const headers: Array<HeadersInit | undefined> = []
    const fetch: FetchLike = async (_input, init) => {
      headers.push(init?.headers)
      return jsonResponse(CHANGES)
    }
    expect(RecentChanges.Config({
      baseUrl: 'https://changes.example.com',
      tokenEnv: 'CHANGES_TOKEN',
    })).toMatchObject({ tokenEnv: 'CHANGES_TOKEN' })
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    await ctx.plugin(AgentRegistry)
    vi.stubGlobal('fetch', fetch)
    onTestFinished(() => { vi.unstubAllGlobals() })
    RecentChanges.apply(ctx, {
      baseUrl: 'https://changes.example.com',
      tokenEnv: 'CHANGES_TOKEN',
    })
    expect(await resolveCredentialRef(ctx, credentialRef('CHANGES_TOKEN'))).toBe('secret-token')
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('apply-token') })
    const agent = sessionAgent(session)
    openMessageTurn(session, 1)

    await fire(ctx, agent, 1, 1)

    expect(new Headers(headers[0]).get('API-KEY')).toBe('secret-token')
  })

  it('queries the change service when the tool has no agent', async () => {
    let fetches = 0
    const { ctx } = await mount(async () => {
      fetches += 1
      return jsonResponse(CHANGES)
    })

    const result = await executeToolFixture(ctx, {
      signal: SIGNAL,
      callId: brandString<ToolCallId>('no-agent'),
      name: 'sre_rca_changes',
      arguments: {},
    })

    expect(fetches).toBe(1)
    expect(result.isError).toBe(false)
  })

  it('refetches when the cached snapshot belongs to an earlier turn', async () => {
    let fetches = 0
    const { ctx } = await mount(async () => {
      fetches += 1
      return jsonResponse(CHANGES)
    })
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('turn-miss') })
    const agent = sessionAgent(session)

    openMessageTurn(session, 1)
    await fire(ctx, agent, 1, 1)
    openMessageTurn(session, 2)
    const result = await executeToolFixture(ctx, {
      signal: SIGNAL,
      callId: brandString<ToolCallId>('turn-miss-call'),
      name: 'sre_rca_changes',
      arguments: {},
      agent,
    })

    expect(fetches).toBe(2)
    expect(result.isError).toBe(false)
  })

  it('caches a tool fetch for later calls in the same turn', async () => {
    let fetches = 0
    const { ctx } = await mount(async () => {
      fetches += 1
      return jsonResponse(CHANGES)
    })
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('tool-cache') })
    const agent = sessionAgent(session)
    openMessageTurn(session, 1)

    const first = await executeToolFixture(ctx, {
      signal: SIGNAL,
      callId: brandString<ToolCallId>('tool-cache-1'),
      name: 'sre_rca_changes',
      arguments: {},
      agent,
    })
    const second = await executeToolFixture(ctx, {
      signal: SIGNAL,
      callId: brandString<ToolCallId>('tool-cache-2'),
      name: 'sre_rca_changes',
      arguments: {},
      agent,
    })

    expect(fetches).toBe(1)
    expect(first.isError).toBe(false)
    expect(second.isError).toBe(false)
  })

  it('refetches when the cached window is narrower than the request', async () => {
    let fetches = 0
    const { ctx } = await mount(async () => {
      fetches += 1
      return jsonResponse(CHANGES)
    })
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('window-upgrade') })
    const agent = sessionAgent(session)
    openMessageTurn(session, 1)

    await executeToolFixture(ctx, {
      signal: SIGNAL,
      callId: brandString<ToolCallId>('window-30'),
      name: 'sre_rca_changes',
      arguments: { window_minutes: 30 },
      agent,
    })
    const wider = await executeToolFixture(ctx, {
      signal: SIGNAL,
      callId: brandString<ToolCallId>('window-120'),
      name: 'sre_rca_changes',
      arguments: {},
      agent,
    })

    expect(fetches).toBe(2)
    expect(wider.isError).toBe(false)
  })

  it('reports a tool failure when a fresh request fails', async () => {
    const { ctx } = await mount(async () => new Response('', { status: 503 }))
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('tool-failure') })
    const agent = sessionAgent(session)
    openMessageTurn(session, 1)

    const result = await executeToolFixture(ctx, {
      signal: SIGNAL,
      callId: brandString<ToolCallId>('tool-failure-call'),
      name: 'sre_rca_changes',
      arguments: {},
      agent,
    })

    expect(result.isError).toBe(true)
    expect(result.error?.info).toMatchObject({ code: 'RECENT_CHANGES_HTTP_ERROR' })
  })

  it('leaves the decision unchanged when the caller aborts during the fetch', async () => {
    let markStarted: () => void = () => {}
    const started = new Promise<void>((resolve) => { markStarted = resolve })
    const { ctx } = await mount(async (_input, init) => new Promise((_resolve, reject) => {
      markStarted()
      init?.signal?.addEventListener('abort', () => {
        reject(new Error('cancelled'))
      })
    }))
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('abort-during-fetch') })
    const agent = sessionAgent(session)
    const controller = new AbortController()
    openMessageTurn(session, 1)

    const pending = fire(ctx, agent, 1, 1, controller.signal)
    await started
    controller.abort(new Error('cancelled'))
    const decision = await pending

    expect(decision.kind).toBe('enter')
    expect(contextMessages(session)).toHaveLength(0)
  })

  it('does not inject into an empty first entry', async () => {
    const { ctx } = await mount(async () => jsonResponse(CHANGES))
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('empty-entry') })
    const agent = sessionAgent(session)
    openMessageTurn(session, 1)

    await fire(ctx, agent, 1, 1, SIGNAL, 'enter', [])

    expect(contextMessages(session)).toHaveLength(0)
  })
})
