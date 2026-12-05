import { MemoryRouter, Route, Routes } from 'react-router-dom'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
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
})

describe('BookPage', () => {
  it('renders PDF books inside the app', async () => {
    vi.mocked(api.library).mockResolvedValue([book])
    renderPage()

    expect(await screen.findByTestId('pdf-reader')).toBeInTheDocument()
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
