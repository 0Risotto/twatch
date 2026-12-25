import { useEffect, useMemo, useState } from 'react'

import { fetchMediaMeta, parseTranscodeMetaTarget } from './mediaMeta'

const RETRY_INITIAL_DELAY_MS = 500
const RETRY_MAX_DELAY_MS = 15_000

/** Probe the source duration so HLS event playlists do not report a growing total. */
export function useHlsDuration(source: string | null): number | null {
  const target = useMemo(() => parseTranscodeMetaTarget(source), [source])
  const targetSource = target?.source ?? null
  const targetId = target?.id ?? null
  const targetKey = targetSource && targetId ? `${targetSource}:${targetId}` : null
  const [state, setState] = useState<{ targetKey: string | null; duration: number | null }>({
    targetKey: null,
    duration: null,
  })

  useEffect(() => {
    if (!targetSource || !targetId || !targetKey) {
      setState({ targetKey: null, duration: null })
      return
    }
    const key = targetKey
    setState(previous =>
      previous.targetKey === key ? previous : { targetKey: key, duration: null },
    )
    const metaTarget = { source: targetSource, id: targetId }
    const controller = new AbortController()
    let disposed = false
    let timer = 0
    let attempt = 0

    function schedule() {
      if (disposed) return
      const delay = Math.min(RETRY_MAX_DELAY_MS, RETRY_INITIAL_DELAY_MS * 2 ** Math.min(attempt, 6))
      attempt += 1
      timer = window.setTimeout(probe, delay)
    }

    function probe() {
      if (disposed) return
      void fetchMediaMeta(metaTarget, { signal: controller.signal, requireDuration: true })
        .then(meta => {
          if (disposed) return
          if (meta?.duration != null && Number.isFinite(meta.duration) && meta.duration > 0) {
            setState({ targetKey: key, duration: meta.duration })
            return
          }
          schedule()
        })
        .catch(() => {
          schedule()
        })
    }

    probe()
    return () => {
      disposed = true
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [targetId, targetKey, targetSource])

  return state.targetKey === targetKey ? state.duration : null
}
