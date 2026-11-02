import { defineConfig, devices } from '@playwright/test';
import { AUTH_E2E_DATA_DIR } from './tests/fixtures/auth-e2e-constants';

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
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: 'http://127.0.0.1:4173',
    trace: 'retain-on-failure',
  },
  // Run engines sequentially: the account fixtures intentionally share one database.
  projects: [
    {
      name: browser,
      use: { ...browserDevices[browser as keyof typeof browserDevices] },
    },
  ],
  webServer: [
    {
      command: 'pnpm exec tsx tests/fixtures/mcp-oauth-server.ts',
      port: 4188,
      reuseExistingServer: false,
    },
    {
      command: 'pnpm exec tsx tests/fixtures/mcp-server.ts',
      port: 4178,
      reuseExistingServer: false,
    },
    {
      command: 'pnpm exec tsx tests/fixtures/server.ts',
      url: 'http://127.0.0.1:4175/healthz',
    },
    {
      command:
        'pnpm exec tsx tests/fixtures/reset-auth-db.ts && pnpm exec tsx tests/fixtures/account-server.ts',
      url: 'http://127.0.0.1:4176/healthz',
      reuseExistingServer: false,
      env: {
        NODE_ENV: 'production',
        MODELS_DEV_ENABLED: 'false',
        HOST: '127.0.0.1',
        PORT: '4176',
        PARALLEL_API_KEY: 'fixture-search-key',
        BRAVE_SEARCH_API_KEY: 'fixture-search-key',
        SEARCH_RETENTION_CONFIRMED: 'true',
        EXTRACTION_EGRESS_CONFIRMED: 'true',
        EXTRACT_PARALLEL_URL: 'http://127.0.0.1:4175/search/parallel/extract',
        SEARCH_PARALLEL_URL: 'http://127.0.0.1:4175/search/parallel',
        SEARCH_BRAVE_URL: 'http://127.0.0.1:4175/search/brave',
        DATA_DIR: AUTH_E2E_DATA_DIR,
        ALLOWED_ORIGINS: 'http://127.0.0.1:4173',
        SETUP_TOKEN: 'e2e-owner-bootstrap-token-32chars',
        CHAT_SPIKE_ENABLED: 'true',
        CHAT_SPIKE_TOKEN: 'test-access-token-with-at-least-32-characters',
        CHAT_SPIKE_PROVIDER_URL: 'http://127.0.0.1:4175/v1',
        CHAT_SPIKE_MODEL: 'fixture-model',
        CHAT_SPIKE_API_KEY: 'fixture-provider-key',
      },
    },
    {
      command: 'pnpm start',
      url: 'http://127.0.0.1:4177/healthz',
      reuseExistingServer: false,
      env: {
        NODE_ENV: 'production',
        MODELS_DEV_ENABLED: 'false',
        HOST: '127.0.0.1',
        PORT: '4177',
        DATA_DIR: AUTH_E2E_DATA_DIR,
        ALLOWED_ORIGINS: 'http://127.0.0.1:4173',
        SETUP_TOKEN: 'e2e-owner-bootstrap-token-32chars',
        CHAT_SPIKE_ENABLED: 'true',
        CHAT_SPIKE_TOKEN: 'test-access-token-with-at-least-32-characters',
        CHAT_SPIKE_PROVIDER_URL: 'http://127.0.0.1:4175/v1',
        CHAT_SPIKE_MODEL: 'fixture-model',
        CHAT_SPIKE_API_KEY: 'fixture-provider-key',
      },
    },
    {
      command: 'pnpm start',
      url: 'http://127.0.0.1:4173/healthz',
      env: {
        NODE_ENV: 'production',
        MODELS_DEV_ENABLED: 'false',
        HOST: '127.0.0.1',
        PORT: '4173',
        DATA_DIR: '.data/e2e-primary',
        ALLOWED_ORIGINS: '',
        CHAT_SPIKE_ENABLED: 'false',
      },
    },
    {
      command: 'pnpm start',
      url: 'http://127.0.0.1:4174/healthz',
      env: {
        NODE_ENV: 'production',
        MODELS_DEV_ENABLED: 'false',
        HOST: '127.0.0.1',
        PORT: '4174',
        DATA_DIR: '.data/e2e-remote',
        ALLOWED_ORIGINS: 'http://127.0.0.1:4173',
        CHAT_SPIKE_ENABLED: 'true',
        CHAT_SPIKE_TOKEN: 'test-access-token-with-at-least-32-characters',
        CHAT_SPIKE_PROVIDER_URL: 'http://127.0.0.1:4175/v1',
        CHAT_SPIKE_MODEL: 'fixture-model',
        CHAT_SPIKE_API_KEY: 'fixture-provider-key',
      },
    },
  ],
});
