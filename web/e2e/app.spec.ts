import { type ConsoleMessage, expect, type Page, test } from '@playwright/test'
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises'

const TOKEN = 'e2e-token'

function collectErrors(page: Page): string[] {
  const errors: string[] = []
  page.on('console', (message: ConsoleMessage) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  page.on('pageerror', error => errors.push(error.message))
  return errors
}

test.beforeEach(async ({ page }) => {
  await page.goto(`/?token=${TOKEN}`)
  await expect(page).toHaveTitle(/twatch/i)
})

test('boots the console and authenticates the API', async ({ page }) => {
  const errors = collectErrors(page)
  await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Main navigation' }).first()).toBeVisible()

  const response = await page.request.get('/api/bootstrap')
  expect(response.status()).toBe(200)
  const body = (await response.json()) as { version: string }
  expect(body.version).toBeTruthy()
  expect(errors).toEqual([])
})

test('rejects unauthenticated API requests', async ({ playwright }) => {
  const context = await playwright.request.newContext({
    baseURL: 'http://127.0.0.1:4173',
  })
  const response = await context.get('/api/bootstrap')
  expect(response.status()).toBe(401)
  await context.dispose()
})

test('navigates between the main pages', async ({ page }) => {
  const nav = page.getByRole('navigation', { name: 'Main navigation' }).first()
  await nav.getByRole('link', { name: 'Downloads' }).click()
  await expect(page).toHaveURL(/\/downloads$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Downloads' })).toBeVisible()

  await nav.getByRole('link', { name: 'Library' }).click()
  await expect(page).toHaveURL(/\/library$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeVisible()

  await nav.getByRole('link', { name: 'Settings' }).click()
  await expect(page).toHaveURL(/\/settings$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
})

test('shows bundled release notes from Settings about', async ({ page }) => {
  await page.goto('/settings#about')
  await expect(page.getByRole('heading', { name: 'Release notes' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Updates' })).toBeVisible()
  await expect(
    page.getByText('Automatic updates are available in the packaged desktop app.'),
  ).toBeVisible()
  const current = page.getByRole('button', { name: /v0\.4\.6/ })
  await expect(current).toHaveAttribute('aria-expanded', 'true')
  await expect(
    page.getByText(/This release makes watch parties reliable for HLS and transcoded media/),
  ).toBeVisible()
  const previous = page.getByRole('button', { name: /v0\.4\.5/ })
  await expect(previous).toHaveAttribute('aria-expanded', 'false')
  await previous.click()
  await expect(
    page.getByText(/This release fixes subtitle synchronization and rendering/),
  ).toBeVisible()
})

test('redirects retired history URLs to the library', async ({ page }) => {
  await page.goto('/history')
  await expect(page).toHaveURL(/\/library$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeVisible()
})

test('renders the mobile navigation', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'mobile project only')
  await expect(page.getByRole('navigation', { name: 'Main navigation' }).last()).toBeVisible()
})

test('searches and opens a catalog item', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible()
  await page.getByLabel('Search catalog').fill('demo')
  await expect(page.getByText('Demo Movie').first()).toBeVisible()
  await page
    .getByRole('button', { name: /Demo Movie/ })
    .first()
    .click()
  await expect(page.getByText('Demo Movie · 1080p')).toBeVisible()
})

test('opens a local book through the player fallback', async ({ page, isMobile }) => {
  test.skip(isMobile, 'book playback is covered in the desktop project')
  const downloads = '/tmp/twatch-playwright/downloads'
  const path = `${downloads}/Book.Sample.mobi`
  await mkdir(downloads, { recursive: true })
  await writeFile(path, 'sample book')

  await page.goto('/library')
  await page.getByRole('button', { name: /rescan/i }).click()
  await page.getByLabel('Filter local library').fill('book.sample')
  await page.getByRole('button', { name: 'Open Book Sample' }).click()
  await page.getByRole('button', { name: 'Open', exact: true }).first().click()
  await expect(page).toHaveURL(/\/book\?library=/)
  await expect(page.getByRole('heading', { name: 'Book.Sample.mobi' })).toBeVisible()
  await expect(page.getByText(/This format needs an external viewer/i)).toBeVisible()
  await rm(path, { force: true })
})

test('reads a local PDF in the app', async ({ page, isMobile }) => {
  test.skip(isMobile, 'book reading is covered in the desktop project')
  const downloads = '/tmp/twatch-playwright/downloads'
  const path = `${downloads}/Reader.Sample.pdf`
  await mkdir(downloads, { recursive: true })
  await writeFile(path, await readFile(new URL('./fixtures/sample.pdf', import.meta.url)))

  await page.goto('/library')
  await page.getByRole('button', { name: /rescan/i }).click()
  await page.getByLabel('Filter local library').fill('reader.sample.pdf')
  await page.getByRole('button', { name: 'Open Reader Sample' }).click()
  await page.getByRole('button', { name: 'Open', exact: true }).first().click()
  await expect(page).toHaveURL(/\/book\?library=/)
  await expect(page.getByRole('heading', { name: 'Reader.Sample.pdf' })).toBeVisible()
  await expect(page.getByText(/Page 1 of 1/)).toBeVisible()
  await expect(page.locator('canvas').first()).toBeVisible({ timeout: 15_000 })
  const textRun = page.locator('.textLayer span').first()
  await expect(textRun).toBeVisible()
  await textRun.selectText()
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString() ?? '')).not.toBe('')
  await expect(page.getByText(/Selected text · Page 1/)).toBeVisible()
  await page.getByRole('button', { name: 'Add note' }).click()
  await page.getByPlaceholder('Write a note…').fill('Remember this')
  await page.getByRole('button', { name: 'Save note' }).click()
  await page.getByRole('button', { name: /Notes/ }).click()
  await expect(page.locator('#reader-contents')).toContainText('Remember this')
  const highlight = page.locator('[data-pdf-page] span.absolute').first()
  const highlightBox = await highlight.boundingBox()
  expect(highlightBox).not.toBeNull()
  await page.mouse.move(
    highlightBox!.x + highlightBox!.width / 2,
    highlightBox!.y + highlightBox!.height / 2,
  )
  await expect(page.getByRole('tooltip')).toContainText('Remember this')
  await page.mouse.move(600, 500)
  await expect(page.getByRole('group', { name: 'Page navigation' })).toBeVisible()
  await expect(page.getByRole('progressbar', { name: 'Reading progress' })).toBeVisible()
  const contents = page.locator('#reader-contents')
  await expect(contents).toBeVisible()
  await page.getByRole('button', { name: 'Hide contents and notes' }).click()
  await expect(contents).not.toBeVisible()
  await page.getByRole('button', { name: 'Show contents and notes' }).click()
  await expect(contents).toBeVisible()
  await rm(path, { force: true })
})

test('reads a local EPUB in the app', async ({ page, isMobile }) => {
  test.skip(isMobile, 'book reading is covered in the desktop project')
  const downloads = '/tmp/twatch-playwright/downloads'
  const path = `${downloads}/Reader.Sample.epub`
  await mkdir(downloads, { recursive: true })
  await writeFile(path, await readFile(new URL('./fixtures/sample.epub', import.meta.url)))

  await page.goto('/library')
  await page.getByRole('button', { name: /rescan/i }).click()
  await page.getByLabel('Filter local library').fill('reader.sample.epub')
  await page.getByRole('button', { name: 'Open Reader Sample' }).click()
  await page.getByRole('button', { name: 'Open', exact: true }).first().click()
  await expect(page).toHaveURL(/\/book\?library=/)
  await expect(page.getByRole('heading', { name: 'Reader.Sample.epub' })).toBeVisible()
  await expect(page.getByLabel('EPUB reader for Reader.Sample.epub')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Chapter One' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Chapter Two' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Chapter Three' })).toBeVisible()
  const frame = page.locator('iframe').first()
  await page.getByRole('heading', { name: 'Reader.Sample.epub' }).click()
  await page.keyboard.press('ArrowRight')
  await expect(frame.contentFrame().locator('body')).toContainText('The Middle', {
    timeout: 15000,
  })
  await page.getByRole('button', { name: 'Chapter Two' }).click()
  await expect(frame.contentFrame().locator('body')).toContainText('The Middle', {
    timeout: 15000,
  })
  await frame.contentFrame().locator('p').first().selectText()
  await expect(page.getByText('Selected text')).toBeVisible()
  await page.getByLabel('Highlight #f6d365').click()
  await page.getByRole('button', { name: /Notes/ }).click()
  await expect(page.getByText('This is the second test chapter.')).toBeVisible()
  await rm(path, { force: true })
})

test('searches local media from the catalog search', async ({ page, isMobile }) => {
  test.skip(isMobile, 'catalog search is covered in the desktop project')
  const downloads = '/tmp/twatch-playwright/downloads'
  const path = `${downloads}/Shelf.Sample.mp4`
  await mkdir(downloads, { recursive: true })
  await writeFile(path, 'sample shelf media')

  await page.goto('/library')
  await page.getByRole('button', { name: /rescan/i }).click()
  await page.goto('/?q=shelf')
  await expect(page.getByLabel('Search catalog')).toHaveValue('shelf')
  await expect(page.getByText('Shelf Sample').first()).toBeVisible()
  await rm(path, { force: true })
})

test('installs a plugin from a local repository', async ({ page, isMobile }) => {
  test.skip(isMobile, 'repository installation is covered in the desktop project')
  const repository = '/tmp/twatch-playwright/repository'
  const plugin = `${repository}/plugins/e2e`
  await mkdir(plugin, { recursive: true })
  await writeFile(`${repository}/index.json`, JSON.stringify([{ main: 'plugins/e2e' }]))
  await writeFile(
    `${plugin}/manifest.json`,
    JSON.stringify({
      apiVersion: 1,
      id: 'e2e.repo',
      name: 'E2E repository plugin',
      version: '1.0.0',
      main: 'index.js',
      types: ['movie'],
      resources: ['search'],
      permissions: [],
    }),
  )
  await writeFile(
    `${plugin}/index.js`,
    `export default class E2E { async search() { return { items: [], nextPage: null } } }`,
  )

  await page.request.delete('/api/plugins/e2e.repo')
  await page.goto('/settings')
  await page.getByRole('tab', { name: 'Plugins' }).click()
  await expect(page).toHaveURL(/\/settings#plugins$/)
  await page.getByLabel('Plugin repository URL').fill(repository)
  await page.getByRole('button', { name: 'Preview' }).click()
  await expect(page.getByText('E2E repository plugin').last()).toBeVisible()
  await page.getByRole('button', { name: 'Install selected (1)' }).click()
  await expect(page.getByText('E2E repository plugin').last()).toBeVisible()
})

test('opens the activity drawer from the header', async ({ page }) => {
  await page.getByRole('button', { name: 'Open activity' }).click()
  const drawer = page.getByRole('complementary', { name: 'Activity and engine' })
  await expect(drawer).toBeVisible()
  await expect(drawer.getByText('Transfers', { exact: true })).toBeVisible()
  await expect(drawer.getByText('Engine').first()).toBeVisible()
  await drawer.getByRole('button', { name: 'Close activity' }).click()
  await expect(drawer).not.toBeVisible()
})

test('opens catalog search', async ({ page }) => {
  await page
    .getByRole('navigation', { name: 'Main navigation' })
    .first()
    .getByRole('link', { name: 'Search' })
    .click()
  await expect(page).toHaveURL(/\/search$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Search' })).toBeVisible()
  await expect(page.getByLabel('Search catalog')).toBeVisible()

  await page.goto('/search?q=demo')
  await expect(page.getByLabel('Search catalog')).toHaveValue('demo')
})

test('indexes files from the local downloads folder', async ({ page, isMobile }) => {
  test.skip(isMobile, 'library playback is covered in the desktop project')
  const downloads = '/tmp/twatch-playwright/downloads'
  await mkdir(downloads, { recursive: true })
  await writeFile(`${downloads}/Library.Sample.mp4`, 'sample media')

  await page.goto('/library')
  await page.getByRole('button', { name: /rescan/i }).click()
  await expect(page.getByText('Library Sample').first()).toBeVisible()

  await page.getByLabel('Filter local library').fill('sample')
  await page.getByRole('button', { name: 'Open Library Sample' }).click()
  await page.getByRole('button', { name: 'Play', exact: true }).first().click()
  await expect(page).toHaveURL(/\/player\?library=/)
  await expect(page.getByRole('heading', { name: 'Library Sample' })).toBeVisible()
  await page.goto('/library')
  await page.getByLabel('Filter local library').fill('missing')
  await expect(page.getByText('No matches', { exact: true })).toBeVisible()

  await rm(`${downloads}/Library.Sample.mp4`, { force: true })
})

test('deletes a file from the local library', async ({ page, isMobile }) => {
  test.skip(isMobile, 'library deletion is covered in the desktop project')
  const downloads = '/tmp/twatch-playwright/downloads'
  const path = `${downloads}/Delete.Sample.mp4`
  await mkdir(downloads, { recursive: true })
  await writeFile(path, 'sample media')

  await page.goto('/library')
  await page.getByRole('button', { name: /rescan/i }).click()
  await page.getByLabel('Filter local library').fill('delete.sample')
  await page.getByRole('button', { name: 'Open Delete Sample' }).click()
  await page.getByRole('button', { name: 'Delete Delete.Sample.mp4' }).click()
  await expect(page.getByRole('heading', { name: 'Delete this file?' })).toBeVisible()
  await page.getByRole('button', { name: 'Delete file' }).click()

  await expect(page.getByText('Delete Sample')).toHaveCount(0)
  await expect
    .poll(async () => {
      try {
        await access(path)
        return true
      } catch {
        return false
      }
    })
    .toBe(false)
  await rm(path, { force: true })
})

test('persists the selected theme', async ({ page, isMobile }) => {
  test.skip(isMobile, 'theme persistence is covered in the desktop project')
  await page.goto('/settings')
  await page.getByRole('tab', { name: 'Appearance' }).click()
  await page.locator('#appearance header button[aria-expanded]').click()
  const card = page.getByRole('button', { name: /Gruvbox/ }).first()
  await expect(card).toBeVisible()
  await page.waitForTimeout(250)
  await card.click({ force: true })
  if ((await page.locator('html').getAttribute('data-theme')) !== 'gruvbox-dark') {
    await card.click({ force: true })
  }
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'gruvbox-dark', {
    timeout: 15_000,
  })

  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'gruvbox-dark')
})
