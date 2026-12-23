const { defineConfig } = require('vitest/config');

module.exports = defineConfig({
  test: {
    globals: true,
    include: ['tests/**/*.test.js'],
    testTimeout: 20000,
    hookTimeout: 20000,
    // Each file boots its own WASM Postgres; one worker per core starves them and beforeAll times out.
    minWorkers: 1,
    maxWorkers: 4,
    pool: 'forks', // isolate each test file in its own process (fresh require cache -> fresh SQLite file per file)
  },
});
