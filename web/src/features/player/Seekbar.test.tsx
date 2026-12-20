import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useAppStore } from '@/store/app'

import { PlayerClock } from './playerClock'
import { Seekbar } from './Seekbar'

import { withMedia } from '@/test/fixtures'

function seekAt(percent: number) {
  const slider = screen.getByRole('slider', { name: 'Seek' })
  slider.getBoundingClientRect = () =>
    ({
      left: 0,
      width: 100,
      right: 100,
      top: 0,
      bottom: 6,
      height: 6,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect
  fireEvent.pointerDown(slider, { clientX: percent, pointerId: 1 })
  fireEvent.pointerUp(slider, { clientX: percent, pointerId: 1 })
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  useAppStore.setState({ downloads: [] })
})

describe('Seekbar', () => {
  it('limits seeking to the downloaded range while a stream is incomplete', () => {
    useAppStore.setState({
      downloads: [
        withMedia({
          id: 5,
          torrentId: 1,
          torrentName: 'Movie',
          label: 'Movie.mp4',
          fileNames: ['Movie.mp4'],
          url: 'magnet:test',
          progress: 0.5,
          speed: 0,
          uploadSpeed: 0,
          peers: 1,
          totalSize: 100,
          downloaded: 50,
          etaSeconds: 10,
          isStreaming: true,
          state: 'streaming',
          streamPath: '/api/stream/1/0',
          subtitles: [],
          error: null,
          fileIndex: 0,
          queue: [],
          resumePosition: null,
        }),
      ],
    })
    const onSeek = vi.fn()
    render(
      <Seekbar
        clock={new PlayerClock()}
        duration={100}
        downloadId={5}
        fullyDownloaded={false}
        onSeek={onSeek}
      />,
    )

    seekAt(75)
    expect(onSeek).toHaveBeenCalledWith(50)
  })

  it('shows only a timestamp tooltip on hover', async () => {
    const onSeek = vi.fn()
    render(<Seekbar clock={new PlayerClock()} duration={100} onSeek={onSeek} />)

    const slider = screen.getByRole('slider', { name: 'Seek' })
    slider.getBoundingClientRect = () =>
      ({
        left: 0,
        width: 100,
        right: 100,
        top: 0,
        bottom: 6,
        height: 6,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect
    fireEvent.pointerMove(slider, { clientX: 50 })

    expect(await screen.findByText('0:50')).toBeInTheDocument()
    await waitFor(() => expect(slider.querySelector('img')).toBeNull())
    expect(screen.queryByText(/no frame/i)).not.toBeInTheDocument()
  })

  it('allows seeking anywhere once fully downloaded', () => {
    useAppStore.setState({
      downloads: [
        withMedia({
          id: 6,
          torrentId: 1,
          torrentName: 'Movie',
          label: 'Movie.mp4',
          fileNames: ['Movie.mp4'],
          url: 'magnet:test',
          progress: 1,
          speed: 0,
          uploadSpeed: 0,
          peers: 0,
          totalSize: 100,
          downloaded: 100,
          etaSeconds: null,
          isStreaming: true,
          state: 'completed',
          complete: true,
          streamPath: '/api/stream/1/0',
          subtitles: [],
          error: null,
          fileIndex: 0,
          queue: [],
          resumePosition: null,
        }),
      ],
    })
    const onSeek = vi.fn()
    render(
      <Seekbar
        clock={new PlayerClock()}
        duration={100}
        downloadId={6}
        fullyDownloaded={false}
        onSeek={onSeek}
      />,
    )

    seekAt(75)
    expect(onSeek).toHaveBeenCalledWith(75)
  })
})
