const { defineConfig } = require('@playwright/test');
module.exports = defineConfig({
  testDir: 'e2e',
  workers: 1,
  timeout: 120000,
  expect: { timeout: 12000 },
  outputDir: 'test-results',
  use: {
    actionTimeout: 12000,
    headless: true,
    launchOptions: {
      executablePath: process.env.CHROMIUM_PATH || undefined,
    },
  },
});
