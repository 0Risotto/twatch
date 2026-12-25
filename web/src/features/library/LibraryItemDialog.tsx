import { useEffect, useMemo, useState } from 'react'

import { ArrowLeft, BookOpen, ChevronRight, Clock3, Play, RotateCcw, Trash2 } from 'lucide-react'

import type { MediaType } from '@/types/api'
import type { LibraryFileView, LibraryGroupView } from '@/types/library'

import { cn } from '@/lib/cn'
import { apiPaths } from '@/lib/endpoints'
import { formatBytes } from '@/lib/format'

import { Badge } from '@/components/ui/Badge'
import { Button, IconButton } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'

import { TYPE_ICONS, typeLabel } from '@/components/media/MediaTypeMeta'

import { LibraryPoster } from './LibraryPoster'

function groupMediaType(kind: string): MediaType {
  switch (kind) {
    case 'series':
      return 'series'
    case 'anime':
      return 'anime'
    case 'book':
      return 'book'
    case 'music':
      return 'music'
    case 'game':
      return 'game'
    default:
      return 'movie'
  }
}

function episodeCode(file: LibraryFileView): string | null {
  if (file.season != null && file.episode != null) {
    return `S${String(file.season).padStart(2, '0')}E${String(file.episode).padStart(2, '0')}`
  }
  const match = file.displayTitle.match(/^S(\d{1,2})E(\d{1,3})$/i)
  return match ? `S${match[1].padStart(2, '0')}E${match[2].padStart(3, '0')}` : null
}

function episodeTitle(file: LibraryFileView, code: string | null): string {
  if (file.catalogLink?.episodeTitle) return file.catalogLink.episodeTitle
  if (file.displayTitle && file.displayTitle !== code) return file.displayTitle
  if (file.episode != null) return `Episode ${file.episode}`
  return file.name
}

function hasResumeProgress(file: LibraryFileView): boolean {
  return file.historyProgress != null && file.historyProgress > 0.01 && file.historyProgress < 0.95
}

function primaryLabel(file: LibraryFileView): string {
  if (file.source === 'stream' && file.status !== 'ready') {
    return file.status === 'paused' ? 'Resume' : 'Watch'
  }
  if (file.source === 'history') {
    return hasResumeProgress(file) ? 'Resume' : file.watched ? 'Replay' : 'Open'
  }
  return file.media.kind === 'book' ? 'Open' : 'Play'
}

function primaryIcon(file: LibraryFileView) {
  if (file.media.kind === 'book') return <BookOpen className="size-3.5" />
  if (file.status === 'paused' && file.source === 'stream') {
    return <RotateCcw className="size-3.5" />
  }
  return <Play className="size-3.5" />
}

function FileStill({
  group,
  file,
  className,
}: {
  group: LibraryGroupView
  file: LibraryFileView
  className?: string
}) {
  const localThumbnail =
    file.source === 'local' && file.size > 0
      ? apiPaths.libraryThumbnail(
          file.id,
          `${file.modifiedMs ?? file.size}-${group.thumbnailVersion}`,
        )
      : null
  const source = file.catalogLink?.episodeThumbnail ?? group.poster ?? localThumbnail
  const [failed, setFailed] = useState(false)
  useEffect(() => setFailed(false), [source])
  return (
    <div
      className={cn(
        'relative aspect-video shrink-0 overflow-hidden rounded-[6px] border border-[var(--border-soft)] bg-[var(--surface-2)]',
        className,
      )}
    >
      {source && !failed ? (
        <img
          src={source}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          className="h-full w-full object-cover"
          onError={() => setFailed(true)}
        />
      ) : (
        <div className="grid h-full w-full place-items-center text-[var(--faint)]">
          {file.media.kind === 'book' ? (
            <BookOpen className="size-5" />
          ) : file.source === 'history' ? (
            <Clock3 className="size-5" />
          ) : (
            <Play className="size-5" />
          )}
        </div>
      )}
    </div>
  )
}

function FileActions({
  file,
  onPlay,
  onDelete,
}: {
  file: LibraryFileView
  onPlay: (file: LibraryFileView) => void
  onDelete: (file: LibraryFileView) => void
}) {
  const deletable = file.source === 'local' || file.source === 'history'
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <Button variant="primary" size="sm" onClick={() => onPlay(file)}>
        {primaryIcon(file)}
        {primaryLabel(file)}
      </Button>
      {deletable ? (
        <IconButton
          label={
            file.source === 'history' ? `Remove ${file.name} from history` : `Delete ${file.name}`
          }
          variant="danger"
          size="sm"
          onClick={() => onDelete(file)}
        >
          <Trash2 className="size-3.5" />
        </IconButton>
      ) : null}
    </div>
  )
}

function EpisodeCard({
  group,
  file,
  code,
  onSelect,
}: {
  group: LibraryGroupView
  file: LibraryFileView
  code: string | null
  onSelect: () => void
}) {
  const title = episodeTitle(file, code)
  const description = file.catalogLink?.episodeDescription
  return (
    <button
      type="button"
      onClick={onSelect}
      className="group flex w-full items-start gap-4 rounded-[10px] border border-[var(--border-soft)] bg-[var(--surface-2)] p-3.5 text-left transition-[border-color,background-color] duration-150 hover:border-[var(--border-strong)] hover:bg-[var(--surface-3)]"
    >
      <FileStill group={group} file={file} className="w-[188px] sm:w-[206px]" />
      <div className="flex min-w-0 flex-1 items-start justify-between gap-3 py-0.5">
        <div className="min-w-0 flex-1">
          {code ? (
            <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[var(--accent)]">
              {code}
            </p>
          ) : null}
          <p className="mt-1 line-clamp-2 text-[15px] font-semibold leading-snug text-[var(--fg)] transition-colors group-hover:text-[var(--accent)]">
            {title}
          </p>
          {description ? (
            <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-[var(--muted)]">
              {description}
            </p>
          ) : null}
        </div>
        <span className="mt-0.5 hidden shrink-0 items-center gap-1.5 rounded-[6px] border border-[var(--border-soft)] bg-[var(--surface)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--muted)] transition-colors group-hover:border-[var(--accent)] group-hover:text-[var(--accent)] sm:inline-flex">
          {primaryLabel(file)}
          <ChevronRight className="size-3.5 transition-transform duration-150 group-hover:translate-x-0.5" />
        </span>
        <ChevronRight className="mt-1 size-4 shrink-0 text-[var(--faint)] transition-colors group-hover:text-[var(--accent)] sm:hidden" />
      </div>
    </button>
  )
}

export function LibraryItemDialog({
  group,
  files,
  onClose,
  onPlay,
  onDelete,
}: {
  group: LibraryGroupView | null
  files: LibraryFileView[]
  onClose: () => void
  onPlay: (file: LibraryFileView) => void
  onDelete: (file: LibraryFileView) => void
}) {
  const [selectedFileId, setSelectedFileId] = useState<string | null>(null)
  const [season, setSeason] = useState<number | null>(null)

  useEffect(() => {
    setSelectedFileId(null)
    const firstSeason = files[0]?.season ?? null
    setSeason(firstSeason)
    // Reset only when opening a different title.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [group?.id])

  const mediaType = group ? groupMediaType(group.kind) : 'movie'
  const isSeries = mediaType === 'series' || mediaType === 'anime'
  const episodes = useMemo(
    () =>
      [...files].sort(
        (left, right) =>
          (left.season ?? 0) - (right.season ?? 0) ||
          (left.episode ?? 0) - (right.episode ?? 0) ||
          left.displayTitle.localeCompare(right.displayTitle),
      ),
    [files],
  )
  const seasons = useMemo(
    () => [...new Set(episodes.map(file => file.season ?? 0))].sort((left, right) => left - right),
    [episodes],
  )
  const activeSeason = season != null && seasons.includes(season) ? season : (seasons[0] ?? null)
  const seasonFiles = useMemo(
    () =>
      activeSeason == null
        ? episodes
        : episodes.filter(file => (file.season ?? 0) === activeSeason),
    [activeSeason, episodes],
  )
  const selectedFile = episodes.find(file => file.id === selectedFileId) ?? null

  if (!group) return null

  return (
    <Modal
      open={group !== null}
      onOpenChange={open => {
        if (!open) onClose()
      }}
      title={group.title}
      maxWidth={1120}
      bodyClassName="max-h-[min(88vh,940px)] px-6 py-6 sm:px-7 sm:py-7"
      headless
    >
      <div className="space-y-7">
        {selectedFile ? (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3 pr-12">
              <button
                type="button"
                onClick={() => setSelectedFileId(null)}
                className="inline-flex items-center gap-1.5 rounded-[6px] border border-[var(--border-soft)] bg-[var(--surface-2)] px-3 py-1.5 text-xs font-semibold text-[var(--muted)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--fg)]"
              >
                <ArrowLeft className="size-3.5" />
                All episodes
              </button>
              <span className="text-xs text-[var(--muted)]">
                {(selectedFile.season ?? activeSeason) === 0
                  ? 'Specials'
                  : `Season ${selectedFile.season ?? activeSeason}`}
              </span>
            </div>

            <div className="flex flex-col gap-5 rounded-[10px] border border-[var(--border-soft)] bg-[var(--surface-2)] p-5 sm:flex-row sm:gap-6">
              <FileStill group={group} file={selectedFile} className="w-full sm:w-[340px]" />
              <div className="min-w-0 flex-1 space-y-3">
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[var(--accent)]">
                    {episodeCode(selectedFile) ?? 'Episode'}
                  </p>
                  <h3 className="mt-1 text-[22px] font-semibold leading-tight tracking-[-0.02em] text-[var(--fg)]">
                    {episodeTitle(selectedFile, episodeCode(selectedFile))}
                  </h3>
                </div>
                {selectedFile.catalogLink?.episodeDescription ? (
                  <p className="text-[14px] leading-6 text-[var(--muted)]">
                    {selectedFile.catalogLink.episodeDescription}
                  </p>
                ) : null}
              </div>
            </div>

            <section className="space-y-4">
              <h3 className="flex items-center gap-2 text-[20px] font-semibold tracking-[-0.02em] text-[var(--fg)]">
                <Play className="size-4 text-[var(--accent)]" />
                Playback
              </h3>
              <div className="flex flex-wrap items-center gap-4 rounded-[10px] border border-[var(--border-soft)] bg-[var(--surface-2)] px-4 py-4">
                <div className="min-w-0 flex-1">
                  <p className="line-clamp-2 text-[14px] font-semibold leading-snug text-[var(--fg)]">
                    {episodeTitle(selectedFile, episodeCode(selectedFile))}
                  </p>
                  <p className="mt-1.5 text-[11px] text-[var(--muted)]">
                    {formatBytes(selectedFile.size)} ·{' '}
                    {selectedFile.source === 'local'
                      ? 'Local file'
                      : selectedFile.source === 'stream'
                        ? 'Stream'
                        : 'History'}
                  </p>
                </div>
                <FileActions file={selectedFile} onPlay={onPlay} onDelete={onDelete} />
              </div>
            </section>
          </div>
        ) : (
          <>
            <div className="flex flex-col gap-5 pr-10 sm:flex-row sm:gap-6">
              <span className="relative block h-[216px] w-[144px] shrink-0 overflow-hidden rounded-[10px] shadow-[var(--shadow-md)]">
                <LibraryPoster group={group} files={files} />
              </span>
              <div className="min-w-0 flex-1 space-y-3">
                <h2 className="text-[24px] font-semibold leading-tight tracking-[-0.03em] text-[var(--fg)]">
                  {group.title}
                </h2>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="accent">
                    {TYPE_ICONS[mediaType]}
                    {typeLabel(mediaType)}
                  </Badge>
                  {group.linked ? <Badge tone="success">Local</Badge> : null}
                  {group.year ? (
                    <span className="text-[13px] font-medium text-[var(--muted)]">
                      {group.year}
                    </span>
                  ) : null}
                </div>
                {group.description ? (
                  <p className="line-clamp-3 text-[13px] leading-relaxed text-[var(--muted)]">
                    {group.description}
                  </p>
                ) : null}
                {group.genres.length > 0 ? (
                  <div className="flex flex-wrap gap-2">
                    {group.genres.map(genre => (
                      <Badge key={genre}>{genre}</Badge>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>

            {isSeries ? (
              <section className="space-y-4">
                <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--border-soft)] pb-4">
                  <div>
                    <h3 className="text-[20px] font-semibold tracking-[-0.02em] text-[var(--fg)]">
                      Episodes
                    </h3>
                    <p className="mt-1 text-[13px] text-[var(--muted)]">
                      {activeSeason === 0 ? 'Specials' : `Season ${activeSeason}`} ·{' '}
                      {seasonFiles.length} episode
                      {seasonFiles.length === 1 ? '' : 's'}
                    </p>
                  </div>
                  {seasons.length > 1 ? (
                    <div
                      className="flex max-w-full gap-1.5 overflow-x-auto pb-0.5"
                      aria-label="Seasons"
                    >
                      {seasons.map(value => (
                        <button
                          key={value}
                          type="button"
                          onClick={() => setSeason(value)}
                          className={cn(
                            'shrink-0 rounded-[6px] border px-3.5 py-2 text-xs font-semibold transition-colors',
                            value === activeSeason
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                              : 'border-[var(--border-soft)] text-[var(--muted)] hover:text-[var(--fg)]',
                          )}
                        >
                          {value === 0 ? 'Specials' : `Season ${value}`}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
                <div className="max-h-[560px] overflow-y-auto pr-1">
                  <div className="space-y-3">
                    {seasonFiles.map(file => (
                      <EpisodeCard
                        key={file.id}
                        group={group}
                        file={file}
                        code={episodeCode(file)}
                        onSelect={() => setSelectedFileId(file.id)}
                      />
                    ))}
                  </div>
                </div>
              </section>
            ) : (
              <section className="space-y-4">
                <h3 className="flex items-center gap-2 text-[20px] font-semibold tracking-[-0.02em] text-[var(--fg)]">
                  <Play className="size-4 text-[var(--accent)]" />
                  {files.length > 1 ? 'Files' : 'Playback'}
                </h3>
                <div className="space-y-3">
                  {files.map(file => (
                    <div
                      key={file.id}
                      className="flex flex-wrap items-center gap-4 rounded-[10px] border border-[var(--border-soft)] bg-[var(--surface-2)] px-4 py-4 transition-colors hover:border-[var(--border-strong)]"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="line-clamp-2 text-[14px] font-semibold leading-snug text-[var(--fg)]">
                          {file.displayTitle || file.name}
                        </p>
                        <p className="mt-1.5 text-[11px] text-[var(--muted)]">
                          {formatBytes(file.size)} ·{' '}
                          {file.source === 'local'
                            ? 'Local file'
                            : file.source === 'stream'
                              ? 'Stream'
                              : 'History'}
                        </p>
                      </div>
                      <FileActions file={file} onPlay={onPlay} onDelete={onDelete} />
                    </div>
                  ))}
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}
