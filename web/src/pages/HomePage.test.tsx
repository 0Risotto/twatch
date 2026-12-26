import { MemoryRouter, Route, Routes } from 'react-router-dom'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type {
  CatalogItem,
  CatalogRelease,
  ContinueWatchingItem,
  DownloadSnapshot,
  PluginSummary,
} from '@/types/api'

import { api } from '@/lib/api'

import { useAppStore } from '@/store/app'

import { withMedia } from '@/test/fixtures'

import { HomePage } from './HomePage'

vi.mock('@/lib/api', () => ({
  api: {
    plugins: vi.fn(),
    catalogRows: vi.fn(),
    catalogRow: vi.fn(),
    catalogLocal: vi.fn(),
    catalogSearch: vi.fn(),
    catalogItem: vi.fn(),
    catalogReleases: vi.fn(),
    watchlist: vi.fn(),
    addToWatchlist: vi.fn(),
    removeFromWatchlist: vi.fn(),
    recordCatalogOrigin: vi.fn(),
    importBook: vi.fn(),
    preview: vi.fn(),
    watchFile: vi.fn(),
    downloadFiles: vi.fn(),
    resetProgress: vi.fn(),
    setHistoryWatched: vi.fn(),
    openHistory: vi.fn(),
    continueWatching: vi.fn(),
    libraryGroups: vi.fn(),
    covers: vi.fn(),
  },
}))

const plugin: PluginSummary = {
  id: 'demo.catalog',
  name: 'Demo catalog',
  version: '1.0.0',
  description: 'Synthetic catalog',
  types: ['movie', 'book'],
  resources: ['search', 'meta', 'releases'],
  catalogs: [],
  releaseSources: ['torrent'],
  permissions: [],
  settings: [],
  enabled: true,
  error: null,
}

const item: CatalogItem = {
  id: 'demo-movie',
  pluginId: 'demo.catalog',
  type: 'movie',
  title: 'Demo Movie',
  originalTitle: null,
  year: 2026,
  description: 'A synthetic movie.',
  genres: ['Demo'],
  externalIds: {},
  artwork: { poster: null, background: null, logo: null },
  episodes: [],
  tracks: [],
  authors: [],
  artists: [],
  album: null,
  isbn: null,
  metadata: {},
}

const release: CatalogRelease = {
  id: 'demo-release',
  pluginId: 'demo.catalog',
  itemId: 'demo-movie',
  episodeId: null,
  title: 'Demo Movie · 1080p',
  source: 'torrent',
  quality: '1080p',
  size: 123456789,
  seeders: 12,
  leechers: 2,
  magnet: 'magnet:?xt=urn:btih:0000000000000000000000000000000000000000',
  url: null,
  fileIndex: null,
  filename: null,
}

function chooseOption(label: string, option: string) {
  fireEvent.click(screen.getByRole('combobox', { name: label }))
  fireEvent.click(screen.getByRole('option', { name: option }))
}

function renderPage(initialEntry = '/?q=demo') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/book" element={<div>Book route</div>} />
          <Route path="/player" element={<div>Player route</div>} />
          <Route path="/downloads" element={<div>Downloads route</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  vi.mocked(api.catalogRows).mockResolvedValue([])
  vi.mocked(api.catalogRow).mockResolvedValue({ items: [], nextPage: null })
  vi.mocked(api.catalogLocal).mockResolvedValue([])
  vi.mocked(api.continueWatching).mockResolvedValue([])
  vi.mocked(api.libraryGroups).mockResolvedValue({
    groups: [],
    filesCount: 0,
    totalSize: 0,
    thumbnailVersion: 1,
  })
  vi.mocked(api.recordCatalogOrigin).mockResolvedValue({ ok: true })
  vi.mocked(api.watchlist).mockResolvedValue([])
  vi.mocked(api.addToWatchlist).mockResolvedValue({ item, addedAtMs: 1 })
  vi.mocked(api.removeFromWatchlist).mockResolvedValue({ ok: true })
  vi.mocked(api.resetProgress).mockResolvedValue({ ok: true })
  vi.mocked(api.setHistoryWatched).mockResolvedValue({ ok: true })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  useAppStore.setState({ config: null, session: null })
})

describe('HomePage', () => {
  it('shows merged catalog results and opens an item with its releases', async () => {
    vi.mocked(api.plugins).mockResolvedValue([plugin])
    vi.mocked(api.catalogSearch).mockResolvedValue({
      items: [item],
      failures: [],
      nextPage: null,
      pluginStatuses: [],
    })
    vi.mocked(api.catalogItem).mockResolvedValue(item)
    vi.mocked(api.catalogReleases).mockResolvedValue({ releases: [release] })

    renderPage()

    expect(await screen.findByText('Demo Movie')).toBeInTheDocument()
    expect(screen.getAllByText('Demo catalog').length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: /Demo Movie/ }))

    expect(await screen.findByText('Demo Movie · 1080p')).toBeInTheDocument()
    expect(screen.getByText('1080p')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Watch' })).toBeInTheDocument()
  })

  it('sorts releases by seeders, size, and quality', async () => {
    const releases: CatalogRelease[] = [
      {
        ...release,
        id: 'release-small',
        title: 'Small 720p',
        quality: '720p',
        size: 100,
        seeders: 40,
      },
      {
        ...release,
        id: 'release-large',
        title: 'Large 1080p',
        quality: '1080p',
        size: 900,
        seeders: 5,
      },
      {
        ...release,
        id: 'release-4k',
        title: 'UHD 4K',
        quality: '4K',
        size: 500,
        seeders: 20,
      },
    ]
    vi.mocked(api.plugins).mockResolvedValue([plugin])
    vi.mocked(api.catalogSearch).mockResolvedValue({
      items: [item],
      failures: [],
      nextPage: null,
      pluginStatuses: [],
    })
    vi.mocked(api.catalogItem).mockResolvedValue(item)
    vi.mocked(api.catalogReleases).mockResolvedValue({ releases })

    renderPage()
    expect(await screen.findByText('Demo Movie')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Demo Movie/ }))
    expect(await screen.findByText('Small 720p')).toBeInTheDocument()

    const order = () =>
      [...document.querySelectorAll('[data-release-id]')].map(node =>
        node.getAttribute('data-release-id'),
      )
    expect(order()).toEqual(['release-small', 'release-large', 'release-4k'])

    chooseOption('Sort releases', 'Most seeders')
    expect(order()).toEqual(['release-small', 'release-4k', 'release-large'])

    chooseOption('Sort releases', 'Largest size')
    expect(order()).toEqual(['release-large', 'release-4k', 'release-small'])

    chooseOption('Sort releases', 'Smallest size')
    expect(order()).toEqual(['release-small', 'release-4k', 'release-large'])

    chooseOption('Sort releases', 'Highest quality')
    expect(order()).toEqual(['release-4k', 'release-large', 'release-small'])

    chooseOption('Sort releases', 'Name A–Z')
    expect(order()).toEqual(['release-large', 'release-small', 'release-4k'])
  })

  it('starts playback directly from a release file hint without a preview dialog', async () => {
    const hinted: CatalogRelease = {
      ...release,
      fileIndex: 1,
      filename: 'Episode.02.mkv',
    }
    const download: DownloadSnapshot = withMedia({
      id: 42,
      torrentId: 7,
      torrentName: 'Demo Torrent',
      label: 'Episode.02.mkv',
      fileNames: ['Episode.02.mkv'],
      url: hinted.magnet!,
      progress: 0,
      speed: 0,
      uploadSpeed: 0,
      peers: 0,
      totalSize: 10,
      downloaded: 0,
      etaSeconds: null,
      isStreaming: true,
      state: 'streaming',
      streamPath: '/api/stream/7/1',
      subtitles: [],
      error: null,
      fileIndex: 1,
      queue: [],
      resumePosition: null,
    })
    vi.mocked(api.plugins).mockResolvedValue([plugin])
    vi.mocked(api.catalogSearch).mockResolvedValue({
      items: [item],
      failures: [],
      nextPage: null,
      pluginStatuses: [],
    })
    vi.mocked(api.catalogItem).mockResolvedValue(item)
    vi.mocked(api.catalogReleases).mockResolvedValue({ releases: [hinted] })
    vi.mocked(api.preview).mockResolvedValue({
      url: hinted.magnet!,
      name: 'Demo Torrent',
      files: [
        {
          index: 0,
          name: 'Extras.mkv',
          size: 10,
          selected: false,
          watched: false,
          downloaded: false,
          downloading: false,
          complete: false,
        },
        {
          index: 1,
          name: 'Episode.02.mkv',
          size: 10,
          selected: false,
          watched: false,
          downloaded: false,
          downloading: false,
          complete: false,
        },
      ],
      selectedCount: 0,
      selectedSize: 0,
      totalSize: 20,
      downloadRoot: null,
    })
    vi.mocked(api.watchFile).mockResolvedValue(download)

    renderPage()

    expect(await screen.findByText('Demo Movie')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Demo Movie/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Watch' }))

    await waitFor(() => expect(api.preview).toHaveBeenCalledWith(hinted.magnet))
    await waitFor(() => expect(api.watchFile).toHaveBeenCalledWith(1))
    expect(await screen.findByText('Player route')).toBeInTheDocument()
  })

  it('starts a direct download from a release card', async () => {
    const hinted: CatalogRelease = {
      ...release,
      fileIndex: 1,
      filename: 'Episode.02.mkv',
    }
    vi.mocked(api.plugins).mockResolvedValue([plugin])
    vi.mocked(api.catalogSearch).mockResolvedValue({
      items: [item],
      failures: [],
      nextPage: null,
      pluginStatuses: [],
    })
    vi.mocked(api.catalogItem).mockResolvedValue(item)
    vi.mocked(api.catalogReleases).mockResolvedValue({ releases: [hinted] })
    vi.mocked(api.preview).mockResolvedValue({
      url: hinted.magnet!,
      name: 'Demo Torrent',
      files: [
        {
          index: 0,
          name: 'Extras.mkv',
          size: 10,
          selected: false,
          watched: false,
          downloaded: false,
          downloading: false,
          complete: false,
        },
        {
          index: 1,
          name: 'Episode.02.mkv',
          size: 10,
          selected: false,
          watched: false,
          downloaded: false,
          downloading: false,
          complete: false,
        },
      ],
      selectedCount: 0,
      selectedSize: 0,
      totalSize: 20,
      downloadRoot: null,
    })
    vi.mocked(api.downloadFiles).mockResolvedValue([
      {
        id: 77,
        label: 'Episode.02.mkv',
      } as DownloadSnapshot,
    ])

    renderPage()

    expect(await screen.findByText('Demo Movie')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Demo Movie/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Download' }))

    await waitFor(() => expect(api.preview).toHaveBeenCalledWith(hinted.magnet))
    await waitFor(() => expect(api.downloadFiles).toHaveBeenCalledWith([1]))
    await waitFor(() =>
      expect(api.recordCatalogOrigin).toHaveBeenCalledWith({
        url: hinted.magnet,
        filename: 'Episode.02.mkv',
        item,
        episodeId: null,
      }),
    )
    expect(await screen.findByText('Downloads route')).toBeInTheDocument()
  })

  it('shows visual episodes and requests releases for the selected episode', async () => {
    const seriesItem: CatalogItem = {
      ...item,
      id: 'demo-show',
      type: 'series',
      title: 'Demo Show',
      episodes: [
        {
          id: 'ep-1',
          title: 'First Episode',
          season: 1,
          episode: 1,
          absoluteNumber: null,
          released: null,
          thumbnail: 'https://example.test/ep-1.jpg',
          description: 'The story begins.',
        },
        {
          id: 'ep-2',
          title: 'Second Episode',
          season: 1,
          episode: 2,
          absoluteNumber: null,
          released: null,
          thumbnail: 'https://example.test/ep-2.jpg',
          description: 'Things escalate.',
        },
      ],
    }
    vi.mocked(api.plugins).mockResolvedValue([plugin])
    vi.mocked(api.catalogSearch).mockResolvedValue({
      items: [seriesItem],
      failures: [],
      nextPage: null,
      pluginStatuses: [],
    })
    vi.mocked(api.catalogItem).mockResolvedValue(seriesItem)
    vi.mocked(api.catalogReleases).mockResolvedValue({ releases: [release] })

    renderPage('/?q=show')
    await screen.findByText('Demo Show')
    fireEvent.click(screen.getByRole('button', { name: /Demo Show/ }))

    expect(await screen.findByText('First Episode')).toBeInTheDocument()
    expect(screen.getByText('The story begins.')).toBeInTheDocument()
    expect(document.querySelector('img[src="https://example.test/ep-1.jpg"]')).toBeTruthy()
    expect(screen.getByText(/Select an episode to see its releases\./)).toBeInTheDocument()
    expect(api.catalogReleases).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: /First Episode/ }))
    await waitFor(() =>
      expect(api.catalogReleases).toHaveBeenCalledWith(
        'demo.catalog',
        'series',
        'demo-show',
        'ep-1',
      ),
    )
    expect(await screen.findByRole('button', { name: /All episodes/ })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /All episodes/ }))
    fireEvent.click(await screen.findByRole('button', { name: /Second Episode/ }))
    await waitFor(() =>
      expect(api.catalogReleases).toHaveBeenCalledWith(
        'demo.catalog',
        'series',
        'demo-show',
        'ep-2',
      ),
    )
  })

  it('shows continue watching and resumes a download', async () => {
    const progressItem: ContinueWatchingItem = {
      id: 'history:magnet:?xt=urn:btih:0000000000000000000000000000000000000000',
      source: 'download',
      title: 'Demo Torrent',
      subtitle: 'Episode.01.mkv',
      position: 120,
      duration: 600,
      progress: 0.2,
      updatedAt: 1_700_000_000,
      url: 'magnet:?xt=urn:btih:0000000000000000000000000000000000000000',
      libraryId: null,
    }
    const session = {
      url: progressItem.url!,
      name: 'Demo Torrent',
      files: [
        {
          index: 2,
          name: 'Episode.01.mkv',
          size: 1024,
          selected: false,
          watched: false,
          downloaded: false,
          downloading: false,
          complete: false,
        },
      ],
      selectedCount: 0,
      selectedSize: 0,
      totalSize: 1024,
      downloadRoot: null,
    }
    vi.mocked(api.plugins).mockResolvedValue([])
    vi.mocked(api.continueWatching).mockResolvedValue([progressItem])
    vi.mocked(api.openHistory).mockResolvedValue(session)
    vi.mocked(api.watchFile).mockResolvedValue({ id: 9 } as DownloadSnapshot)

    renderPage('/')

    expect(await screen.findByRole('heading', { name: 'Continue watching' })).toBeInTheDocument()
    expect(screen.queryByText('Active session')).not.toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button', { name: /Resume Demo Torrent/ }))

    await waitFor(() => expect(api.openHistory).toHaveBeenCalledWith(progressItem.url))
    await waitFor(() => expect(api.watchFile).toHaveBeenCalledWith(2))
    expect(await screen.findByText('Player route')).toBeInTheDocument()
  })

  it('shows clean title, episode, and poster for continue watching entries', async () => {
    const rawName = 'Dexter.Resurrection.S01E02.1080p.x265-ELiTE.mkv'
    const url = 'magnet:?xt=urn:btih:1111111111111111111111111111111111111111'
    const progressItem: ContinueWatchingItem = {
      id: `history:${url}`,
      source: 'download',
      title: rawName,
      subtitle: rawName,
      position: 120,
      duration: 600,
      progress: 0.2,
      updatedAt: 1_700_000_000,
      url,
      libraryId: null,
    }
    vi.mocked(api.plugins).mockResolvedValue([])
    vi.mocked(api.continueWatching).mockResolvedValue([progressItem])
    vi.mocked(api.libraryGroups).mockResolvedValue({
      groups: [
        {
          id: 'dexter',
          title: 'Dexter: Resurrection',
          year: 2025,
          kind: 'series',
          linked: true,
          genres: [],
          description: null,
          poster: 'https://example.test/dexter-poster.jpg',
          backdrop: null,
          totalSize: 100,
          updatedMs: 1,
          thumbnailVersion: 1,
          watched: false,
          hasHistory: true,
          lastActivityMs: 1,
          files: [
            {
              id: 'watch-3',
              name: rawName,
              relativePath: rawName,
              root: 'downloads',
              size: 100,
              modifiedMs: 1,
              streamPath: '/api/library/watch-3/stream',
              resumePosition: 120,
              catalogLink: {
                pluginId: 'demo.catalog',
                itemId: 'dexter',
                mediaType: 'series',
                title: 'Dexter: Resurrection',
                year: 2025,
                episodeId: 'ep-2',
                season: 1,
                episode: 2,
                episodeTitle: 'Camera Shy',
                episodeDescription: null,
                episodeThumbnail: null,
              },
              media: {
                id: { kind: 'library', value: 'watch-3' },
                title: rawName,
                filename: rawName,
                kind: 'video',
                playback: 'hls',
                streamPath: '/api/library/watch-3/stream',
                size: 100,
              },
              displayTitle: 'S01E02',
              parsedYear: 2025,
              season: 1,
              episode: 2,
              source: 'stream',
              status: 'streaming',
              progress: 0.2,
              downloadId: 3,
              historyUrl: url,
              watched: false,
              lastActivityMs: 1,
              historyProgress: 0.2,
              duration: 600,
            },
          ],
        },
      ],
      filesCount: 1,
      totalSize: 100,
      thumbnailVersion: 1,
    })

    const { container } = renderPage('/')

    expect(await screen.findByText('Dexter: Resurrection')).toBeInTheDocument()
    expect(screen.getByText('S01E02 · Camera Shy')).toBeInTheDocument()
    expect(screen.queryByText(rawName)).not.toBeInTheDocument()
    expect(
      container.querySelector('img[src="https://example.test/dexter-poster.jpg"]'),
    ).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Resume Dexter: Resurrection' })).toBeInTheDocument()
  })

  it('clears and marks continue watching progress from the shelf', async () => {
    const progressItem: ContinueWatchingItem = {
      id: 'history:magnet:?xt=urn:btih:0000000000000000000000000000000000000000',
      source: 'download',
      title: 'Demo Torrent',
      subtitle: 'Episode.01.mkv',
      position: 120,
      duration: 600,
      progress: 0.2,
      updatedAt: 1_700_000_000,
      url: 'magnet:?xt=urn:btih:0000000000000000000000000000000000000000',
      libraryId: null,
    }
    vi.mocked(api.plugins).mockResolvedValue([])
    vi.mocked(api.continueWatching).mockResolvedValue([progressItem])
    renderPage('/')

    expect(await screen.findByRole('heading', { name: 'Continue watching' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Mark Demo Torrent watched' }))
    await waitFor(() => expect(api.setHistoryWatched).toHaveBeenCalledWith(progressItem.url, true))

    fireEvent.click(screen.getByRole('button', { name: 'Clear progress for Demo Torrent' }))
    await waitFor(() =>
      expect(api.resetProgress).toHaveBeenCalledWith({
        source: 'history',
        url: progressItem.url,
        libraryId: undefined,
      }),
    )
    await waitFor(() => expect(api.resetProgress).toHaveBeenCalledTimes(1))
  })

  it('shows the plugin setup hint when no plugins are installed', async () => {
    vi.mocked(api.plugins).mockResolvedValue([])
    useAppStore.setState({
      config: {
        theme: 'mono-dark',
        configDir: '/config/twatch',
        sessionDir: '/cache/twatch/session',
        downloadDir: '/downloads/twatch',
        pluginsDir: '/config/twatch/plugins',
        seedAfterCompletion: true,
        uploadLimitKib: 0,
        streamBufferMib: 64,
        seedRatioLimit: 0,
        watchPartyEnabled: false,
        publicPartyLinksEnabled: false,
        publicBaseUrl: '',
      },
    })

    renderPage('/')

    expect(await screen.findByText(/No plugins installed/)).toBeInTheDocument()
    expect(screen.getByText(/\/config\/twatch\/plugins/)).toBeInTheDocument()
  })

  it('shows local library items as catalog results with a local release', async () => {
    const localItem: CatalogItem = {
      ...item,
      id: 'cache-local',
      pluginId: 'local',
      title: 'Local Movie',
    }
    const localRelease: CatalogRelease = {
      ...release,
      id: 'local:cache-local',
      pluginId: 'local',
      itemId: 'cache-local',
      title: 'Local Movie.mp4',
      source: 'local',
      magnet: null,
      size: 1234,
    }
    vi.mocked(api.plugins).mockResolvedValue([])
    vi.mocked(api.catalogSearch).mockResolvedValue({
      items: [localItem],
      failures: [],
      nextPage: null,
      pluginStatuses: [],
    })
    vi.mocked(api.catalogItem).mockResolvedValue(localItem)
    vi.mocked(api.catalogReleases).mockResolvedValue({ releases: [localRelease] })

    renderPage('/?q=local')

    expect(await screen.findByText('Local Movie')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Local Movie/ }))

    expect((await screen.findAllByText('Local library')).length).toBeGreaterThan(0)
    expect(await screen.findByRole('button', { name: 'Play' })).toBeInTheDocument()
  })

  it('does not show a local library shelf when idle', async () => {
    vi.mocked(api.plugins).mockResolvedValue([])

    renderPage('/')

    expect(await screen.findByRole('heading', { name: 'Search' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Local library' })).not.toBeInTheDocument()
    expect(screen.queryByText('Popular filters')).not.toBeInTheDocument()
    expect(screen.queryByText('Recent searches')).not.toBeInTheDocument()
  })

  it('renders manifest catalog rows when the search is empty', async () => {
    vi.mocked(api.plugins).mockResolvedValue([
      {
        ...plugin,
        catalogs: [{ id: 'popular', name: 'Popular', type: 'movie' }],
      },
    ])
    vi.mocked(api.catalogRows).mockResolvedValue([
      { pluginId: 'demo.catalog', id: 'popular', name: 'Popular', type: 'movie' },
    ])
    vi.mocked(api.catalogRow).mockResolvedValue({ items: [item], nextPage: null })

    renderPage('/')

    expect(await screen.findByRole('heading', { name: 'Popular' })).toBeInTheDocument()
    expect(await screen.findByText('Demo Movie')).toBeInTheDocument()
  })

  it('adds a shelf item to the watchlist from its poster bookmark', async () => {
    vi.mocked(api.plugins).mockResolvedValue([
      {
        ...plugin,
        catalogs: [{ id: 'popular', name: 'Popular', type: 'movie' }],
      },
    ])
    vi.mocked(api.catalogRows).mockResolvedValue([
      { pluginId: 'demo.catalog', id: 'popular', name: 'Popular', type: 'movie' },
    ])
    vi.mocked(api.catalogRow).mockResolvedValue({ items: [item], nextPage: null })

    renderPage('/')
    await screen.findByText('Demo Movie')

    const add = await screen.findByRole('button', { name: 'Add to watchlist' })
    expect(add.className).toContain('bg-transparent')
    expect(add.className).toContain('sm:group-hover:opacity-100')
    fireEvent.click(add)

    await waitFor(() => expect(api.addToWatchlist).toHaveBeenCalledWith(item))
    expect(api.catalogItem).not.toHaveBeenCalled()
  })

  it('filters idle catalog rows by the selected media type', async () => {
    const bookItem: CatalogItem = {
      ...item,
      id: 'demo-book',
      type: 'book',
      title: 'Demo Book',
    }
    vi.mocked(api.plugins).mockResolvedValue([
      {
        ...plugin,
        catalogs: [
          { id: 'movies', name: 'Movies', type: 'movie' },
          { id: 'books', name: 'Books', type: 'book' },
        ],
      },
    ])
    vi.mocked(api.catalogRows).mockResolvedValue([
      { pluginId: 'demo.catalog', id: 'movies', name: 'Movies', type: 'movie' },
      { pluginId: 'demo.catalog', id: 'books', name: 'Books', type: 'book' },
    ])
    vi.mocked(api.catalogRow).mockImplementation(async (_pluginId, catalogId) => ({
      items: catalogId === 'books' ? [bookItem] : [item],
      nextPage: null,
    }))

    renderPage('/')

    expect(await screen.findByRole('heading', { name: 'Movies' })).toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: 'Books' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: 'Books' }))

    expect(await screen.findByRole('heading', { name: 'Books' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Movies' })).not.toBeInTheDocument()
    expect(await screen.findByText('Demo Book')).toBeInTheDocument()
  })

  it('imports a PDF book release and opens the reader', async () => {
    const bookItem: CatalogItem = {
      ...item,
      id: 'book-item',
      type: 'book',
      title: 'Real Book',
    }
    const pdfRelease: CatalogRelease = {
      ...release,
      id: 'pdf-release',
      itemId: bookItem.id,
      title: 'Real Book · PDF',
      source: 'http',
      quality: 'PDF',
      magnet: null,
      url: 'https://example.test/book.pdf',
    }
    const imported = {
      id: 'downloads-book',
      name: 'book.pdf',
      relativePath: 'books/book.pdf',
      root: 'downloads' as const,
      size: 1024,
      modifiedMs: null,
      streamPath: '/api/library/downloads-book/stream',
      media: {
        id: { kind: 'library' as const, value: 'downloads-book' },
        title: 'book.pdf',
        filename: 'book.pdf',
        kind: 'book' as const,
        playback: 'direct' as const,
        streamPath: '/api/library/downloads-book/stream',
        size: 1024,
      },
      resumePosition: null,
      catalogLink: null,
    }
    vi.mocked(api.plugins).mockResolvedValue([plugin])
    vi.mocked(api.catalogSearch).mockResolvedValue({
      items: [bookItem],
      failures: [],
      nextPage: null,
      pluginStatuses: [],
    })
    vi.mocked(api.catalogItem).mockResolvedValue(bookItem)
    vi.mocked(api.catalogReleases).mockResolvedValue({ releases: [pdfRelease] })
    vi.mocked(api.importBook).mockResolvedValue(imported)

    renderPage('/?q=book')
    await screen.findByText('Real Book')
    fireEvent.click(screen.getByRole('button', { name: /Real Book/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Read PDF' }))

    await waitFor(() =>
      expect(api.importBook).toHaveBeenCalledWith('https://example.test/book.pdf'),
    )
    expect(await screen.findByText('Book route')).toBeInTheDocument()
  })

  it('passes the selected type to the search request', async () => {
    vi.mocked(api.plugins).mockResolvedValue([plugin])
    vi.mocked(api.catalogSearch).mockResolvedValue({
      items: [item],
      failures: [],
      nextPage: null,
      pluginStatuses: [],
    })

    renderPage()
    await screen.findByText('Demo Movie')

    fireEvent.click(screen.getByRole('tab', { name: 'Anime' }))
    expect(api.catalogSearch).toHaveBeenLastCalledWith('demo', ['anime'], 0)
  })
})
