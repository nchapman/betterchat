import { describe, expect, it } from 'vitest';
import { callbackUri, captureCallback, pendingKey } from './mcp-oauth';
describe('MCP isolated callback', () => {
  const nonce = '12345678-1234-1234-1234-123456789012';
  function browser(record: unknown) {
    const values = new Map([[pendingKey, JSON.stringify(record)]]);
    let replaced = '';
    return {
      location: {
        href: 'https://chat.test/base/?mcp_oauth_callback=1&state=expected&code=secret',
      },
      history: {
        replaceState: (_: unknown, __: string, value: unknown) => {
          replaced = String(value);
        },
      },
      sessionStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        removeItem: (key: string) => {
          values.delete(key);
        },
      },
      values,
      replaced: () => replaced,
    };
  }
  const pending = {
    state: 'expected',
    nonce,
    channelName: `betterchat-mcp-${nonce}`,
    expiresAt: new Date(Date.now() + 60000).toISOString(),
    redirectUri: 'https://chat.test/base/?mcp_oauth_callback=1',
  };
  it('preserves deployment prefix', () =>
    expect(callbackUri('https://chat.test/base/?x=1')).toBe(
      pending.redirectUri,
    ));
  it.each([
    null,
    { ...pending, state: 'wrong' },
    { ...pending, expiresAt: '2000-01-01T00:00:00Z' },
    { ...pending, channelName: 'untrusted' },
    { ...pending, redirectUri: 'https://other.test/' },
  ])('rejects unsolicited or mismatched local record %j', (record) => {
    const b = browser(record);
    expect(() => captureCallback(b as unknown as Window)).toThrow(
      'No matching',
    );
    expect(b.replaced()).not.toContain('secret');
    expect(b.values.size).toBe(0);
  });
  it('consumes the local record once and strips query secrets', () => {
    const b = browser(pending);
    expect(captureCallback(b as unknown as Window).message).toMatchObject({
      code: 'secret',
    });
    expect(b.replaced()).toBe('/base/?mcp_oauth_callback=1');
    expect(() => captureCallback(b as unknown as Window)).toThrow();
  });
  it('fails closed with blocked storage', () => {
    const b = browser(pending);
    b.sessionStorage.getItem = () => {
      throw new Error('blocked');
    };
    expect(() => captureCallback(b as unknown as Window)).toThrow(
      'No matching',
    );
    expect(b.replaced()).not.toContain('secret');
  });
});
