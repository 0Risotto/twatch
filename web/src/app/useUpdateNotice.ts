import { useCallback, useEffect, useState } from 'react'

import { STORAGE_KEYS, updateDismissedKey } from '@/lib/config/storageKeys'
import { readStorageItem, writeStorageItem } from '@/lib/storage/jsonStore'
import { fetchLatestRelease, isNewerVersion, type ReleaseInfo } from '@/lib/updates'

import { useAppStore } from '@/store/app'

const CACHE_KEY = STORAGE_KEYS.updateCheck
const CACHE_MS = 6 * 60 * 60 * 1_000

interface CachedRelease {
  checkedAt: number
  release: ReleaseInfo | null
}

function readCache(): CachedRelease | null {
  const raw = readStorageItem(CACHE_KEY)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as CachedRelease
    if (typeof parsed.checkedAt !== 'number') return null
    return parsed
  } catch {
    return null
  }
}

function writeCache(release: ReleaseInfo | null): void {
  writeStorageItem(CACHE_KEY, JSON.stringify({ checkedAt: Date.now(), release }))
}

export function isUpdateDismissed(version: string): boolean {
  return readStorageItem(updateDismissedKey(version)) === '1'
}

export function dismissUpdate(version: string): void {
  writeStorageItem(updateDismissedKey(version), '1')
}

export function useUpdateNotice() {
  const currentVersion = useAppStore(state => state.bootstrap?.version)
  const [release, setRelease] = useState<ReleaseInfo | null>(null)
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(null)

  useEffect(() => {
    if (!currentVersion) return
    const controller = new AbortController()
    const cached = readCache()
    const fresh = cached && Date.now() - cached.checkedAt < CACHE_MS
    const candidate = fresh ? cached.release : null

    if (fresh) {
      setRelease(candidate && isNewerVersion(candidate.version, currentVersion) ? candidate : null)
    }

    const check = async () => {
      if (fresh) return
      const latest = await fetchLatestRelease(controller.signal)
      writeCache(latest)
      if (controller.signal.aborted) return
      setRelease(latest && isNewerVersion(latest.version, currentVersion) ? latest : null)
    }
    void check()
    return () => controller.abort()
  }, [currentVersion])

  const dismiss = useCallback(() => {
    if (!release) return
    dismissUpdate(release.version)
    setDismissedVersion(release.version)
  }, [release])

  return {
    release:
      release && release.version !== dismissedVersion && !isUpdateDismissed(release.version)
        ? release
        : null,
    dismiss,
  }
}
