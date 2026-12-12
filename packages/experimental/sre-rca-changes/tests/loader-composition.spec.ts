import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import AgentRegistry, { agentEvents } from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import {
  createUnpublishedSession,
  MemorySessionDataService,
  unsupportedInbox,
  unsupportedModel,
} from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { Session } from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import * as RecentChanges from '@deepseek-ai/dsh-sre-rca-changes'

const SIGNAL = new AbortController().signal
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

let root: string | undefined
let context: Context | undefined

afterEach(async () => {
  vi.unstubAllGlobals()
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

function stubChanges(status = 200): void {
  vi.stubGlobal('fetch', async () => new Response(
    status === 200 ? JSON.stringify({ changes: CHANGES }) : '',
    { status, headers: { 'content-type': 'application/json' } },
  ))
}

async function boot(): Promise<Context> {
  root = await mkdtemp(join(tmpdir(), 'dsh-sre-rca-changes-loader-'))
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, [
    "- name: '@deepseek-ai/dsh-agent'",
    "- name: '@deepseek-ai/dsh-system-prompt'",
    "- name: '@deepseek-ai/dsh-tools'",
    "- name: '@deepseek-ai/dsh-tool-registry-native'",
    "- name: '@deepseek-ai/dsh-session-data-persisted'",
    "- name: '@deepseek-ai/dsh-session-projection'",
    "- name: '@deepseek-ai/dsh-sre-rca-changes'",
    '  config:',
    '    baseUrl: https://changes.example.com',
    '',
  ].join('\n'))

  const ctx = new Context()
  context = ctx
  ctx.baseUrl = `${pathToFileURL(root).href}/`
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  const modules = new Map<string, unknown>([
    ['@deepseek-ai/dsh-agent', AgentRegistry],
    ['@deepseek-ai/dsh-system-prompt', SystemPrompt],
    ['@deepseek-ai/dsh-tools', ToolRuntime],
    ['@deepseek-ai/dsh-tool-registry-native', NativeToolRegistry],
    ['@deepseek-ai/dsh-session-data-persisted', PersistedSessionDataService],
    ['@deepseek-ai/dsh-session-projection', SessionProjectionRegistry],
    ['@deepseek-ai/dsh-sre-rca-changes', RecentChanges],
  ])
  Reflect.set(ctx.loader, 'internal', {
    version: 'v2',
    async import(specifier: string) {
      if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
      return modules.get(specifier)
    },
  })
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await ctx.loader.await()
  for (const entry of ctx.loader.entries()) await entry.fiber?.await()
  return ctx
}

/** A fresh Memory-backed provider owned by the calling test. */
async function memoryFixtureContext(): Promise<Context> {
  const fixtureCtx = new Context()
  onTestFinished(() => fixtureCtx.fiber.dispose())
  await fixtureCtx.plugin(MemorySessionDataService)
  return fixtureCtx
}

function sessionAgent(session: Session, id = 'sre-rca-changes-loader-agent'): Agent {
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
    inject: () => {},
    cancel() {},
    runMaintenance: task => task(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
  }
}

async function fire(ctx: Context, agent: Agent): Promise<void> {
  const proposed = createUserMessage({
    content: [{ type: 'text', text: 'request proposal' }],
    source: { kind: 'user' },
  })
  const decision = await agentEvents(ctx, agent).waterfall(
    'agent/pre-step',
    { modelSelection: { provider: 'mock', model: 'mock' }, messages: [proposed], turn: 1, step: 1, signal: SIGNAL },
    () => Promise.resolve({ kind: 'enter' as const, messages: [proposed] }),
  )
  if (decision.kind === 'enter') {
    for (const message of decision.messages) {
      if (message === proposed) continue
      agent.session.append('user/message', message, { surfaceOp: 'append' })
    }
  }
}

function contextMessages(session: Session) {
  return session.snapshotEvents().filter(event =>
    event.type === 'user/message' && event.data.source.kind === 'sre-rca-changes')
}

describe('sre-rca-changes real Loader composition', () => {
  it('registers the tool and injects the task-start summary', async () => {
    stubChanges()
    const ctx = await boot()

    expect(ctx.tools.getAll().some(entry => entry.name === 'sre_rca_changes')).toBe(true)

    const session = await createUnpublishedSession(await memoryFixtureContext(), { id: brandString<SessionId>('loader') })
    session.append('turn/start', { turn: 1 })
    const agent = sessionAgent(session)
    await fire(ctx, agent)

    const messages = contextMessages(session)
    expect(messages).toHaveLength(1)
    const message = messages[0]
    if (message?.type !== 'user/message') throw new Error('missing sre-rca-changes message')
    if (message.data.source.kind !== 'sre-rca-changes') throw new Error('unexpected message source')
    expect(message.data.source.form).toBe('snapshot')
    expect(message.data.content[0]).toMatchObject({ type: 'text' })
  }, 30_000)

  it('injects a notice and continues when the service fails', async () => {
    stubChanges(503)
    const ctx = await boot()

    const session = await createUnpublishedSession(await memoryFixtureContext(), { id: brandString<SessionId>('loader-failure') })
    session.append('turn/start', { turn: 1 })
    await fire(ctx, sessionAgent(session))

    const messages = contextMessages(session)
    expect(messages).toHaveLength(1)
    const message = messages[0]
    if (message?.type !== 'user/message') throw new Error('missing sre-rca-changes message')
    if (message.data.source.kind !== 'sre-rca-changes') throw new Error('unexpected message source')
    expect(message.data.source.form).toBe('notice')
  }, 30_000)

  it('removes the tool when the plugin fiber is disposed', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    await ctx.plugin(AgentRegistry)
    const fiber = await ctx.plugin(RecentChanges, { baseUrl: 'https://changes.example.com' })
    expect(ctx.tools.getAll().some(entry => entry.name === 'sre_rca_changes')).toBe(true)

    await fiber.dispose()

    expect(ctx.tools.getAll().some(entry => entry.name === 'sre_rca_changes')).toBe(false)
    await ctx.fiber.dispose()
  })
})
