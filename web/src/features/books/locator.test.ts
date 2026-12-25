import { describe, expect, it } from 'vitest'

import { pageFromLocator, pageLocator, parsePageLocator } from './locator'

describe('page locators', () => {
  it('parses finite page values after the page: prefix', () => {
    expect(parsePageLocator('page:1')).toBe(1)
    expect(parsePageLocator('page:12.5')).toBe(12.5)
    expect(parsePageLocator('page:0')).toBe(0)
    expect(parsePageLocator('page:-2')).toBe(-2)
    expect(parsePageLocator('page:')).toBe(0)
    expect(parsePageLocator('page:Infinity')).toBeNull()
    expect(parsePageLocator('page:abc')).toBeNull()
    expect(parsePageLocator('epubcfi(/6/2)')).toBeNull()
    expect(parsePageLocator('')).toBeNull()
    expect(parsePageLocator(undefined)).toBeNull()
  })

  it('defaults PDF pages to the first page unless the locator is positive', () => {
    expect(pageFromLocator(undefined)).toBe(1)
    expect(pageFromLocator('page:1')).toBe(1)
    expect(pageFromLocator('page:3')).toBe(3)
    expect(pageFromLocator('page:2.5')).toBe(2.5)
    expect(pageFromLocator('page:0')).toBe(1)
    expect(pageFromLocator('page:-2')).toBe(1)
    expect(pageFromLocator('page:')).toBe(1)
    expect(pageFromLocator('page:abc')).toBe(1)
    expect(pageFromLocator('other:9')).toBe(1)
  })

  it('builds page locators', () => {
    expect(pageLocator(1)).toBe('page:1')
    expect(pageLocator(42)).toBe('page:42')
  })
})
