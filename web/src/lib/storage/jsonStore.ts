type StorageKind = 'local' | 'session'

function storageFor(kind: StorageKind): Storage | null {
  if (typeof window === 'undefined') return null
  try {
    return kind === 'local' ? window.localStorage : window.sessionStorage
  } catch {
    return null
  }
}

export function readStorageItem(key: string, kind: StorageKind = 'local'): string | null {
  const storage = storageFor(kind)
  if (!storage) return null
  try {
    return storage.getItem(key)
  } catch {
    return null
  }
}

export function writeStorageItem(key: string, value: string, kind: StorageKind = 'local'): boolean {
  const storage = storageFor(kind)
  if (!storage) return false
  try {
    storage.setItem(key, value)
    return true
  } catch {
    return false
  }
}

export function removeStorageItem(key: string, kind: StorageKind = 'local'): boolean {
  const storage = storageFor(kind)
  if (!storage) return false
  try {
    storage.removeItem(key)
    return true
  } catch {
    return false
  }
}

export function readJson<T>(key: string, fallback: T, kind: StorageKind = 'local'): T {
  const raw = readStorageItem(key, kind)
  if (raw === null) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

export function writeJson(key: string, value: unknown, kind: StorageKind = 'local'): boolean {
  try {
    return writeStorageItem(key, JSON.stringify(value), kind)
  } catch {
    return false
  }
}
