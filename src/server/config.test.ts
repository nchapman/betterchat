import { describe, expect, it } from 'vitest';
import { readConfig } from './config.js';

describe('server configuration', () => {
  it('defaults to a loopback-only development server', () => {
    expect(readConfig({})).toMatchObject({
      host: '127.0.0.1',
      port: 3000,
      production: false,
      allowedOrigins: [],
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
      allowedOrigins: ['https://chat.example.com', 'http://localhost:5173'],
    });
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
