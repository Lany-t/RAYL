import { defineConfig } from 'vitest/config'

const securityReport = process.env.RAYL_SECURITY_VITEST_REPORT

export default defineConfig({
  test: {
    // PostgreSQL suites share the same database and the singleton first administrator.
    fileParallelism: !process.env.RAYL_TEST_DATABASE_URL,
    ...(securityReport && {
      reporters: ['default', 'json'],
      outputFile: { json: securityReport },
      includeTaskLocation: true,
    }),
  },
})
