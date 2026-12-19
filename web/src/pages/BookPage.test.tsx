import { MemoryRouter, Route, Routes } from 'react-router-dom'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { LibraryEntry } from '@/types/api'

import { api } from '@/lib/api'

import { BookPage } from './BookPage'

vi.mock('@/features/books/PdfReader', () => ({
  PdfReader: () => <div data-testid="pdf-reader" />,
}))
vi.mock('@/features/books/EpubReader', () => ({
  EpubReader: () => <div data-testid="epub-reader" />,
}))

import { mediaForFiles } from '@/test/fixtures'

vi.mock('@/lib/api', () => ({
  api: { library: vi.fn() },
}))

const book: LibraryEntry = {
  id: 'downloads-book',
  name: 'Book.pdf',
  relativePath: 'books/Book.pdf',
  root: 'downloads',
  size: 1024,
  modifiedMs: null,
  streamPath: '/api/library/downloads-book/stream',
  resumePosition: null,
  catalogLink: null,
  media: mediaForFiles(
    { kind: 'library', value: 'downloads-book' },
    'Book.pdf',
    'Book.pdf',
    1024,
    '/api/library/downloads-book/stream',
  ),
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/book?library=downloads-book']}>
        <Routes>
          <Route path="/book" element={<BookPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  window.localStorage.clear()
})

describe('BookPage', () => {
  it('renders PDF books inside the app', async () => {
    vi.mocked(api.library).mockResolvedValue([book])
    renderPage()

    expect(await screen.findByTestId('pdf-reader')).toBeInTheDocument()
  })

  it('adds a bookmark and lists it in the marks tab', async () => {
    window.localStorage.setItem(
      'twatch.reader.downloads-book',
      JSON.stringify({
        progress: { locator: 'page:1', percent: 10, label: 'Page 1 of 10' },
        settings: { fontSize: 100, spread: false },
        annotations: [],
        bookmarks: [],
      }),
    )
    vi.mocked(api.library).mockResolvedValue([book])
    renderPage()

    await screen.findByTestId('pdf-reader')
    fireEvent.click(screen.getByRole('button', { name: 'Bookmark this location' }))
    fireEvent.click(screen.getByRole('button', { name: /Marks/ }))
    const sidebar = document.getElementById('reader-contents')
    expect(sidebar).not.toBeNull()
    expect(await within(sidebar!).findByText('Page 1 of 10')).toBeInTheDocument()
  })

  it('offers two-page mode for PDF books', async () => {
    vi.mocked(api.library).mockResolvedValue([book])
    renderPage()

    await screen.findByTestId('pdf-reader')
    fireEvent.click(screen.getByRole('button', { name: 'Two page view' }))
    expect(screen.getByRole('button', { name: 'Single page view' })).toBeInTheDocument()
  })

  it('shows open book tabs', async () => {
    const other: LibraryEntry = {
      ...book,
      id: 'downloads-other',
      name: 'Other.pdf',
      relativePath: 'books/Other.pdf',
      streamPath: '/api/library/downloads-other/stream',
      media: mediaForFiles(
        { kind: 'library', value: 'downloads-other' },
        'Other.pdf',
        'Other.pdf',
        1024,
        '/api/library/downloads-other/stream',
      ),
    }
    window.localStorage.setItem(
      'twatch.reader.open-books',
      JSON.stringify(['downloads-book', 'downloads-other']),
    )
    vi.mocked(api.library).mockResolvedValue([book, other])
    renderPage()

    await screen.findByTestId('pdf-reader')
    expect(await screen.findByRole('button', { name: 'Close Other.pdf' })).toBeInTheDocument()
  })

  it('offers an external viewer for formats without an embedded reader', async () => {
    vi.mocked(api.library).mockResolvedValue([
      { ...book, name: 'Book.mobi', media: { ...book.media, filename: 'Book.mobi' } },
    ])
    renderPage()

    expect(await screen.findByText(/This format needs an external viewer/i)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Open file/i })).toHaveAttribute(
      'href',
      '/api/library/downloads-book/stream',
    )
  })
})
