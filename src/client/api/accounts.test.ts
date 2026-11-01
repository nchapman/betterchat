import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAccountClient } from './accounts';

const validUser = {
  id: 'af7fa2a9-20cd-4327-9e9d-cb2f205849d1',
  username: 'owner_user',
  displayName: 'Owner',
  role: 'owner',
  mustChangePassword: false,
};
const validSession = {
  user: validUser,
  csrfToken: 'c'.repeat(32),
  sessionToken: 's'.repeat(32),
};

afterEach(() => vi.restoreAllMocks());

describe('account API client', () => {
  it('keeps remote bearer credentials in request headers and uses same-origin cookies', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json(validSession));
    const client = createAccountClient(
      'https://chat.example.com/workspace/',
      't'.repeat(32),
      fetcher,
    );

    await client.login({
      username: 'owner_user',
      password: 'long enough password',
    });

    expect(fetcher).toHaveBeenCalledWith(
      'https://chat.example.com/workspace/api/v1/auth/login',
      expect.objectContaining({
        credentials: 'same-origin',
        headers: expect.objectContaining({
          Accept: 'application/json',
          Authorization: `Bearer ${'t'.repeat(32)}`,
          'Content-Type': 'application/json',
        }),
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it('sends the CSRF token when logging out of a cookie session', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ ok: true }));
    const client = createAccountClient(
      'http://localhost:3000',
      undefined,
      fetcher,
    );

    await client.logout('c'.repeat(32));

    expect(fetcher).toHaveBeenCalledWith(
      'http://localhost:3000/api/v1/auth/logout',
      expect.objectContaining({
        method: 'POST',
        credentials: 'same-origin',
        headers: expect.objectContaining({ 'X-CSRF-Token': 'c'.repeat(32) }),
      }),
    );
  });

  it('rejects incompatible current-session and login responses with a useful error', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ user: validUser }));
    const client = createAccountClient(
      'http://localhost:3000',
      undefined,
      fetcher,
    );

    await expect(client.current()).rejects.toThrow('not compatible');
    await expect(
      client.login({
        username: 'owner_user',
        password: 'long enough password',
      }),
    ).rejects.toThrow('not compatible');
  });

  it('turns an account request timeout into a recoverable API error', async () => {
    const timeout = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal);
    const fetcher = vi.fn<typeof fetch>().mockImplementation(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(new DOMException('Aborted', 'AbortError')),
            { once: true },
          );
        }),
    );
    const pending = createAccountClient(
      'http://localhost:3000',
      undefined,
      fetcher,
    ).status();

    timeout.abort();

    await expect(pending).rejects.toMatchObject({
      status: 0,
      message: expect.stringContaining('did not respond in time'),
    });
  });

  it('turns network and CORS failures into actionable messages', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new TypeError('Failed to fetch'));

    await expect(
      createAccountClient('http://localhost:3000', undefined, fetcher).status(),
    ).rejects.toThrow('confirm the server allows this frontend origin');
  });

  it('does not misreport caller cancellation as a timeout', async () => {
    const timeout = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal);
    const caller = new AbortController();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(new DOMException('Aborted', 'AbortError')),
            { once: true },
          );
        }),
    );
    const pending = createAccountClient(
      'http://localhost:3000',
      undefined,
      fetcher,
    ).status(caller.signal);

    caller.abort();

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});
