import { describe, expect, it } from 'vitest';
import { readConfig } from './config.js';

describe('server configuration', () => {
  it('defaults to a loopback-only development server', () => {
    expect(readConfig({})).toMatchObject({
      host: '127.0.0.1',
      port: 3000,
      production: false,
      allowedOrigins: [],
      cookieSecure: false,
      setupToken: undefined,
    });
  });

  it('accepts explicit deployment settings', () => {
    expect(
      readConfig({
        PORT: '8080',
        NODE_ENV: 'production',
        ALLOWED_ORIGINS: 'https://chat.example.com, http://localhost:5173',
      }),
    ).toMatchObject({
      port: 8080,
      production: true,
      cookieSecure: true,
      allowedOrigins: ['https://chat.example.com', 'http://localhost:5173'],
    });
  });

  it.each(['short', ''])(
    'rejects an unsafe configured setup token',
    (SETUP_TOKEN) => {
      expect(() => readConfig({ SETUP_TOKEN })).toThrow('SETUP_TOKEN');
    },
  );

  it('allows explicit secure-cookie policy for TLS proxy deployments', () => {
    expect(
      readConfig({ NODE_ENV: 'development', COOKIE_SECURE: 'true' })
        .cookieSecure,
    ).toBe(true);
    expect(
      readConfig({ NODE_ENV: 'production', COOKIE_SECURE: 'false' })
        .cookieSecure,
    ).toBe(false);
  });

  it.each(['0', '65536', 'abc', '3.5', ''])(
    'rejects invalid port %s',
    (PORT) => {
      expect(() => readConfig({ PORT })).toThrow('PORT');
    },
  );

  it.each([
    '*',
    'null',
    'https://chat.example.com/',
    'https://chat.example.com/path',
    'https://user:secret@chat.example.com',
    'file:///tmp',
  ])('rejects a non-origin CORS value %s', (ALLOWED_ORIGINS) => {
    expect(() => readConfig({ ALLOWED_ORIGINS })).toThrow('ALLOWED_ORIGINS');
  });
});

it('requires a separate explicit extraction egress acknowledgement and validates its endpoint', () => {
  expect(
    readConfig({ PARALLEL_API_KEY: 'key', SEARCH_RETENTION_CONFIRMED: 'true' })
      .webSearch.extractionEgressConfirmed,
  ).toBe(false);
  expect(
    readConfig({
      EXTRACTION_EGRESS_CONFIRMED: 'true',
      EXTRACT_PARALLEL_URL: 'http://gateway/extract',
    }).webSearch,
  ).toMatchObject({
    extractionEgressConfirmed: true,
    extractParallelUrl: 'http://gateway/extract',
  });
  expect(() => readConfig({ EXTRACTION_EGRESS_CONFIRMED: 'yes' })).toThrow(
    'EXTRACTION_EGRESS_CONFIRMED',
  );
  expect(() => readConfig({ EXTRACT_PARALLEL_URL: 'file:///secret' })).toThrow(
    'EXTRACT_PARALLEL_URL',
  );
});
