import { execFile } from 'node:child_process'
import { access, mkdir, writeFile } from 'node:fs/promises'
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

function pgsSegment(pts: number, type: number, payload: Buffer): Buffer {
  const header = Buffer.alloc(13)
  header.write('PG', 0, 'ascii')
  header.writeUInt32BE(pts, 2)
  header.writeUInt32BE(0, 6)
  header.writeUInt8(type, 10)
  header.writeUInt16BE(payload.length, 11)
  return Buffer.concat([header, payload])
}

function pgsPcs(pts: number, composition: number, state: number, object: boolean): Buffer {
  const payload = Buffer.alloc(object ? 19 : 11)
  payload.writeUInt16BE(192, 0)
  payload.writeUInt16BE(108, 2)
  payload.writeUInt8(10, 4)
  payload.writeUInt16BE(composition, 5)
  payload.writeUInt8(state, 7)
  payload.writeUInt8(0, 8)
  payload.writeUInt8(0, 9)
  payload.writeUInt8(object ? 1 : 0, 10)
  if (object) {
    payload.writeUInt16BE(0, 11)
    payload.writeUInt8(0, 13)
    payload.writeUInt8(0, 14)
    payload.writeUInt16BE(16, 15)
    payload.writeUInt16BE(80, 17)
  }
  return pgsSegment(pts, 0x16, payload)
}

function pgsWds(pts: number): Buffer {
  const payload = Buffer.alloc(10)
  payload.writeUInt8(1, 0)
  payload.writeUInt8(0, 1)
  payload.writeUInt16BE(16, 2)
  payload.writeUInt16BE(80, 4)
  payload.writeUInt16BE(16, 6)
  payload.writeUInt16BE(12, 8)
  return pgsSegment(pts, 0x17, payload)
}

function pgsPds(pts: number): Buffer {
  const payload = Buffer.alloc(12)
  payload.writeUInt8(0, 0)
  payload.writeUInt8(0, 1)
  // Palette index 0 is transparent; index 1 is opaque white.
  payload.set([0, 16, 128, 128, 0, 1, 235, 128, 128, 255], 2)
  return pgsSegment(pts, 0x14, payload)
}

function pgsOds(pts: number): Buffer {
  const rows = Buffer.from(Array.from({ length: 12 }, () => [0x00, 0x90, 0x01, 0x00, 0x00]).flat())
  const payloadLength = 7 + 4 + rows.length
  const payload = Buffer.alloc(payloadLength)
  payload.writeUInt16BE(0, 0)
  payload.writeUInt8(0, 2)
  payload.writeUInt8(0xc0, 3)
  payload.writeUIntBE(4 + rows.length, 4, 3)
  payload.writeUInt16BE(16, 7)
  payload.writeUInt16BE(12, 9)
  rows.copy(payload, 11)
  return pgsSegment(pts, 0x15, payload)
}

async function ensurePgsSubtitle(): Promise<string> {
  const path = `${E2E_CACHE}/E2E.Bitmap.Subtitle.sup`
  const start = 90_000
  const end = 90_000 * 3
  const data = Buffer.concat([
    pgsPcs(start, 1, 0x80, true),
    pgsWds(start),
    pgsPds(start),
    pgsOds(start),
    pgsSegment(start, 0x80, Buffer.alloc(0)),
    pgsPcs(end, 2, 0x00, false),
    pgsSegment(end, 0x80, Buffer.alloc(0)),
  ])
  await writeFile(path, data)
  return path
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
  const pgsPath = await ensurePgsSubtitle()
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
      name: 'E2E.Long.HLS.mkv',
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
        '12',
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
      name: 'E2E.Bitmap.Subtitle.mkv',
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
        'sup',
        '-i',
        pgsPath,
        '-t',
        '4',
        '-map',
        '0:v',
        '-map',
        '1:a',
        '-map',
        '2:s',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-c:s',
        'copy',
        '-metadata:s:s:0',
        'language=eng',
        '-disposition:s:0',
        'default',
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
