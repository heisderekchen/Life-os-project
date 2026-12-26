import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: './e2e', testMatch: 'promotion.spec.ts', workers: 1, timeout: 60_000, reporter: 'list',
  use: { baseURL: 'http://localhost:3012', trace: 'retain-on-failure' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile-chromium', use: { ...devices['iPhone 13'], browserName: 'chromium' } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] }, grep: /@scroll/ },
  ],
  // Scroll tests intercept the static page and every data request.
  webServer: process.env.PROMOTION_SCROLL_ONLY === '1' ? undefined : { command: 'NEXT_TELEMETRY_DISABLED=1 LIFEOS_BASE_PATH=/workbench NEXT_PUBLIC_LIFEOS_BASE_PATH=/workbench bun run dev --hostname localhost --port 3012', url: 'http://localhost:3012/workbench', reuseExistingServer: false, timeout: 120_000, stdout: 'pipe', stderr: 'pipe' },
})
