import { afterEach, describe, expect, it, vi } from 'vitest'

import { api, ApiError } from './api'

function jsonResponse(
  body: unknown,
  init: { status?: number; statusText?: string } = {},
): Response {
  const status = init.status ?? 200
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: init.statusText ?? '',
    json: async () => body,
  } as Response
}

function failedJsonResponse(json: () => Promise<unknown>, status = 500, statusText = ''): Response {
  return { ok: false, status, statusText, json } as Response
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('api request plumbing', () => {
  it('sends JSON request defaults and parses successful responses', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ok: true, version: '0.4.8' }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(api.health()).resolves.toEqual({ ok: true, version: '0.4.8' })
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/health',
      expect.objectContaining({
        credentials: 'same-origin',
        headers: expect.objectContaining({ 'Content-Type': 'application/json' }),
      }),
    )
  })

  it('returns undefined for 204 responses', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(null, { status: 204 })))
    await expect(api.closeSession()).resolves.toBeUndefined()
  })

  it('throws ApiError with the server JSON message and status', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          failedJsonResponse(
            async () => ({ error: { message: 'No active torrent session' } }),
            409,
            'Conflict',
          ),
        ),
    )

    const error = await api.bootstrap().catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({
      name: 'ApiError',
      message: 'No active torrent session',
      status: 409,
    })
  })

  it('falls back to statusText and then the status for non-JSON errors', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          failedJsonResponse(
            async () => {
              throw new Error('not json')
            },
            503,
            'Unavailable',
          ),
        )
        .mockResolvedValueOnce(
          failedJsonResponse(
            async () => {
              throw new Error('not json')
            },
            500,
            '',
          ),
        ),
    )

    await expect(api.health()).rejects.toMatchObject({ message: 'Unavailable', status: 503 })
    await expect(api.health()).rejects.toMatchObject({
      message: 'Request failed (500)',
      status: 500,
    })
  })

  it('propagates network failures', async () => {
    const networkError = new TypeError('Failed to fetch')
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(networkError))
    await expect(api.health()).rejects.toBe(networkError)
  })
})

describe('api URL and payload builders', () => {
  it('encodes query params for catalog requests', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => jsonResponse({}))
    vi.stubGlobal('fetch', fetchMock)

    await api.catalogSearch('foo bar', ['movie', 'series'], 2)
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      '/api/catalog/search?q=foo+bar&page=2&types=movie%2Cseries',
    )

    await api.catalogRow('plugin-id', 'catalog-id', 1, 'query here')
    expect(fetchMock.mock.calls[1]?.[0]).toBe(
      '/api/catalog/row?pluginId=plugin-id&catalogId=catalog-id&page=1&query=query+here',
    )

    await api.catalogItem('plugin-id', 'movie', 'item 1')
    expect(fetchMock.mock.calls[2]?.[0]).toBe(
      '/api/catalog/item?pluginId=plugin-id&type=movie&id=item+1',
    )

    await api.catalogReleases('plugin-id', 'series', 'item', 'ep-2')
    expect(fetchMock.mock.calls[3]?.[0]).toBe(
      '/api/catalog/releases?pluginId=plugin-id&type=series&id=item&episodeId=ep-2',
    )
  })

  it('builds download, transcode, subtitle, and progress requests', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => jsonResponse({ ok: true }))
    vi.stubGlobal('fetch', fetchMock)

    await api.resumeDownload(9, { background: true })
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/downloads/9/resume?background=true')

    await api.deleteDownloads([9], { deleteFiles: true })
    expect(fetchMock.mock.calls[1]?.[0]).toBe('/api/downloads/delete')
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({
      method: 'POST',
      body: JSON.stringify({ ids: [9], deleteFiles: true }),
    })

    await api.releaseTranscode('library', 'id/1', 'client-1', { keepalive: true })
    expect(fetchMock.mock.calls[2]?.[0]).toBe('/api/transcode/library/id%2F1/release')
    expect(fetchMock.mock.calls[2]?.[1]).toMatchObject({
      method: 'POST',
      body: JSON.stringify({ clientId: 'client-1' }),
      keepalive: true,
    })

    await api.embeddedSubtitles('library', 'id 1')
    expect(fetchMock.mock.calls[3]?.[0]).toBe('/api/embedded-subtitles/library/id%201')

    await api.saveProgress('magnet:test', 'movie.mkv', 42, 100, 0)
    expect(JSON.parse(fetchMock.mock.calls[4]?.[1]?.body as string)).toEqual({
      url: 'magnet:test',
      file: 'movie.mkv',
      position: 42,
      duration: 100,
    })

    await api.saveProgress('magnet:test', 'movie.mkv', 42, 100, 1234)
    expect(JSON.parse(fetchMock.mock.calls[5]?.[1]?.body as string)).toMatchObject({
      sessionStartedAt: 1234,
    })
  })

  it('uses the unified watch, library delete, and history endpoints', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => jsonResponse({ ok: true }))
    vi.stubGlobal('fetch', fetchMock)

    await api.watchFile(4, { prewarm: true })
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/session/files/watch')
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
      method: 'POST',
      body: JSON.stringify({ index: 4, prewarm: true }),
    })

    await api.deleteLibrary(['id 1', 'id-2'])
    expect(fetchMock.mock.calls[1]?.[0]).toBe('/api/library/delete')
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({
      method: 'POST',
      body: JSON.stringify({ ids: ['id 1', 'id-2'] }),
    })

    await api.updateHistory({ url: 'magnet:test', watched: true })
    expect(fetchMock.mock.calls[2]?.[0]).toBe('/api/history')
    expect(fetchMock.mock.calls[2]?.[1]).toMatchObject({
      method: 'PATCH',
      body: JSON.stringify({ url: 'magnet:test', watched: true }),
    })

    await api.deleteHistory({ all: true })
    expect(fetchMock.mock.calls[3]?.[0]).toBe('/api/history/delete')
    expect(fetchMock.mock.calls[3]?.[1]).toMatchObject({
      method: 'POST',
      body: JSON.stringify({ all: true }),
    })
  })
})
