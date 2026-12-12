import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveConfig } from '../src/config.ts'
import { RecentChangesClient } from '../src/client.ts'
import type { FetchLike } from '../src/client.ts'
import { RECENT_CHANGES_CODES, RecentChangesError } from '../src/error.ts'

const NOW = new Date('2026-12-12T12:00:00.000Z')
const SIGNAL = new AbortController().signal

function config(overrides: Record<string, unknown> = {}) {
  return resolveConfig({
    baseUrl: 'https://changes.example.com',
    timeoutMs: 100,
    maxResponseBytes: 1_024,
    ...overrides,
  })
}

function record(id: string, startedAt: string, overrides: Record<string, unknown> = {}) {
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

function jsonResponse(value: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'content-type': 'application/json' },
    ...init,
  })
}

function client(fetch: FetchLike, options: { token?: string } = {}) {
  return new RecentChangesClient(config(), {
    fetch,
    now: () => NOW,
    resolveToken: async () => options.token,
  })
}

function clientWithToken(token = 'secret-token', fetch: FetchLike = async () => jsonResponse({ changes: [] })) {
  return new RecentChangesClient(config({ tokenEnv: 'CHANGES_TOKEN' }), {
    fetch,
    now: () => NOW,
    resolveToken: async () => token,
  })
}

afterEach(() => {
  vi.useRealTimers()
})

describe('RecentChangesClient.fetchChanges', () => {
  it('maps a successful response into a sorted snapshot', async () => {
    const requests: RequestInit[] = []
    const fetch: FetchLike = async (_input, init) => {
      requests.push(init ?? {})
      return jsonResponse({
        changes: [
          record('older', '2026-12-12T10:30:00Z'),
          record('newer', '2026-12-12T11:00:00Z'),
        ],
      })
    }

    const snapshot = await client(fetch).fetchChanges({ windowMinutes: 120, signal: SIGNAL })

    expect(snapshot.windowMinutes).toBe(120)
    expect(snapshot.fetchedAt).toBe(NOW.toISOString())
    expect(snapshot.changes.map(change => change.id)).toEqual(['newer', 'older'])
    expect(snapshot.truncated).toBe(false)
    expect(requests[0]?.redirect).toBe('error')
  })

  it('sends an API key when configured and omits it otherwise', async () => {
    const headers: Array<HeadersInit | undefined> = []
    const fetch: FetchLike = async (_input, init) => {
      headers.push(init?.headers)
      return jsonResponse({ changes: [] })
    }

    await clientWithToken('secret-token', fetch).fetchChanges({ windowMinutes: 120, signal: SIGNAL })
    await client(fetch).fetchChanges({ windowMinutes: 120, signal: SIGNAL })

    expect(new Headers(headers[0]).get('API-KEY')).toBe('secret-token')
    expect(new Headers(headers[1]).get('API-KEY')).toBeNull()
  })

  it('fails without a network call when the configured credential is absent', async () => {
    const fetch = vi.fn<FetchLike>(async () => jsonResponse({ changes: [] }))

    const promise = new RecentChangesClient(config({ tokenEnv: 'CHANGES_TOKEN' }), {
      fetch,
      now: () => NOW,
      resolveToken: async () => undefined,
    }).fetchChanges({ windowMinutes: 120, signal: SIGNAL })

    await expect(promise).rejects.toMatchObject({ code: RECENT_CHANGES_CODES.CREDENTIAL_MISSING })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('rejects a pre-aborted caller signal before fetching', async () => {
    const fetch = vi.fn<FetchLike>(async () => jsonResponse({ changes: [] }))
    const controller = new AbortController()
    controller.abort(new Error('cancelled'))

    await expect(client(fetch).fetchChanges({ windowMinutes: 120, signal: controller.signal }))
      .rejects.toThrow('cancelled')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('maps an unauthorized response', async () => {
    const fetch: FetchLike = async () => new Response('', { status: 401 })

    await expect(client(fetch).fetchChanges({ windowMinutes: 120, signal: SIGNAL }))
      .rejects.toMatchObject({ code: RECENT_CHANGES_CODES.UNAUTHORIZED })
  })

  it('maps another non-success status', async () => {
    const fetch: FetchLike = async () => new Response('', { status: 503 })

    await expect(client(fetch).fetchChanges({ windowMinutes: 120, signal: SIGNAL }))
      .rejects.toMatchObject({
        code: RECENT_CHANGES_CODES.HTTP_ERROR,
        message: 'sre-rca-changes: the change service returned HTTP 503',
      })
  })

  it('maps a network rejection', async () => {
    const fetch: FetchLike = async () => { throw new TypeError('fetch failed') }

    await expect(client(fetch).fetchChanges({ windowMinutes: 120, signal: SIGNAL }))
      .rejects.toMatchObject({ code: RECENT_CHANGES_CODES.NETWORK_ERROR })
  })

  it('maps a request timeout', async () => {
    vi.useFakeTimers()
    const fetch: FetchLike = async (_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        reject(new Error('aborted'))
      })
    })

    const promise = client(fetch).fetchChanges({ windowMinutes: 120, signal: SIGNAL })
    const assertion = expect(promise).rejects.toMatchObject({ code: RECENT_CHANGES_CODES.TIMEOUT })
    await vi.advanceTimersByTimeAsync(100)
    await assertion
  })

  it('rejects malformed JSON and a wrong response shape', async () => {
    const malformed: FetchLike = async () => new Response('not json', { status: 200 })
    const wrongShape: FetchLike = async () => jsonResponse({ items: [] })

    await expect(client(malformed).fetchChanges({ windowMinutes: 120, signal: SIGNAL }))
      .rejects.toMatchObject({ code: RECENT_CHANGES_CODES.INVALID_RESPONSE })
    await expect(client(wrongShape).fetchChanges({ windowMinutes: 120, signal: SIGNAL }))
      .rejects.toMatchObject({ code: RECENT_CHANGES_CODES.INVALID_RESPONSE })
  })

  it('rejects a declared body over the byte cap', async () => {
    const fetch: FetchLike = async () => new Response('{}', {
      status: 200,
      headers: { 'content-length': '2048' },
    })

    await expect(client(fetch).fetchChanges({ windowMinutes: 120, signal: SIGNAL }))
      .rejects.toMatchObject({ code: RECENT_CHANGES_CODES.RESPONSE_TOO_LARGE })
  })

  it('rejects a streamed body over the byte cap', async () => {
    const fetch: FetchLike = async () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('x'.repeat(2_048)))
        controller.close()
      },
    }), { status: 200 })

    await expect(client(fetch).fetchChanges({ windowMinutes: 120, signal: SIGNAL }))
      .rejects.toMatchObject({ code: RECENT_CHANGES_CODES.RESPONSE_TOO_LARGE })
  })

  it('never includes the token in a failure message', async () => {
    const fetch: FetchLike = async () => { throw new TypeError('fetch failed') }

    await expect(clientWithToken('super-secret', fetch).fetchChanges({ windowMinutes: 120, signal: SIGNAL }))
      .rejects.toSatisfy((error: unknown) => {
        expect(error).toBeInstanceOf(RecentChangesError)
        expect((error as Error).message).not.toContain('super-secret')
        return true
      })
  })

  it('accepts a non-numeric content-length and an exactly bounded body', async () => {
    const fetch: FetchLike = async () => new Response(JSON.stringify({ changes: [] }), {
      status: 200,
      headers: { 'content-length': 'not-a-number' },
    })

    await expect(client(fetch).fetchChanges({ windowMinutes: 120, signal: SIGNAL }))
      .resolves.toMatchObject({ changes: [] })
  })

  it('treats a bodyless success as an unreadable response', async () => {
    const fetch: FetchLike = async () => new Response(null, { status: 200 })

    await expect(client(fetch).fetchChanges({ windowMinutes: 120, signal: SIGNAL }))
      .rejects.toMatchObject({ code: RECENT_CHANGES_CODES.INVALID_RESPONSE })
  })

  it('maps a mid-stream network failure', async () => {
    const fetch: FetchLike = async () => new Response(new ReadableStream({
      start(controller) {
        controller.error(new Error('connection dropped'))
      },
    }), { status: 200 })

    await expect(client(fetch).fetchChanges({ windowMinutes: 120, signal: SIGNAL }))
      .rejects.toMatchObject({ code: RECENT_CHANGES_CODES.NETWORK_ERROR })
  })

  it('maps a mid-stream timeout', async () => {
    vi.useFakeTimers()
    const fetch: FetchLike = async (_input, init) => new Response(new ReadableStream({
      start(controller) {
        init?.signal?.addEventListener('abort', () => {
          const reason: unknown = init.signal?.reason
          controller.error(reason ?? new Error('aborted'))
        })
      },
    }), { status: 200 })

    const promise = client(fetch).fetchChanges({ windowMinutes: 120, signal: SIGNAL })
    const assertion = expect(promise).rejects.toMatchObject({ code: RECENT_CHANGES_CODES.TIMEOUT })
    await vi.advanceTimersByTimeAsync(100)
    await assertion
  })

  it('propagates a mid-stream caller abort', async () => {
    const controller = new AbortController()
    const fetch: FetchLike = async (_input, init) => new Response(new ReadableStream({
      start(stream) {
        const fail = (): void => {
          const reason: unknown = init?.signal?.reason
          stream.error(reason ?? new Error('aborted'))
        }
        if (init?.signal?.aborted === true) fail()
        else init?.signal?.addEventListener('abort', fail)
      },
    }), { status: 200 })

    const promise = client(fetch).fetchChanges({ windowMinutes: 120, signal: controller.signal })
    const assertion = expect(promise).rejects.toThrow('cancelled')
    controller.abort(new Error('cancelled'))
    await assertion
  })

  it('rejects invalid UTF-8', async () => {
    const fetch: FetchLike = async () => new Response(new Uint8Array([0xFF, 0xFE]), { status: 200 })

    await expect(client(fetch).fetchChanges({ windowMinutes: 120, signal: SIGNAL }))
      .rejects.toMatchObject({ code: RECENT_CHANGES_CODES.INVALID_RESPONSE })
  })

  it('trims a padded token before building the header', async () => {
    const headers: Array<HeadersInit | undefined> = []
    const fetch: FetchLike = async (_input, init) => {
      headers.push(init?.headers)
      return jsonResponse({ changes: [] })
    }

    await clientWithToken('  secret-token  ', fetch).fetchChanges({ windowMinutes: 120, signal: SIGNAL })

    expect(new Headers(headers[0]).get('API-KEY')).toBe('secret-token')
  })

  it('rejects a token with illegal header characters', async () => {
    const fetch = vi.fn<FetchLike>(async () => jsonResponse({ changes: [] }))

    await expect(clientWithToken('not a header value', fetch).fetchChanges({ windowMinutes: 120, signal: SIGNAL }))
      .rejects.toMatchObject({ code: RECENT_CHANGES_CODES.CREDENTIAL_UNAVAILABLE })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('maps a credential store failure', async () => {
    const clientWithBrokenStore = new RecentChangesClient(config({ tokenEnv: 'CHANGES_TOKEN' }), {
      fetch: async () => jsonResponse({ changes: [] }),
      now: () => NOW,
      resolveToken: async () => { throw new Error('credential store down') },
    })

    await expect(clientWithBrokenStore.fetchChanges({ windowMinutes: 120, signal: SIGNAL }))
      .rejects.toMatchObject({ code: RECENT_CHANGES_CODES.CREDENTIAL_UNAVAILABLE })
  })

  it('propagates a caller abort that rejects the fetch', async () => {
    const controller = new AbortController()
    const fetch: FetchLike = async (_input, init) => new Promise((_resolve, reject) => {
      const fail = (): void => {
        const reason: unknown = init?.signal?.reason
        reject(reason instanceof Error ? reason : new Error('aborted'))
      }
      if (init?.signal?.aborted === true) fail()
      else init?.signal?.addEventListener('abort', fail)
    })

    const promise = client(fetch).fetchChanges({ windowMinutes: 120, signal: controller.signal })
    const assertion = expect(promise).rejects.toThrow('cancelled')
    controller.abort(new Error('cancelled'))
    await assertion
  })
})
