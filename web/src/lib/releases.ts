import { releaseTagUrl } from './config/links'
import { parseVersion } from './updates'

export interface ReleaseNote {
  version: string
  tag: string
  markdown: string
  url: string
}

const releaseSources = import.meta.glob('../content/releases/v*.md', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

function versionFromPath(path: string): string | null {
  const match = /v(\d+\.\d+\.\d+)\.md$/.exec(path)
  return match?.[1] ?? null
}

function compareVersions(left: string, right: string): number {
  const a = parseVersion(left) ?? [0, 0, 0]
  const b = parseVersion(right) ?? [0, 0, 0]
  return b[0] - a[0] || b[1] - a[1] || b[2] - a[2]
}

export const RELEASE_NOTES: ReleaseNote[] = Object.entries(releaseSources)
  .flatMap(([path, markdown]) => {
    const version = versionFromPath(path)
    if (!version) return []
    return [
      {
        version,
        tag: `v${version}`,
        markdown,
        url: releaseTagUrl(version),
      },
    ]
  })
  .sort((left, right) => compareVersions(left.version, right.version))

export function currentReleaseVersion(currentVersion?: string | null): string | null {
  const parsed = currentVersion ? parseVersion(currentVersion) : null
  if (!parsed) return null
  return `${parsed[0]}.${parsed[1]}.${parsed[2]}`
}
