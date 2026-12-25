import { useEffect, useState } from 'react'

import { fetchMediaMeta, parseTranscodeMetaTarget } from './mediaMeta'

/** Probe the source duration so HLS event playlists do not report a growing total. */
export function useHlsDuration(source: string | null): number | null {
  const [state, setState] = useState<{ source: string | null; duration: number | null }>({
    source: null,
    duration: null,
  })

  useEffect(() => {
    setState({ source, duration: null })
    const target = parseTranscodeMetaTarget(source)
    if (!target) return
    let active = true
    void fetchMediaMeta(target).then(meta => {
      if (!active || !meta?.duration) return
      setState({ source, duration: meta.duration })
    })
    return () => {
      active = false
    }
  }, [source])

  return state.source === source ? state.duration : null
}
