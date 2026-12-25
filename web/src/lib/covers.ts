import { useEffect, useState } from 'react'

import type { CoverInfo } from '@/types/api'

import { api } from './api'
import { STORAGE_KEYS } from './config/storageKeys'
import { mediaKind } from './fileKinds'
import { readStorageItem, writeStorageItem } from './storage/jsonStore'

interface CacheEntry {
  value: CoverInfo | null
  expiresAt: number
}

const STORAGE_KEY = STORAGE_KEYS.coverCache
const COVER_TTL_MS = 7 * 24 * 60 * 60 * 1000
const MISS_TTL_MS = 60 * 60 * 1000
const MAX_CACHE_ENTRIES = 250

const cache = new Map<string, CacheEntry>()
const listeners = new Map<string, Set<() => void>>()
const queue = new Map<string, { title: string; kind: string }>()
let timer: ReturnType<typeof setTimeout> | null = null
let hydrated = false

function keyFor(title: string): string {
  return title.trim().toLowerCase()
}

function pruneCache() {
  const now = Date.now()
  for (const [key, entry] of cache) {
    if (entry.expiresAt <= now) cache.delete(key)
  }
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
}

function hydrate() {
  if (hydrated) return
  hydrated = true
  try {
    const raw = readStorageItem(STORAGE_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw) as Record<string, CacheEntry>
    if (!parsed || typeof parsed !== 'object') return
    for (const [key, entry] of Object.entries(parsed)) {
      if (
        entry &&
        typeof entry.expiresAt === 'number' &&
        entry.expiresAt > Date.now() &&
        (entry.value === null || typeof entry.value === 'object')
      ) {
        cache.set(key, entry)
      }
    }
    pruneCache()
  } catch {
    // Corrupt or unavailable storage just means an empty cache.
  }
}

function persist() {
  const entries = [...cache.entries()].filter(([, entry]) => entry.expiresAt > Date.now())
  writeStorageItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)))
}

function getCached(key: string): { hit: boolean; value: CoverInfo | null } {
  hydrate()
  const entry = cache.get(key)
  if (!entry) return { hit: false, value: null }
  if (entry.expiresAt <= Date.now()) {
    cache.delete(key)
    return { hit: false, value: null }
  }
  return { hit: true, value: entry.value }
}

function setCached(key: string, value: CoverInfo | null, ttl: number) {
  cache.delete(key)
  cache.set(key, { value, expiresAt: Date.now() + ttl })
  pruneCache()
  notify(key)
}

function notify(key: string) {
  for (const listener of listeners.get(key) ?? []) listener()
}

function schedule() {
  if (timer) return
  timer = setTimeout(() => {
    timer = null
    void flush()
  }, 80)
}

async function flush() {
  const entries = [...queue.entries()].slice(0, 40)
  queue.clear()
  if (entries.length === 0) return

  try {
    const covers = await api.covers(entries.map(([, item]) => item))
    for (const cover of covers) {
      const key = keyFor(cover.query)
      setCached(key, cover, COVER_TTL_MS)
    }
    for (const [key] of entries) {
      if (!cache.has(key)) {
        setCached(key, null, MISS_TTL_MS)
      }
    }
    persist()
  } catch {
    // Do not permanently negative-cache transient provider/network failures.
    for (const [key] of entries) notify(key)
  }
  if (queue.size > 0) schedule()
}

/** Batched, deduplicated cover lookup. Covers are optional decoration. */
export function useCover(
  title: string | null | undefined,
  kind?: string,
  enabled = true,
): CoverInfo | null {
  const clean = title?.trim() ?? ''
  const resolvedKind = kind ?? (clean ? mediaKind(clean) : '')
  const key = keyFor(clean)
  const [cover, setCover] = useState<CoverInfo | null>(() => getCached(key).value)

  useEffect(() => {
    if (!clean || !enabled) {
      setCover(getCached(key).value)
      return
    }
    const cached = getCached(key)
    if (cached.hit) {
      setCover(cached.value)
      return
    }

    const listener = () => setCover(getCached(key).value)
    const set = listeners.get(key) ?? new Set<() => void>()
    set.add(listener)
    listeners.set(key, set)
    queue.set(key, { title: clean, kind: resolvedKind })
    schedule()

    return () => {
      set.delete(listener)
      if (set.size === 0) listeners.delete(key)
    }
  }, [clean, enabled, key, resolvedKind])

  return cover
}
