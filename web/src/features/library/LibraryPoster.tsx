import { useEffect, useState } from 'react'

import type { LibraryFileView, LibraryGroupView } from '@/types/library'

import { apiPaths } from '@/lib/endpoints'

import { CoverArt } from '@/components/media/CoverArt'

export function LibraryPoster({
  group,
  files,
}: {
  group: LibraryGroupView
  files: LibraryFileView[]
}) {
  const representative =
    files.find(file => file.source === 'local' && file.media.kind === 'video') ??
    files.find(file => file.source === 'local') ??
    files.find(file => file.media.kind === 'video') ??
    files[0] ??
    null
  const canLocalThumbnail = Boolean(
    representative && representative.source === 'local' && representative.size > 0,
  )
  const [stage, setStage] = useState<'catalog' | 'local' | 'failed'>(() =>
    group.poster ? 'catalog' : canLocalThumbnail ? 'local' : 'failed',
  )
  useEffect(() => {
    setStage(group.poster ? 'catalog' : canLocalThumbnail ? 'local' : 'failed')
  }, [group.id, group.poster, group.thumbnailVersion, canLocalThumbnail])

  if (stage !== 'failed' && representative) {
    const version = `${representative.modifiedMs ?? representative.size}-${group.thumbnailVersion}`
    const localSource = apiPaths.libraryThumbnail(representative.id, version)
    if (stage === 'catalog' && group.poster) {
      return (
        <img
          src={group.poster}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setStage(canLocalThumbnail ? 'local' : 'failed')}
          className="h-full w-full object-cover"
        />
      )
    }
    if (stage === 'local' && canLocalThumbnail) {
      return (
        <img
          src={localSource}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setStage('failed')}
          className="h-full w-full object-cover"
        />
      )
    }
  }

  return <CoverArt title={group.title} className="h-full w-full" />
}
