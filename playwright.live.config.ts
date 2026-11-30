import { resolve } from 'node:path'
import { defineConfig } from '@playwright/test'
import { botToken } from './apps/server/test/telegram-data'

const baseURL = 'https://127.0.0.1:4175'
const apiPort = '4176'
const apiURL = `http://127.0.0.1:${apiPort}`
const restored = !!process.env.RAYL_LIVE_RESTORE_MANIFEST
const caddy = process.env.RAYL_LIVE_CADDY === '1'
const postgresProtocols = ['postgres:', 'postgresql:']
const databaseURL = URL.parse(process.env.RAYL_LIVE_DATABASE_URL ?? '')
if (!databaseURL || !postgresProtocols.includes(databaseURL.protocol) ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(databaseURL.hostname) || databaseURL.pathname.length < 2) {
  throw new Error('Set RAYL_LIVE_DATABASE_URL to a disposable local PostgreSQL database with migrations applied')
}
const fixtureConnection = process.env.RAYL_LIVE_FIXTURE_DATABASE_URL
if (fixtureConnection !== undefined) {
  const fixtureURL = URL.parse(fixtureConnection)
  // Connection parameters can override the destination in a PostgreSQL URL.
  if (!fixtureURL || !postgresProtocols.includes(fixtureURL.protocol) ||
      databaseURL.search || fixtureURL.search || databaseURL.hash || fixtureURL.hash ||
      databaseURL.hostname !== fixtureURL.hostname || (databaseURL.port || '5432') !== (fixtureURL.port || '5432') ||
      decodeURI(databaseURL.pathname) !== decodeURI(fixtureURL.pathname)) {
    throw new Error('Set RAYL_LIVE_FIXTURE_DATABASE_URL to the same disposable local PostgreSQL host, port and database using plain URLs')
  }
  databaseURL.port ||= '5432'
  fixtureURL.port ||= '5432'
  process.env.RAYL_LIVE_FIXTURE_DATABASE_URL = fixtureURL.href
}
const key = process.env.RAYL_LIVE_TLS_KEY
const cert = process.env.RAYL_LIVE_TLS_CERT
if (!key || !cert) throw new Error('Set RAYL_LIVE_TLS_KEY and RAYL_LIVE_TLS_CERT to local HTTPS fixture files')

export default defineConfig({
  testDir: './tests',
  testMatch: restored ? 'restored-live.e2e.ts' : 'stage5-live.e2e.ts',
  outputDir: restored ? '.tmp/playwright-restored' : '.tmp/playwright-live',
  workers: 1,
  timeout: 60_000,
  use: { baseURL, channel: 'msedge', ignoreHTTPSErrors: true, isMobile: true, hasTouch: true },
  projects: [
    { name: 'live-mobile-375', use: { viewport: { width: 375, height: 812 } } },
    { name: 'live-mobile-430', use: { viewport: { width: 430, height: 932 } } },
  ],
  webServer: [{
    command: 'node apps/server/dist/main.js',
    url: apiURL + '/api/listings',
    reuseExistingServer: false,
    env: {
      DATABASE_URL: databaseURL.href, TELEGRAM_BOT_TOKEN: botToken, RAYL_ORIGIN: baseURL,
      RAYL_LIVE_FIXTURE_DATABASE_URL: '',
      RAYL_HOST: '127.0.0.1', RAYL_PORT: apiPort, RAYL_SELLER_HOSTS: 'www.avito.ru',
    },
  }, {
    command: caddy ? 'caddy run --config tests/live.Caddyfile --adapter caddyfile'
      : 'pnpm --filter @rayl/miniapp exec vite preview --config ../../tests/live-preview.config.mjs',
    url: baseURL,
    ignoreHTTPSErrors: true,
    reuseExistingServer: false,
    env: {
      RAYL_DOMAIN: baseURL, RAYL_CADDY_OPTIONS: 'loopback_options', RAYL_TLS: 'fixture_tls',
      RAYL_LIVE_FIXTURE_DATABASE_URL: '',
      RAYL_WEB_ROOT: resolve('apps/miniapp/dist').replaceAll('\\', '/'),
      RAYL_API_UPSTREAM: apiURL,
      RAYL_LIVE_ORIGIN: baseURL, RAYL_LIVE_API_URL: apiURL,
      RAYL_LIVE_TLS_KEY: resolve(key).replaceAll('\\', '/'), RAYL_LIVE_TLS_CERT: resolve(cert).replaceAll('\\', '/'),
    },
  }],
})
