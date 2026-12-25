export function parsePageLocator(locator: string | undefined): number | null {
  if (!locator?.startsWith('page:')) return null
  const page = Number(locator.slice(5))
  return Number.isFinite(page) ? page : null
}

export function pageFromLocator(locator: string | undefined): number {
  const page = parsePageLocator(locator)
  return page !== null && page > 0 ? page : 1
}

export function pageLocator(page: number): string {
  return `page:${page}`
}
