import { useEffect, useRef } from 'react'

import type { RefObject } from 'react'

import type { HlsAudioController, HlsAudioTrack } from './useHlsPlayback'

interface NativeAudioTrack {
  label?: string
  language?: string
  enabled: boolean
}

interface NativeAudioTrackList extends EventTarget {
  readonly length: number
  [index: number]: NativeAudioTrack
}

type MediaWithAudioTracks = HTMLMediaElement & {
  audioTracks?: NativeAudioTrackList
}

function audioTrackList(media: HTMLMediaElement): NativeAudioTrackList | null {
  return (media as MediaWithAudioTracks).audioTracks ?? null
}

export function nativeAudioTracksSupported(): boolean {
  return typeof HTMLMediaElement !== 'undefined' && 'audioTracks' in HTMLMediaElement.prototype
}

/**
 * Publish the browser's native MP4 audio tracks through the same controller
 * shape used by the HLS audio selector.  Only Safari currently enables this
 * API; Chrome/Chromium use the server-side HLS fallback instead.
 */
export function useNativeAudioTracks(
  mediaRef: RefObject<HTMLMediaElement | null>,
  enabled: boolean,
  onChange?: (controller: HlsAudioController | null) => void,
  sourceKey?: string,
) {
  const callbackRef = useRef(onChange)
  callbackRef.current = onChange

  useEffect(() => {
    const media = mediaRef.current
    if (!enabled) return
    if (!media) {
      callbackRef.current?.(null)
      return
    }
    const list = audioTrackList(media)
    if (!list || typeof list.addEventListener !== 'function') {
      callbackRef.current?.(null)
      return
    }

    const publish = () => {
      const tracks: NativeAudioTrack[] = Array.from(
        { length: list.length },
        (_, index) => list[index],
      )
      if (tracks.length < 2) {
        callbackRef.current?.(null)
        return
      }
      const selected = tracks.findIndex(track => track.enabled)
      const controllerTracks: HlsAudioTrack[] = tracks.map((track, index) => ({
        id: index,
        name: track.label || track.language || `Audio ${index + 1}`,
        lang: track.language ?? '',
        default: track.enabled,
      }))
      callbackRef.current?.({
        tracks: controllerTracks,
        selected: selected >= 0 ? selected : null,
        select: (id: number) => {
          for (let index = 0; index < list.length; index += 1) {
            list[index].enabled = index === id
          }
          publish()
        },
      })
    }

    const onLoaded = () => publish()
    media.addEventListener('loadedmetadata', onLoaded)
    list.addEventListener('change', publish)
    list.addEventListener('addtrack', publish)
    list.addEventListener('removetrack', publish)
    if (media.readyState >= 1) publish()

    return () => {
      media.removeEventListener('loadedmetadata', onLoaded)
      list.removeEventListener('change', publish)
      list.removeEventListener('addtrack', publish)
      list.removeEventListener('removetrack', publish)
      callbackRef.current?.(null)
    }
  }, [enabled, mediaRef, sourceKey])
}
