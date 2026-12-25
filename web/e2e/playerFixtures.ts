import { execFile } from 'node:child_process'
import { access, mkdir } from 'node:fs/promises'
import { promisify } from 'node:util'

import { E2E_DOWNLOADS } from './support/env'

const run = promisify(execFile)

const E2E_CACHE = E2E_DOWNLOADS

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

export async function ffmpegAvailable(): Promise<boolean> {
  try {
    await run('ffmpeg', ['-version'])
    return true
  } catch {
    return false
  }
}

export async function ensureFixtures(): Promise<void> {
  await mkdir(E2E_CACHE, { recursive: true })
  const fixtures = [
    {
      name: 'E2E.Direct.mp4',
      args: [
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=192x108:rate=15',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:sample_rate=44100',
        '-t',
        '22',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-shortest',
      ],
    },
    {
      name: 'E2E.Multi.Audio.mkv',
      args: [
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=192x108:rate=15',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:sample_rate=44100',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=880:sample_rate=44100',
        '-map',
        '0:v',
        '-map',
        '1:a',
        '-map',
        '2:a',
        '-t',
        '4',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-metadata:s:a:0',
        'language=eng',
        '-metadata:s:a:1',
        'language=jpn',
        '-shortest',
      ],
    },
    {
      name: 'E2E.Show.S01E01.mp4',
      args: [
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=160x90:rate=10',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:sample_rate=44100',
        '-t',
        '2',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-shortest',
      ],
    },
    {
      name: 'E2E.Show.S01E02.mp4',
      args: [
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=160x90:rate=10',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=660:sample_rate=44100',
        '-t',
        '2',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-shortest',
      ],
    },
  ]
  for (const fixture of fixtures) {
    const path = `${E2E_CACHE}/${fixture.name}`
    if (await exists(path)) continue
    await run('ffmpeg', ['-y', '-loglevel', 'error', ...fixture.args, path])
  }
}
