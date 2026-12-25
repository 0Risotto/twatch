/** Return an Error's message, or the caller's fallback for non-Error values. */
export function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback
}
