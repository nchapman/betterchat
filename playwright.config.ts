import { defineConfig, devices } from '@playwright/test';

const browser = process.env.E2E_BROWSER ?? 'chromium';
const browserDevices = {
  chromium: devices['Desktop Chrome'],
  firefox: devices['Desktop Firefox'],
  webkit: devices['Desktop Safari'],
};
if (!Object.hasOwn(browserDevices, browser))
  throw new Error('E2E_BROWSER must be chromium, firefox, or webkit.');

export default defineConfig({
  testDir: './tests/e2e',
  globalSetup: './tests/e2e/global-setup.ts',
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: 'http://127.0.0.1:4173',
    storageState: 'tests/e2e/.auth/owner.json',
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: browser,
      use: browserDevices[browser as keyof typeof browserDevices],
    },
  ],
  webServer: {
    command: 'pnpm exec tsx tests/e2e/server.ts',
    port: 4173,
    reuseExistingServer: false,
  },
});
