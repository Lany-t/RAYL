import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'

const [kind, filename, label = kind] = process.argv.slice(2)
const summaryLimit = 75
const logLimit = 1000
const field = (value, pattern) => typeof value === 'string' && pattern.test(value) ? value : undefined
const lineNumber = value => Number.isSafeInteger(value) && value > 0 ? value : undefined
const identifier = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/
const packageName = /^[@a-zA-Z0-9][a-zA-Z0-9_.+/@-]{0,127}$/
const version = /^[a-zA-Z0-9][a-zA-Z0-9_.+~:-]{0,79}$/

function repositoryFiles() {
  const files = new Set(execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
  }).split('\0'))
  return input => {
    if (typeof input !== 'string') return
    let path = input.replaceAll('\\', '/')
    if (path.startsWith('/src/')) path = path.slice(5)
    else if (isAbsolute(path)) path = relative(process.cwd(), path).replaceAll('\\', '/')
    if (/^[a-zA-Z0-9_.\/-]+$/.test(path) && files.has(path)) return path
  }
}

function summarizeSecrets(report) {
  const knownFile = repositoryFiles()
  return report.map(finding => {
    const rule = field(finding.RuleID, identifier) ?? 'unknown rule'
    const path = knownFile(finding.File) ?? 'path withheld'
    const line = lineNumber(finding.StartLine)
    const commit = field(finding.Commit, /^[0-9a-f]{40}$/)?.slice(0, 12)
    return '`' + rule + '` at `' + path + (line ? ':' + line : '') + '`' +
      (commit ? ' in `' + commit + '`' : '')
  })
}

function summarizeImages(report) {
  return report.Results.flatMap(result => (result.Vulnerabilities ?? [])
    .filter(finding => finding.Severity === 'CRITICAL' || finding.Severity === 'HIGH')
    .map(finding => {
      const id = field(finding.VulnerabilityID, identifier) ?? 'unknown advisory'
      const pkg = field(finding.PkgName, packageName) ?? 'unknown package'
      const current = field(finding.InstalledVersion, version) ?? 'unknown version'
      const fixed = typeof finding.FixedVersion === 'string'
        ? finding.FixedVersion.split(/,\s*/).map(value => field(value, version)).filter(Boolean)
        : []
      const binary = field(result.Target, /^\/?usr\/(?:local\/)?(?:s?bin)\/[a-zA-Z0-9_.+-]{1,80}$/)
      return finding.Severity + ' `' + id + '` · `' + pkg + '@' + current + '`' +
        (fixed.length ? ' · fixed in `' + fixed.slice(0, 8).join(', ') + '`' : ' · fix version unavailable') +
        (binary ? ' · binary `' + binary + '`' : '')
    }))
}

function summarizeZap(report) {
  if (!Array.isArray(report?.site)) throw new Error('Expected ZAP sites')

  const risks = ['Informational', 'Low', 'Medium', 'High']
  const counts = risks.map(() => 0)
  const rules = risks.map(() => new Map())
  for (const site of report.site) {
    if (!Array.isArray(site?.alerts)) throw new Error('Expected ZAP alerts')
    for (const alert of site.alerts) {
      const riskCode = field(alert?.riskcode, /^[0-3]$/)
      const ruleId = field(alert?.pluginid, /^[1-9][0-9]{0,5}$/)
      if (riskCode === undefined || !ruleId || !Array.isArray(alert.instances)) {
        throw new Error('Expected ZAP alert metadata')
      }
      const risk = Number(riskCode)
      const instances = alert.instances.length
      counts[risk] += instances
      rules[risk].set(ruleId, (rules[risk].get(ruleId) ?? 0) + instances)
    }
  }

  return {
    overview: 'Alert instances by severity · ' + risks.map((name, risk) => name + ' ' + counts[risk]).reverse().join(' · '),
    rows: risks.flatMap((name, risk) => Array.from(rules[risk], ([id, count]) =>
      name + ' · ZAP rule `' + id + '` · ' + count + (count === 1 ? ' instance' : ' instances'))).reverse(),
  }
}

function failedAssertion(test, file) {
  const messages = (test.failureMessages ?? []).filter(message => typeof message === 'string')
  const assertion = messages.join('\n').replaceAll('\\', '/')
  const frames = assertion.matchAll(/(?:^|[\s(])([^\s()]+):(\d+):\d+\)?(?=\s|$)/gm)
  const frame = file && [...frames].find(([, path]) => path === file || path.endsWith('/' + file))
  const line = (frame && lineNumber(Number(frame[2]))) || lineNumber(test.location?.line)
  const numericMismatch = assertion.match(/^(?:AssertionError: )?expected ([1-5]\d\d) to be ([1-5]\d\d)(?:\b|$)/m)
  const detail = numericMismatch ? ' (actual ' + numericMismatch[1] + ', expected ' + numericMismatch[2] + ')' : ''
  return '`' + (file ?? 'path withheld') + (line && file ? ':' + line : '') + '` · test failed' + detail
}

function summarizeVitest(report) {
  const knownFile = repositoryFiles()
  return report.testResults.flatMap(suite => {
    const file = knownFile(suite.name)
    const failures = (suite.assertionResults ?? []).filter(test => test.status === 'failed')
    if (!failures.length) return suite.status === 'failed' ? ['`' + (file ?? 'path withheld') + '` · suite failed'] : []
    return failures.map(test => failedAssertion(test, file))
  })
}

function summarizePlaywright(report) {
  const knownFile = repositoryFiles()
  const root = report.config.rootDir
  const knownPath = file => typeof file === 'string' && knownFile(resolve(root, file))
  const location = ({ file, line }) => {
    const path = knownPath(file)
    const number = lineNumber(line)
    return '`' + (path || 'path withheld') + (path && number ? ':' + number : '') + '`'
  }

  function summarizeFailure(spec, test) {
    const result = test.results?.at(-1)
    const errorLocation = result?.errorLocation
    const testPath = knownPath(spec.file)
    const line = testPath && knownPath(errorLocation?.file) === testPath && lineNumber(errorLocation.line)
    const browser = /^(?:live-)?mobile-(?:375|430)$/.test(test.projectName) ? ' · ' + test.projectName : ''
    const timedOut = result?.status === 'timedOut' ? ' · timed out' : ''
    const steps = result?.steps ?? []
    const failedStep = steps.findIndex(step => step.error) + 1
    const step = failedStep ? ' · failed step ' + failedStep : steps.length ? ' · last recorded step ' + steps.length : ''
    return location({ file: spec.file, line: line || spec.line }) + ' · browser test failed' + browser + timedOut + step
  }

  function summarizeSuite(suite) {
    return [
      ...(suite.specs ?? []).flatMap(spec => spec.tests
        .filter(test => test.status === 'unexpected')
        .map(test => summarizeFailure(spec, test))),
      ...(suite.suites ?? []).flatMap(summarizeSuite),
    ]
  }

  const runnerErrors = report.errors.map(error => {
    const message = typeof error.message === 'string' ? error.message : ''
    if (/^Timed out waiting \d+ms from config\.webServer\.$/.test(message)) return 'Test web server startup timed out'
    if (message.startsWith('Process from config.webServer ')) return 'Test web server exited during startup'
    return error.location ? location(error.location) + ' · browser runner error' : 'Browser runner error'
  })
  return [...runnerErrors, ...report.suites.flatMap(summarizeSuite)]
}

function formatSummary(heading, rows, limit, overview = rows.length + ' matching entries') {
  const unique = [...new Set(rows)]
  const details = unique.slice(0, limit).map(row => '- ' + row)
  if (unique.length > limit) details.push('- ' + (unique.length - limit) + ' additional entries')
  return ['### ' + heading, '', overview, '', ...details, ''].join('\n')
}

const summarize = { secrets: summarizeSecrets, images: summarizeImages, vitest: summarizeVitest, playwright: summarizePlaywright }
const heading = field(label, identifier) ?? 'Security diagnostics'
let summary
let log
try {
  const report = JSON.parse(readFileSync(filename, 'utf8'))
  const { rows, overview } = kind === 'zap' ? summarizeZap(report) : { rows: summarize[kind](report) }
  summary = formatSummary(heading, rows, summaryLimit, overview)
  log = formatSummary(heading, rows, logLimit, overview)
} catch {
  summary = '### ' + heading + '\n\nStructured report unavailable. Review the diagnostics in a trusted local run.\n'
  log = summary
  if (kind === 'zap') process.exitCode = 1
}

if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + '\n')
console.log(log)
