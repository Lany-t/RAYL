import { defineConfig } from '@playwright/test'

const baseURL = 'http://127.0.0.1:4173'

export default defineConfig({
  testDir: './tests',
  testMatch: '*.spec.ts',
  outputDir: '.tmp/playwright',
  use: { baseURL, channel: 'msedge' },
  projects: [
    { name: 'mobile-375', use: { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true } },
    { name: 'mobile-430', use: { viewport: { width: 430, height: 932 }, isMobile: true, hasTouch: true } },
  ],
  webServer: [{
    command: 'pnpm dev --host 127.0.0.1 --port 4173 --strictPort',
    url: baseURL,
    reuseExistingServer: false,
  }, {
    command: 'pnpm dev --mode api --host 127.0.0.1 --port 4174 --strictPort',
    env: { RAYL_API_PROXY: '' },
    url: 'http://127.0.0.1:4174',
    reuseExistingServer: false,
  }],
})
