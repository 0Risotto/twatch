import { LATEST_RELEASE_API_URL } from './config/links'

export interface ReleaseInfo {
  version: string
  url: string
  name: string
}

export function parseVersion(value: string): [number, number, number] | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(value.trim())
  if (!match) return null
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

export function isNewerVersion(candidate: string, current: string): boolean {
  const next = parseVersion(candidate)
  const installed = parseVersion(current)
  if (!next || !installed) return false
  for (let index = 0; index < 3; index += 1) {
    if (next[index] > installed[index]) return true
    if (next[index] < installed[index]) return false
  }
  return false
}

export async function fetchLatestRelease(signal?: AbortSignal): Promise<ReleaseInfo | null> {
  try {
    const response = await fetch(LATEST_RELEASE_API_URL, {
      signal,
      headers: { Accept: 'application/vnd.github+json' },
    })
    if (!response.ok) return null
    const data = (await response.json()) as {
      tag_name?: unknown
      html_url?: unknown
      name?: unknown
    }
    if (typeof data.tag_name !== 'string' || typeof data.html_url !== 'string') return null
    const version = parseVersion(data.tag_name)
    if (!version) return null
    return {
      version: `${version[0]}.${version[1]}.${version[2]}`,
      url: data.html_url,
      name: typeof data.name === 'string' ? data.name : data.tag_name,
    }
  } catch {
    return null
  }
}
