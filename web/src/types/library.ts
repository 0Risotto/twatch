import type { LibraryEntry } from '@/types/api'

export interface LibraryFileView extends LibraryEntry {
  displayTitle: string
  parsedYear: number | null
  season: number | null
  episode: number | null
  source: 'local' | 'stream' | 'history'
  status: string
  progress: number
  downloadId: number | null
  historyUrl: string | null
  watched: boolean
  lastActivityMs: number | null
  historyProgress: number | null
  duration: number | null
}

export interface LibraryGroupView {
  id: string
  title: string
  year: number | null
  kind: string
  linked: boolean
  genres: string[]
  description: string | null
  poster: string | null
  backdrop: string | null
  totalSize: number
  updatedMs: number | null
  thumbnailVersion: number
  watched: boolean
  hasHistory: boolean
  lastActivityMs: number | null
  files: LibraryFileView[]
}

export interface LibraryGroupsResponse {
  groups: LibraryGroupView[]
  filesCount: number
  totalSize: number
  thumbnailVersion: number
}
