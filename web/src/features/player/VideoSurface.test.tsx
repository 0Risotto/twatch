import { fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { VideoSurface } from './VideoSurface'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('VideoSurface autoplay', () => {
  it('does not restart playback when buffering recovers after a pause', () => {
    const play = vi
      .spyOn(HTMLMediaElement.prototype, 'play')
      .mockImplementation(() => Promise.resolve())
    const { container } = render(<VideoSurface source="/api/stream/7/0" autoPlay />)
    const video = container.querySelector('video') as HTMLVideoElement

    fireEvent(video, new Event('canplay'))
    expect(play).toHaveBeenCalledTimes(1)

    fireEvent(video, new Event('pause'))
    fireEvent(video, new Event('canplay'))
    fireEvent(video, new Event('canplay'))
    expect(play).toHaveBeenCalledTimes(1)
  })

  it('cancels pending autoplay when the user pauses before readiness', () => {
    const play = vi
      .spyOn(HTMLMediaElement.prototype, 'play')
      .mockImplementation(() => Promise.resolve())
    const { container } = render(<VideoSurface source="/api/stream/7/0" autoPlay />)
    const video = container.querySelector('video') as HTMLVideoElement

    fireEvent(video, new Event('twatch:userpause'))
    fireEvent(video, new Event('loadeddata'))
    fireEvent(video, new Event('canplay'))
    expect(play).not.toHaveBeenCalled()
  })
})
