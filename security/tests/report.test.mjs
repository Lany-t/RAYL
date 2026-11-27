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
    execFileSync(process.execPath, [script, kind, input], {
      cwd: root,
      env: { ...process.env, GITHUB_STEP_SUMMARY: summary },
    })
    return readFileSync(summary, 'utf8')
  } finally {
    for (const path of [input, summary]) if (existsSync(path)) unlinkSync(path)
    rmdirSync(directory)
  }
}

test('secret reports keep coordinates and exclude matched text and unknown paths', () => {
  const summary = render('secrets', [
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
})

test('image reports retain high-severity IDs and package versions only', () => {
  const summary = render('images', { Results: [{ Vulnerabilities: [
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
  assert.ok(!summary.includes('CVE-2000-1235'))
  assert.ok(!summary.includes(privateText))
})

test('Vitest reports retain file and test location without failure text', () => {
  const summary = render('vitest', { testResults: [{
    name: resolve(root, 'apps/server/test/auth.test.ts'), status: 'failed',
    assertionResults: [
      { status: 'failed', title: privateText, location: { line: 20 }, failureMessages: [privateText] },
      { status: 'passed', location: { line: 24 } },
    ],
  }, {
    name: resolve(root, 'apps/server/test/postgres.test.ts'), status: 'failed',
    message: privateText, assertionResults: [],
  }] })
  assert.match(summary, /apps\/server\/test\/auth\.test\.ts:20/)
  assert.match(summary, /apps\/server\/test\/postgres\.test\.ts.*suite failed/)
  assert.ok(!summary.includes(':24'))
  assert.ok(!summary.includes(privateText))
})
