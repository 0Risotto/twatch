/** Seconds of buffered media ahead of the current playback position. */
export function measureBufferAhead(media: HTMLMediaElement | null): number {
  if (!media) return 0
  let ahead = 0
  for (let index = 0; index < media.buffered.length; index += 1) {
    const start = media.buffered.start(index)
    const end = media.buffered.end(index)
    if (media.currentTime >= start - 0.25 && media.currentTime <= end) {
      ahead = Math.max(ahead, end - media.currentTime)
    }
  }
  return ahead
}
