import { defineConfig, devices } from '@playwright/test'

import {
  E2E_BASE_URL,
  E2E_CONFIG,
  E2E_DOWNLOADS,
  E2E_PORT,
  E2E_ROOT,
  E2E_SESSION,
  E2E_TOKEN,
} from './e2e/support/env'

const chromiumExecutable = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH

export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: E2E_BASE_URL,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    launchOptions: chromiumExecutable ? { executablePath: chromiumExecutable } : undefined,
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
  ],
  webServer: {
    command: `rm -rf ${E2E_ROOT} && mkdir -p ${E2E_CONFIG}/twatch/plugins ${E2E_DOWNLOADS} ${E2E_SESSION} && cp -r examples/plugins/demo ${E2E_CONFIG}/twatch/plugins/ && printf '{"download_dir":"${E2E_DOWNLOADS}","session_path":"${E2E_SESSION}"}\\n' > ${E2E_CONFIG}/twatch/config.json && XDG_CONFIG_HOME=${E2E_CONFIG} cargo run -p twatchd -- --port ${E2E_PORT} --token ${E2E_TOKEN} --web-dir web/dist`,
    cwd: '..',
    url: `${E2E_BASE_URL}/api/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
})
