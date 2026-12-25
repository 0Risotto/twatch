import { parsePageLocator } from './locator'
import type { TocEntry } from './types'

export interface TocNode extends TocEntry {
  children: TocNode[]
}

export function buildTocTree(entries: TocEntry[]): TocNode[] {
  const roots: TocNode[] = []
  const stack: TocNode[] = []

  for (const entry of entries) {
    const node: TocNode = { ...entry, children: [] }
    while (stack.length > 0 && stack[stack.length - 1].depth >= node.depth) stack.pop()
    const parent = stack[stack.length - 1]
    if (parent) parent.children.push(node)
    else roots.push(node)
    stack.push(node)
  }

  return roots
}

export function findAncestorIds(
  nodes: TocNode[],
  id: string,
  path: string[] = [],
): string[] | null {
  for (const node of nodes) {
    if (node.id === id) return path
    const nested = findAncestorIds(node.children, id, [...path, node.id])
    if (nested !== null) return nested
  }
  return null
}

export function findTocEntryByHref(toc: TocEntry[], href: string): TocEntry | undefined {
  const normalized = href.split('#')[0]
  return toc.find(item => item.locator.split('#')[0] === normalized)
}

export function chapterForHref(toc: TocEntry[], href: string): string | undefined {
  return findTocEntryByHref(toc, href)?.label
}

export function activePdfTocId(toc: TocEntry[], locator: string): string | null {
  if (toc.length === 0) return null
  const current = parsePageLocator(locator)
  if (current === null) return null
  const candidates = toc
    .map((item, index) => ({
      item,
      index,
      page: parsePageLocator(item.locator),
      depth: item.depth,
    }))
    .filter((entry): entry is typeof entry & { page: number } => entry.page !== null)
    .filter(entry => entry.page <= current)
    .sort((a, b) => a.page - b.page || a.depth - b.depth || a.index - b.index)
  return candidates.at(-1)?.item.id ?? null
}

export function activeEpubTocId(
  toc: TocEntry[],
  href: string | undefined,
  label: string,
): string | null {
  if (toc.length === 0) return null
  const normalizedHref = href?.split('#')[0]
  if (normalizedHref) {
    const exact = findTocEntryByHref(toc, normalizedHref)
    if (exact) return exact.id
  }
  return toc.find(item => item.label === label)?.id ?? null
}
