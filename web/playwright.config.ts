import { defineConfig, devices } from '@playwright/test'

const PORT = 4173
const TOKEN = 'e2e-token'
const chromiumExecutable = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH

export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    launchOptions: chromiumExecutable ? { executablePath: chromiumExecutable } : undefined,
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
  ],
  webServer: {
    command: `rm -rf /tmp/twatch-playwright && mkdir -p /tmp/twatch-playwright/config/twatch/plugins /tmp/twatch-playwright/downloads /tmp/twatch-playwright/session && cp -r examples/plugins/demo /tmp/twatch-playwright/config/twatch/plugins/ && printf '{"download_dir":"/tmp/twatch-playwright/downloads","session_path":"/tmp/twatch-playwright/session"}\\n' > /tmp/twatch-playwright/config/twatch/config.json && XDG_CONFIG_HOME=/tmp/twatch-playwright/config cargo run -p twatchd -- --port ${PORT} --token ${TOKEN} --web-dir web/dist`,
    cwd: '..',
    url: `http://127.0.0.1:${PORT}/api/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
})
