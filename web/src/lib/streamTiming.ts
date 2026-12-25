/** Shared client timings that must stay aligned with server lease TTLs. */
export const TRANSCODE_LEASE_INTERVAL_MS = 20_000
export const DOWNLOAD_HEARTBEAT_INTERVAL_MS = 30_000
export const PREPARE_TIMEOUT_MS = 30_000

const PREPARE_BASE_DELAYS_MS = [150, 150, 150, 150, 250, 400, 650, 1_000, 1_500] as const

/** Jittered exponential-ish backoff for waiting on stream preparation. */
export function preparePollDelay(attempt: number, jitter = Math.random()): number {
  const safeJitter = Number.isFinite(jitter) ? Math.min(1, Math.max(0, jitter)) : 0.5
  const index = Math.min(Math.max(attempt, 0), PREPARE_BASE_DELAYS_MS.length - 1)
  const base = PREPARE_BASE_DELAYS_MS[index]
  return Math.round(base * (0.85 + safeJitter * 0.3))
}
