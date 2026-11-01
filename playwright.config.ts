import { defineConfig, devices } from '@playwright/test';
import { AUTH_E2E_DATA_DIR } from './tests/fixtures/auth-e2e-constants';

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
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: 'pnpm exec tsx tests/fixtures/server.ts',
      url: 'http://127.0.0.1:4175/healthz',
    },
    {
      command: 'pnpm exec tsx tests/fixtures/reset-auth-db.ts && pnpm start',
      url: 'http://127.0.0.1:4176/healthz',
      reuseExistingServer: false,
      env: {
        NODE_ENV: 'production',
        HOST: '127.0.0.1',
        PORT: '4176',
        DATA_DIR: AUTH_E2E_DATA_DIR,
        ALLOWED_ORIGINS: 'http://127.0.0.1:4173',
        SETUP_TOKEN: 'e2e-owner-bootstrap-token-32chars',
        CHAT_SPIKE_ENABLED: 'false',
      },
    },
    {
      command: 'pnpm start',
      url: 'http://127.0.0.1:4173/healthz',
      env: {
        NODE_ENV: 'production',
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
