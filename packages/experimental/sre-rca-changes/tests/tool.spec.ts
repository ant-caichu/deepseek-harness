import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { resolveConfig } from '../src/config.ts'
import { createRecentChangesTool } from '../src/tool.ts'
import type { RecentChangesSource } from '../src/tool.ts'
import type { ChangeSnapshot } from '../src/types.ts'

const SIGNAL = new AbortController().signal
const FETCHED_AT = '2026-12-12T12:00:00.000Z'

const SNAPSHOT: ChangeSnapshot = {
  fetchedAt: FETCHED_AT,
  windowMinutes: 120,
  truncated: false,
  changes: [
    {
      id: 'chg-123',
      objectType: 'service',
      objectId: 'checkout-api',
      objectName: 'checkout-api',
      changeType: 'deploy v2.14.0',
      summary: 'deploy v2.14.0',
      startedAt: '2026-12-12T11:00:00.000Z',
      status: 'in progress',
    },
    {
      id: 'chg-124',
      objectType: 'service',
      objectId: 'checkout-api',
      objectName: 'checkout-api',
      changeType: 'config map update',
      summary: 'config map update',
      startedAt: '2026-12-12T10:30:00.000Z',
    },
    {
      id: 'chg-125',
      objectType: 'host',
      objectId: 'node-17',
      objectName: 'node-17',
      changeType: 'kernel upgrade',
      summary: 'kernel upgrade',
      startedAt: '2026-12-12T10:00:00.000Z',
    },
  ],
}

function source(snapshot: ChangeSnapshot = SNAPSHOT): RecentChangesSource {
  return { changes: async () => snapshot }
}

function lean(change: ChangeSnapshot['changes'][number]) {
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

async function mount(snapshot?: ChangeSnapshot) {
  const ctx = new Context()
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  const definition = createRecentChangesTool({
    config: resolveConfig({ baseUrl: 'https://changes.example.com', maxItems: 2 }),
    source: source(snapshot),
  })
  ctx.tools.register(definition)
  return { ctx, definition }
}

async function call(ctx: Context, args: Record<string, unknown>) {
  return executeToolFixture(ctx, {
    signal: SIGNAL,
    callId: brandString<ToolCallId>('call-1'),
    name: 'sre_rca_changes',
    arguments: args,
  })
}

describe('sre_rca_changes tool', () => {
  it('declares the model-facing contract', async () => {
    const { definition } = await mount()

    expect(definition.name).toBe('sre_rca_changes')
    expect(definition.description).toContain('recent changes')
    const properties: unknown = definition.parameters['properties']
    if (typeof properties !== 'object' || properties === null) {
      throw new Error('sre_rca_changes parameters must declare object properties')
    }
    expect(Object.keys(properties)).toEqual(['object', 'change_id', 'window_minutes', 'limit'])
  })

  it('returns grouped changes when no filter is supplied', async () => {
    const { ctx } = await mount()

    const result = await call(ctx, {})

    expect(result.isError).toBe(false)
    expect(result.value).toEqual({
      windowMinutes: 120,
      fetchedAt: FETCHED_AT,
      truncated: true,
      snapshotTruncated: false,
      objects: [{
        objectType: 'service',
        objectId: 'checkout-api',
        objectName: 'checkout-api',
        changes: [lean(SNAPSHOT.changes[0]!), lean(SNAPSHOT.changes[1]!)],
      }],
    })
    expect(result.content[0]).toMatchObject({ type: 'text' })
  })

  it('filters by object name or id case-insensitively', async () => {
    const { ctx } = await mount()

    const result = await call(ctx, { object: 'NODE-1' })

    expect(result.isError).toBe(false)
    expect((result.value as { objects: unknown[] }).objects).toHaveLength(1)
    expect((result.value as { objects: Array<{ objectName: string }> }).objects[0]?.objectName)
      .toBe('node-17')
  })

  it('returns one change by id', async () => {
    const { ctx } = await mount()

    const result = await call(ctx, { change_id: 'chg-124' })

    expect(result.isError).toBe(false)
    expect((result.value as { objects: Array<{ changes: Array<{ id: string }> }> }).objects[0]?.changes)
      .toEqual([lean(SNAPSHOT.changes[1]!)])
  })

  it('treats a filter miss as a successful empty result', async () => {
    const { ctx } = await mount()

    const result = await call(ctx, { object: 'payments' })

    expect(result.isError).toBe(false)
    expect((result.value as { objects: unknown[] }).objects).toEqual([])
    expect(result.content[0]).toMatchObject({ type: 'text', text: 'No recent changes matched "payments" in the last 120 minutes.' })
  })

  it('rejects object combined with change_id', async () => {
    const { ctx } = await mount()

    const result = await call(ctx, { object: 'checkout', change_id: 'chg-123' })

    expect(result.isError).toBe(true)
    expect(result.error?.info).toMatchObject({ code: 'INVALID_ARGS' })
  })

  it('rejects a window or limit beyond the configured bounds', async () => {
    const { ctx } = await mount()

    const window = await call(ctx, { window_minutes: 121 })
    const limit = await call(ctx, { limit: 3 })

    expect(window.isError).toBe(true)
    expect(window.error?.info).toMatchObject({ code: 'INVALID_ARGS' })
    expect(limit.isError).toBe(true)
    expect(limit.error?.info).toMatchObject({ code: 'INVALID_ARGS' })
  })

  it('presents a search card with and without an object', async () => {
    const { definition } = await mount()

    expect(definition.presentCall?.({})).toMatchObject({
      card: 'generic',
      title: 'Check SRE RCA changes',
      kind: 'search',
    })
    expect(definition.presentCall?.({ object: 'checkout' })).toMatchObject({
      title: 'Check SRE RCA changes for checkout',
    })
  })

  it('honors an explicit limit', async () => {
    const { ctx } = await mount()

    const result = await call(ctx, { limit: 1 })

    expect(result.isError).toBe(false)
    expect((result.value as { windowMinutes: number }).windowMinutes).toBe(120)
    expect((result.value as { objects: Array<{ changes: unknown[] }> }).objects[0]?.changes).toHaveLength(1)
    expect((result.value as { truncated: boolean }).truncated).toBe(true)
  })

  it('applies a narrower window to the snapshot', async () => {
    const { ctx } = await mount()

    const result = await call(ctx, { window_minutes: 30 })

    expect(result.isError).toBe(false)
    expect((result.value as { objects: unknown[] }).objects).toEqual([])
  })

  it('returns an empty result for an unknown change id', async () => {
    const { ctx } = await mount()

    const result = await call(ctx, { change_id: 'missing' })

    expect(result.isError).toBe(false)
    expect((result.value as { objects: unknown[] }).objects).toEqual([])
    expect(result.content[0]).toMatchObject({
      type: 'text',
      text: 'No recent change matched the change id "missing" in the last 120 minutes.',
    })
  })

  it('reports a globally capped snapshot separately from a limited result', async () => {
    const { ctx } = await mount({ ...SNAPSHOT, truncated: true })

    const result = await call(ctx, {})

    expect(result.isError).toBe(false)
    expect((result.value as { snapshotTruncated: boolean }).snapshotTruncated).toBe(true)
    expect((result.value as { truncated: boolean }).truncated).toBe(true)
    expect(result.content[0]).toMatchObject({ type: 'text' })
    expect((result.content[0] as { text?: string }).text).toContain(
      'more changes than the configured item cap',
    )
  })

  it('carries optional operator, url, and object id fields', async () => {
    const withOptionals: ChangeSnapshot = {
      ...SNAPSHOT,
      changes: [{
        id: 'chg-200',
        objectType: 'service',
        objectName: 'anonymous-service',
        changeType: 'restart',
        summary: 'restart',
        startedAt: '2026-12-12T11:30:00.000Z',
        operator: 'bob',
        url: 'https://changes.example.com/chg-200',
      }],
    }
    const { ctx } = await mount(withOptionals)

    const result = await call(ctx, {})

    expect(result.isError).toBe(false)
    expect((result.value as {
      objects: Array<{ objectId?: string; changes: Array<{ operator?: string; url?: string }> }>
    }).objects[0]?.objectId).toBeUndefined()
    expect((result.value as {
      objects: Array<{ changes: Array<{ operator?: string; url?: string }> }>
    }).objects[0]?.changes[0]).toMatchObject({
      operator: 'bob',
      url: 'https://changes.example.com/chg-200',
    })
  })
})
