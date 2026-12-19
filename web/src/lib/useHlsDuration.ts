import { useEffect, useState } from 'react'

function metaUrlFor(source: string): string | null {
  const match = source.match(/^(.*)\/index\.m3u8(?:\?.*)?$/)
  return match ? `${match[1]}/meta` : null
}

/** Probe the source duration so HLS event playlists do not report a growing total. */
export function useHlsDuration(source: string | null): number | null {
  const [state, setState] = useState<{ source: string | null; duration: number | null }>({
    source: null,
    duration: null,
  })

  useEffect(() => {
    setState({ source, duration: null })
    if (!source) return
    const metaUrl = metaUrlFor(source)
    if (!metaUrl) return
    const controller = new AbortController()

    void fetch(metaUrl, { signal: controller.signal })
      .then(response => (response.ok ? response.json() : null))
      .then((body: { duration?: unknown } | null) => {
        if (controller.signal.aborted || !body) return
        const value = body.duration
        if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
          setState({ source, duration: value })
        }
      })
      .catch(() => {
        // The player still works with the growing HLS duration when metadata fails.
      })

    return () => controller.abort()
  }, [source])

  return state.source === source ? state.duration : null
}
