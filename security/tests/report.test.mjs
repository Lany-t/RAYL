import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('../scripts/report.mjs', import.meta.url))
const root = fileURLToPath(new URL('../../', import.meta.url))
const privateText = 'test-only-details-omitted'

function render(kind, report) {
  const directory = mkdtempSync(join(tmpdir(), 'rayl-report-test-'))
  const input = join(directory, 'input.json')
  const summary = join(directory, 'summary.md')
  try {
    writeFileSync(input, JSON.stringify(report))
    const log = execFileSync(process.execPath, [script, kind, input], {
      cwd: root,
      env: { ...process.env, GITHUB_STEP_SUMMARY: summary },
      encoding: 'utf8',
    })
    assert.ok(!log.includes(privateText))
    return { summary: readFileSync(summary, 'utf8'), log }
  } finally {
    for (const path of [input, summary]) if (existsSync(path)) unlinkSync(path)
    rmdirSync(directory)
  }
}

test('secret reports keep coordinates and exclude matched text and unknown paths', () => {
  const { summary, log } = render('secrets', [
    {
      File: '/src/apps/server/test/telegram-data.ts', RuleID: 'telegram-bot-api-token',
      StartLine: 8, Commit: '0123456789abcdef0123456789abcdef01234567',
      Secret: privateText, Match: privateText, Description: privateText, Entropy: 3.7,
    },
    { File: '../' + privateText, RuleID: '`bad|value', StartLine: '3' },
  ])
  assert.match(summary, /apps\/server\/test\/telegram-data\.ts:8/)
  assert.match(summary, /telegram-bot-api-token/)
  assert.match(summary, /0123456789ab/)
  assert.match(summary, /path withheld/)
  assert.ok(!summary.includes(privateText))
  assert.ok(!summary.includes('bad|value'))
  assert.match(log, /apps\/server\/test\/telegram-data\.ts:8/)
  assert.ok(!log.includes('bad|value'))
})

test('image reports retain high-severity IDs, package versions and safe binary locations', () => {
  const { summary, log } = render('images', { Results: [{ Target: 'usr/local/bin/demo', Vulnerabilities: [
    {
      VulnerabilityID: 'CVE-2000-1234', Severity: 'HIGH', PkgName: 'demo',
      InstalledVersion: '1.0.0', FixedVersion: '1.0.1, 1.1.0',
      Description: privateText, PrimaryURL: 'https://example.test/' + privateText,
    },
    { VulnerabilityID: 'CVE-2000-1235', Severity: 'MEDIUM' },
  ] }] })
  assert.match(summary, /HIGH .*CVE-2000-1234/)
  assert.match(summary, /demo@1\.0\.0/)
  assert.match(summary, /fixed in .*1\.0\.1, 1\.1\.0/)
  assert.match(summary, /binary .*usr\/local\/bin\/demo/)
  assert.ok(!summary.includes('CVE-2000-1235'))
  assert.ok(!summary.includes(privateText))
  assert.match(log, /HIGH .*CVE-2000-1234/)
  assert.ok(!log.includes('CVE-2000-1235'))
})

test('Vitest reports retain file and test location without failure text', () => {
  const { summary, log } = render('vitest', { testResults: [{
    name: resolve(root, 'apps/server/test/auth.test.ts'), status: 'failed',
    assertionResults: [
      {
        status: 'failed', title: privateText, location: { line: 20 },
        failureMessages: ['AssertionError: expected 403 to be 200\n    at ' +
          resolve(root, 'apps/server/test/auth.test.ts') + ':22:5\n' + privateText],
      },
      { status: 'passed', location: { line: 24 } },
    ],
  }, {
    name: resolve(root, 'apps/server/test/postgres.test.ts'), status: 'failed',
    message: privateText, assertionResults: [],
  }] })
  assert.match(summary, /apps\/server\/test\/auth\.test\.ts:22.*actual 403, expected 200/)
  assert.match(summary, /apps\/server\/test\/postgres\.test\.ts.*suite failed/)
  assert.ok(!summary.includes(':24'))
  assert.ok(!summary.includes(privateText))
  assert.match(log, /apps\/server\/test\/auth\.test\.ts:22.*actual 403, expected 200/)
})

test('the job log provides image entries beyond the summary limit', () => {
  const { summary, log } = render('images', {
    Results: [{
      Vulnerabilities: Array.from({ length: 80 }, (_, index) => ({
        VulnerabilityID: 'CVE-2000-' + (1000 + index), Severity: 'HIGH', PkgName: 'demo',
      })),
    }],
  })
  assert.match(summary, /5 additional entries/)
  assert.ok(!summary.includes('CVE-2000-1079'))
  assert.match(log, /CVE-2000-1079/)
})

test('Playwright reports keep failed test locations and redact runner and test details', () => {
  const { summary, log } = render('playwright', {
    config: { rootDir: resolve(root, 'tests') },
    errors: [
      { message: 'Process from config.webServer ' + privateText },
      { message: 'Timed out waiting 60000ms from config.webServer.' },
      { message: privateText, location: { file: resolve(root, 'tests/catalog.spec.ts'), line: 3 } },
    ],
    suites: [{ suites: [{ specs: [
      { file: 'catalog.spec.ts', line: 42, title: privateText, tests: [
        { status: 'unexpected', projectName: 'mobile-375', results: [{
          status: 'failed', error: { message: privateText },
          errorLocation: { file: resolve(root, 'tests/catalog.spec.ts'), line: 43 },
          steps: [{ title: privateText }, { title: privateText, error: { message: privateText } }],
        }] },
        { status: 'unexpected', projectName: privateText, results: [{
          status: 'timedOut', errorLocation: { file: 'telegram.spec.ts', line: 90 }, steps: [{ title: privateText }],
        }] },
        { status: 'expected' },
      ] },
      { file: 'catalog.spec.ts', line: 44, tests: [{ status: 'expected' }, { status: 'flaky' }] },
      { file: '../' + privateText, line: 45, tests: [{ status: 'unexpected' }] },
    ] }] }],
  })
  for (const output of [summary, log]) {
    assert.match(output, /tests\/catalog\.spec\.ts:43` · browser test failed · mobile-375 · failed step 2/)
    assert.match(output, /tests\/catalog\.spec\.ts:42` · browser test failed · timed out · last recorded step 1/)
    assert.match(output, /tests\/catalog\.spec\.ts:3` · browser runner error/)
    assert.match(output, /`path withheld` · browser test failed/)
    assert.match(output, /Test web server exited during startup/)
    assert.match(output, /Test web server startup timed out/)
    assert.doesNotMatch(output, /:44|:45|:90/)
    assert.ok(!output.includes(privateText))
  }
})
