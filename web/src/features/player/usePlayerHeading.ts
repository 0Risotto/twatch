import { useQuery } from '@tanstack/react-query'

import type { LibraryGroupsResponse } from '@/types/library'

import { api } from '@/lib/api'
import { queryKeys } from '@/lib/queryKeys'

import type { PlaybackTrack } from './playbackTrack'
import type { PlayerHeading, PlayerLibraryMatch } from './playerTitle'
import { playerHeading } from './playerTitle'

function findLibraryMatch(
  track: PlaybackTrack | null,
  groups: LibraryGroupsResponse['groups'] | undefined,
): PlayerLibraryMatch | null {
  if (!track || !groups) return null
  for (const group of groups) {
    for (const file of group.files) {
      if (track.source === 'download') {
        if (track.download && file.downloadId === track.download.id) {
          return { group, file }
        }
      } else if (track.library && file.id === track.library.id) {
        return { group, file }
      }
    }
  }
  return null
}

/**
 * Resolve the display heading shared by the player top bar, audio view, and
 * mini player. Active downloads only carry a release filename, so look up a
 * matching Library group to recover the catalog title when one is available.
 */
export function usePlayerHeading(track: PlaybackTrack | null): PlayerHeading {
  const needsLibraryMatch = Boolean(
    track && track.source === 'download' && !track.library?.catalogLink,
  )
  const libraryGroups = useQuery({
    queryKey: queryKeys.libraryGroups,
    queryFn: api.libraryGroups,
    enabled: needsLibraryMatch,
    staleTime: 10_000,
    retry: false,
  })
  return playerHeading(track, findLibraryMatch(track, libraryGroups.data?.groups))
}
