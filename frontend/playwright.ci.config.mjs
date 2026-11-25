import { defineConfig } from '@playwright/test';
import { fileURLToPath } from 'node:url';
const browserName = process.env.PLAYWRIGHT_BROWSER || 'chromium';
const externalServer = process.env.PLAYWRIGHT_BASE_URL;
export default defineConfig({
  testDir: './tests/browser',
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  reporter: process.env.CI
    ? [
        ['line'],
        ['html', { open: 'never' }],
        [
          'json',
          {
            outputFile: fileURLToPath(
              new URL('../test-results/browser.json', import.meta.url),
            ),
          },
        ],
      ]
    : 'list',
  fullyParallel: false,
  workers: 1,
  timeout: 45000,
  use: {
    browserName,
    baseURL: externalServer || 'http://127.0.0.1:3000',
    headless: true,
    launchOptions:
      browserName === 'chromium'
        ? {
            executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
            args: ['--no-sandbox', '--disable-dev-shm-usage'],
          }
        : {},
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  webServer: externalServer
    ? undefined
    : {
        cwd: fileURLToPath(new URL('..', import.meta.url)),
        stdout: 'pipe',
        stderr: 'pipe',
        command: 'node dist/main.js --config .work/ci-config/config.yml',
        url: 'http://127.0.0.1:3000/api/ui',
        timeout: 30000,
        reuseExistingServer: false,
      },
});
