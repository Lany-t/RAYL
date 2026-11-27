import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // PostgreSQL suites share the same database and the singleton first administrator.
    fileParallelism: !process.env.RAYL_TEST_DATABASE_URL,
  },
})
