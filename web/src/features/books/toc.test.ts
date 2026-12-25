import { describe, expect, it } from 'vitest'

import {
  activeEpubTocId,
  activePdfTocId,
  buildTocTree,
  chapterForHref,
  findAncestorIds,
  findTocEntryByHref,
} from './toc'
import type { TocEntry } from './types'

function entry(id: string, label: string, depth: number, locator: string): TocEntry {
  return { id, label, depth, locator }
}

describe('TOC tree helpers', () => {
  it('builds a nested tree from depth values', () => {
    const tree = buildTocTree([
      entry('one', 'One', 0, 'ch1.xhtml'),
      entry('one-a', 'One A', 1, 'ch1.xhtml#a'),
      entry('one-a-i', 'One A i', 2, 'ch1.xhtml#a-i'),
      entry('two', 'Two', 0, 'ch2.xhtml'),
      entry('two-a', 'Two A', 1, 'ch2.xhtml#a'),
    ])
    expect(tree.map(node => node.id)).toEqual(['one', 'two'])
    expect(tree[0].children.map(node => node.id)).toEqual(['one-a'])
    expect(tree[0].children[0].children.map(node => node.id)).toEqual(['one-a-i'])
    expect(tree[1].children.map(node => node.id)).toEqual(['two-a'])
  })

  it('finds ancestor paths for nested nodes and treats roots as empty paths', () => {
    const tree = buildTocTree([
      entry('one', 'One', 0, 'ch1.xhtml'),
      entry('one-a', 'One A', 1, 'ch1.xhtml#a'),
      entry('one-a-i', 'One A i', 2, 'ch1.xhtml#a-i'),
    ])
    expect(findAncestorIds(tree, 'one')).toEqual([])
    expect(findAncestorIds(tree, 'one-a')).toEqual(['one'])
    expect(findAncestorIds(tree, 'one-a-i')).toEqual(['one', 'one-a'])
    expect(findAncestorIds(tree, 'missing')).toBeNull()
  })
})

describe('TOC matching helpers', () => {
  const toc = [
    entry('a', 'Chapter A', 0, 'ch1.xhtml#part'),
    entry('b', 'Chapter B', 0, 'ch2.xhtml'),
  ]

  it('matches EPUB hrefs without hashes and falls back to labels', () => {
    expect(findTocEntryByHref(toc, 'ch1.xhtml#other')?.id).toBe('a')
    expect(chapterForHref(toc, 'ch1.xhtml#other')).toBe('Chapter A')
    expect(chapterForHref(toc, 'missing.xhtml')).toBeUndefined()
    expect(activeEpubTocId(toc, 'ch1.xhtml#other', 'Chapter B')).toBe('a')
    expect(activeEpubTocId(toc, 'missing.xhtml', 'Chapter B')).toBe('b')
    expect(activeEpubTocId(toc, undefined, 'Chapter B')).toBe('b')
    expect(activeEpubTocId(toc, 'missing.xhtml', 'Other')).toBeNull()
    expect(activeEpubTocId([], 'ch1.xhtml', 'Chapter A')).toBeNull()
  })

  it('selects the active PDF TOC entry at or before the current page', () => {
    const pdfToc = [
      entry('a', 'A', 0, 'page:1'),
      entry('b', 'B', 1, 'page:3'),
      entry('c', 'C', 1, 'page:3'),
      entry('d', 'D', 0, 'page:10'),
      entry('ignored', 'Ignored', 0, 'epubcfi(/6/2)'),
    ]
    expect(activePdfTocId([], 'page:1')).toBeNull()
    expect(activePdfTocId(pdfToc, 'epubcfi(/6/2)')).toBeNull()
    expect(activePdfTocId(pdfToc, 'page:0')).toBeNull()
    expect(activePdfTocId(pdfToc, 'page:1')).toBe('a')
    expect(activePdfTocId(pdfToc, 'page:2')).toBe('a')
    expect(activePdfTocId(pdfToc, 'page:3')).toBe('c')
    expect(activePdfTocId(pdfToc, 'page:9')).toBe('c')
    expect(activePdfTocId(pdfToc, 'page:10')).toBe('d')
    expect(activePdfTocId(pdfToc, 'page:99')).toBe('d')
  })
})
