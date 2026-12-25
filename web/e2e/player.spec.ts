import { expect, type Page, test } from '@playwright/test'

import { ensureFixtures, ffmpegAvailable } from './playerFixtures'
import { E2E_TOKEN } from './support/env'

async function sliderMax(page: Page): Promise<number> {
  return page
    .locator('[role="slider"][aria-label="Seek"]')
    .first()
    .evaluate(element => Number(element.getAttribute('aria-valuemax')))
}

async function libraryEntry(page: Page, name: string) {
  await page.goto('/library')
  await Promise.all([
    page.waitForResponse(
      response => response.url().includes('/api/library/rescan') && response.ok(),
    ),
    page.getByRole('button', { name: /rescan/i }).click(),
  ])
  const response = await page.request.get('/api/library')
  expect(response.status()).toBe(200)
  const entries = (await response.json()) as Array<{ id: string; name: string }>
  const entry = entries.find(item => item.name === name)
  expect(entry, `library entry for ${name}`).toBeTruthy()
  return entry!
}

test.beforeEach(async ({ page }) => {
  await page.goto(`/?token=${E2E_TOKEN}`)
  await expect(page).toHaveTitle(/twatch/i)
})

test('plays a local MP4, persists progress, resumes, and exposes player overlays', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'desktop player coverage')
  if (!(await ffmpegAvailable())) test.skip(true, 'ffmpeg is required for video fixtures')
  await ensureFixtures()
  const entry = await libraryEntry(page, 'E2E.Direct.mp4')

  await page.goto(`/player?library=${encodeURIComponent(entry.id)}`)
  await expect(page.getByRole('heading', { name: 'E2E Direct' })).toBeVisible()
  const partyHandle = page.getByRole('button', { name: 'Watch party' })
  await expect(partyHandle).toBeVisible()
  const handleBox = await partyHandle.boundingBox()
  const viewport = page.viewportSize()
  expect(handleBox).toBeTruthy()
  expect(viewport).toBeTruthy()
  expect(handleBox!.x + handleBox!.width).toBeGreaterThan(viewport!.width - 4)
  expect(Math.abs(handleBox!.y + handleBox!.height / 2 - viewport!.height / 2)).toBeLessThan(80)
  await partyHandle.click()
  await expect(page.getByText('Watch together')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByText('Watch together')).not.toBeVisible()
  await page.waitForFunction(() => {
    const video = document.querySelector('video')
    return Boolean(video && video.readyState >= 1)
  })
  await page.getByRole('button', { name: 'Playback settings' }).click()
  const speedSlider = page.getByRole('slider', { name: 'Playback speed' })
  await speedSlider.focus()
  for (let step = 0; step < 8; step += 1) await page.keyboard.press('ArrowRight')
  await expect
    .poll(() => page.locator('video').evaluate(video => (video as HTMLVideoElement).playbackRate))
    .toBe(3)
  await page.getByRole('button', { name: 'Playback settings' }).click()
  const play = page.getByRole('button', { name: 'Play', exact: true }).first()
  if (await play.isVisible().catch(() => false)) await play.click()
  await page.waitForFunction(
    () => {
      const video = document.querySelector('video')
      return Boolean(video && video.currentTime > 6.2)
    },
    undefined,
    { timeout: 15_000 },
  )
  const pause = page.getByRole('button', { name: 'Pause' }).first()
  if (await pause.isVisible().catch(() => false)) await pause.click()
  await expect
    .poll(async () => {
      const response = await page.request.get('/api/library')
      const entries = (await response.json()) as Array<{
        id: string
        resumePosition: number | null
      }>
      return entries.find(item => item.id === entry.id)?.resumePosition ?? 0
    })
    .toBeGreaterThan(6)

  await page.goto(`/player?library=${encodeURIComponent(entry.id)}`)
  await expect(page.getByText('Resumed playback')).toBeVisible({ timeout: 10_000 })
  await expect
    .poll(() => page.locator('video').evaluate(video => (video as HTMLVideoElement).playbackRate))
    .toBe(3)
  await page.getByRole('button', { name: 'Start over' }).click()
  await expect(page.getByText('Resumed playback')).not.toBeVisible()
  await page.locator('video').evaluate(video => (video as HTMLVideoElement).pause())

  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: '?' })))
  await expect(page.getByRole('heading', { name: 'Player shortcuts' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('heading', { name: 'Player shortcuts' })).not.toBeVisible()

  await page.evaluate(() => window.localStorage.setItem('twatch.player-diagnostics', '1'))
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd' })))
  const diagnostics = page.getByRole('status', { name: 'Playback diagnostics' })
  await expect(diagnostics).toBeVisible()
  await expect(diagnostics).toContainText('first frame')
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd' })))
  await expect(diagnostics).not.toBeVisible()

  await page.getByRole('button', { name: 'Subtitles' }).click()
  await page.locator('input[type="file"]').setInputFiles({
    name: 'e2e.en.srt',
    mimeType: 'application/x-subrip',
    buffer: Buffer.from('1\n00:00:00,000 --> 00:00:02,000\nHello from E2E\n'),
  })
  await expect(page.getByRole('button', { name: 'Remove e2e.en.srt' })).toBeVisible()

  await page.getByRole('button', { name: 'Playback settings' }).click()
  await expect(page.getByText('Background', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Solid', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Solid', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
})

test('exposes audio and quality menus for HLS playback', async ({ page, isMobile }) => {
  test.skip(isMobile, 'desktop player coverage')
  if (!(await ffmpegAvailable())) test.skip(true, 'ffmpeg is required for video fixtures')
  await ensureFixtures()
  const entry = await libraryEntry(page, 'E2E.Multi.Audio.mkv')

  await page.route('**/api/transcode/library/*/index.m3u8*', async route => {
    const response = await route.fetch()
    let body = await response.text()
    const lines = body.split('\n')
    const index = lines.findIndex(line => line.startsWith('#EXT-X-STREAM-INF'))
    if (index >= 0 && !body.includes('RESOLUTION=1920x1080')) {
      lines.splice(index, 0, '#EXT-X-STREAM-INF:BANDWIDTH=9000000,RESOLUTION=1920x1080', 'v0.m3u8')
      body = lines.join('\n')
    }
    await route.fulfill({ response, body })
  })

  await page.goto(`/player?library=${encodeURIComponent(entry.id)}`)
  await expect(page.getByRole('heading', { name: 'E2E Multi Audio' })).toBeVisible()
  await page.waitForFunction(() => {
    const video = document.querySelector('video')
    return Boolean(video && video.readyState >= 1)
  })
  await page.waitForTimeout(1500)
  await page.getByRole('button', { name: 'Playback settings' }).click()
  await expect(page.getByRole('button', { name: 'Audio track English' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Audio track Japanese' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Quality Auto' })).toBeVisible()
  await expect(page.getByRole('button', { name: /Quality 1080p/ })).toBeVisible()
  await page.getByRole('button', { name: 'Audio track Japanese' }).click()
  await expect(page.getByRole('button', { name: 'Playback settings' })).toBeVisible()
})

test('falls back to compatibility HLS when direct MP4 playback fails', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'desktop player coverage')
  if (!(await ffmpegAvailable())) test.skip(true, 'ffmpeg is required for video fixtures')
  await ensureFixtures()
  const entry = await libraryEntry(page, 'E2E.Direct.mp4')

  await page.goto(`/player?library=${encodeURIComponent(entry.id)}`)
  await expect(page.getByRole('heading', { name: 'E2E Direct' })).toBeVisible()
  await page.waitForFunction(() => {
    const video = document.querySelector('video')
    return Boolean(video && video.readyState >= 1)
  })
  await page.locator('video').evaluate(video => video.dispatchEvent(new Event('error')))
  await expect(page.getByText(/switching to compatibility mode/i)).toBeVisible({
    timeout: 15_000,
  })
  await page.waitForFunction(
    () => {
      const video = document.querySelector('video')
      return Boolean(video && video.readyState >= 2 && !video.error)
    },
    undefined,
    { timeout: 20_000 },
  )
})

test('auto-advances a linked local episode queue through next-up', async ({ page, isMobile }) => {
  test.skip(isMobile, 'desktop player coverage')
  if (!(await ffmpegAvailable())) test.skip(true, 'ffmpeg is required for video fixtures')
  test.setTimeout(45_000)
  await ensureFixtures()
  const show = {
    id: 'e2e-local-show',
    pluginId: 'e2e.catalog',
    type: 'series',
    title: 'E2E Local Show',
    year: 2026,
    episodes: [
      {
        id: 'e2e-ep-1',
        title: 'First Episode',
        season: 1,
        episode: 1,
        description: 'First episode overview.',
      },
      {
        id: 'e2e-ep-2',
        title: 'Second Episode',
        season: 1,
        episode: 2,
        description: 'Second episode overview.',
      },
    ],
  }
  for (const [filename, episodeId] of [
    ['E2E.Show.S01E01.mp4', 'e2e-ep-1'],
    ['E2E.Show.S01E02.mp4', 'e2e-ep-2'],
  ] as const) {
    const response = await page.request.post('/api/catalog/origin', {
      data: {
        url: `magnet:e2e-${episodeId}`,
        filename,
        episodeId,
        item: show,
      },
    })
    expect(response.status()).toBe(200)
  }
  await libraryEntry(page, 'E2E.Show.S01E01.mp4')
  const entriesResponse = await page.request.get('/api/library')
  const entries = (await entriesResponse.json()) as Array<{ id: string; name: string }>
  const first = entries.find(item => item.name === 'E2E.Show.S01E01.mp4')!
  const second = entries.find(item => item.name === 'E2E.Show.S01E02.mp4')!

  await page.goto(`/player?library=${encodeURIComponent(first.id)}`)
  await expect(page.getByRole('heading', { name: 'E2E Local Show' })).toBeVisible()
  await expect(page.getByText('S01E01 · First Episode')).toBeVisible()
  await page.waitForFunction(() => {
    const video = document.querySelector('video')
    return Boolean(video && video.readyState >= 1)
  })
  const playlist = page.getByRole('button', { name: 'Playlist', exact: true })
  await expect(playlist).toBeVisible()
  await playlist.click()
  await expect(page.getByText('Second episode overview.')).toBeVisible()
  await playlist.click()

  await page.locator('video').evaluate(video => video.dispatchEvent(new Event('ended')))
  await expect(page.getByText(/Up next/)).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`/player\\?library=${encodeURIComponent(second.id)}`), {
    timeout: 15_000,
  })
  await expect(page.getByRole('heading', { name: 'E2E Local Show' })).toBeVisible()
  await expect(page.getByText('S01E02 · Second Episode')).toBeVisible()
})

test('recovers the fixed HLS duration after a partial metadata response', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'desktop player coverage')
  if (!(await ffmpegAvailable())) test.skip(true, 'ffmpeg is required for video fixtures')
  test.setTimeout(45_000)
  await ensureFixtures()
  const entry = await libraryEntry(page, 'E2E.Long.HLS.mkv')

  let metaRequests = 0
  await page.route('**/api/transcode/library/*/meta', async route => {
    metaRequests += 1
    if (metaRequests === 1) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ duration: null, audioTracks: [], chapters: [] }),
      })
      return
    }
    await route.continue()
  })

  await page.goto(`/player?library=${encodeURIComponent(entry.id)}`)
  await expect(page.getByRole('heading', { name: 'E2E Long HLS' })).toBeVisible()
  await expect.poll(() => metaRequests, { timeout: 10_000 }).toBeGreaterThanOrEqual(2)
  await expect.poll(() => sliderMax(page), { timeout: 15_000 }).toBeGreaterThanOrEqual(11)

  const fixed = await sliderMax(page)
  expect(fixed).toBeLessThanOrEqual(13)
  await page.waitForTimeout(2_000)
  expect(await sliderMax(page)).toBe(fixed)
})

test('lists embedded bitmap subtitles and burns the selected stream into HLS', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'desktop player coverage')
  if (!(await ffmpegAvailable())) test.skip(true, 'ffmpeg is required for video fixtures')
  test.setTimeout(45_000)
  await ensureFixtures()
  const entry = await libraryEntry(page, 'E2E.Bitmap.Subtitle.mkv')
  const playlists: string[] = []
  page.on('request', request => {
    if (request.url().includes('/api/transcode/library/') && request.url().includes('index.m3u8')) {
      playlists.push(request.url())
    }
  })

  await page.goto(`/player?library=${encodeURIComponent(entry.id)}`)
  await expect(page.getByRole('heading', { name: 'E2E Bitmap Subtitle' })).toBeVisible()
  await expect
    .poll(() => playlists.some(url => url.includes('subtitleStream=2')), { timeout: 20_000 })
    .toBe(true)
  await page.waitForFunction(
    () => {
      const video = document.querySelector('video')
      return Boolean(video && video.readyState >= 2 && !video.error)
    },
    undefined,
    { timeout: 20_000 },
  )

  await page.mouse.move(400, 200)
  await page.getByRole('button', { name: 'Subtitles' }).click()
  await expect(page.getByRole('button', { name: 'English', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Off', exact: true })).toBeVisible()

  const beforeOff = playlists.length
  await page.getByRole('button', { name: 'Off', exact: true }).click()
  await expect
    .poll(
      () =>
        playlists
          .slice(beforeOff)
          .some(url => url.includes('index.m3u8') && !url.includes('subtitleStream=')),
      { timeout: 15_000 },
    )
    .toBe(true)
})

test('double-tap seeks in mobile touch mode', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'mobile gesture coverage')
  if (!(await ffmpegAvailable())) test.skip(true, 'ffmpeg is required for video fixtures')
  await ensureFixtures()
  const entry = await libraryEntry(page, 'E2E.Direct.mp4')

  await page.goto(`/player?library=${encodeURIComponent(entry.id)}`)
  await expect(page.getByRole('heading', { name: 'E2E Direct' })).toBeVisible()
  await page.waitForFunction(() => {
    const video = document.querySelector('video')
    return Boolean(video && video.readyState >= 1)
  })
  await page.waitForTimeout(500)
  const box = await page.locator('.player-stage').boundingBox()
  expect(box).toBeTruthy()
  const x = box!.x + box!.width * 0.8
  const y = box!.y + box!.height * 0.5
  await page.touchscreen.tap(x, y)
  await page.touchscreen.tap(x, y)
  await expect(page.getByText('+10s')).toBeVisible({ timeout: 3_000 })
})
