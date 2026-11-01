import {
  authResponseSchema,
  authSessionSchema,
  authStatusSchema,
  type AuthResponse,
  userSchema,
  managedUserSchema,
} from '../../shared/auth';
import { API_PATH, apiErrorSchema } from '../../shared/api';

export class AccountApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const incompatibleResponse = () =>
  new AccountApiError(
    0,
    'This server returned an account response that is not compatible with this version of BetterChat.',
  );

export function createAccountClient(
  serverUrl: string,
  sessionToken?: string,
  fetcher: typeof fetch = globalThis.fetch,
) {
  const base = `${serverUrl.replace(/\/+$/, '')}${API_PATH}/auth`;
  const headers = () => ({
    Accept: 'application/json',
    ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
  });

  async function request(path: string, init: RequestInit = {}) {
    const timeout = AbortSignal.timeout(10_000);
    const signal = init.signal
      ? AbortSignal.any([init.signal, timeout])
      : timeout;
    try {
      const response = await fetcher(`${base}${path}`, {
        ...init,
        credentials: 'same-origin',
        redirect: 'error',
        signal,
        headers: { ...headers(), ...init.headers },
      });
      let body: unknown;
      try {
        body = await response.json();
      } catch (cause) {
        if (signal.aborted) throw cause;
      }
      if (!response.ok) {
        const parsed = apiErrorSchema.safeParse(body);
        throw new AccountApiError(
          response.status,
          parsed.success
            ? parsed.data.error.message
            : `Account request failed (${response.status}).`,
        );
      }
      return body;
    } catch (cause) {
      if (cause instanceof AccountApiError) throw cause;
      if (init.signal?.aborted) throw cause;
      if (timeout.aborted) {
        throw new AccountApiError(
          0,
          'The account server did not respond in time. Check the connection and try again.',
        );
      }
      throw new AccountApiError(
        0,
        'Could not reach the account server. Check the connection and confirm the server allows this frontend origin.',
      );
    }
  }

  async function post(bodyPath: string, body: unknown): Promise<AuthResponse> {
    const response = await request(bodyPath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const parsed = authResponseSchema.safeParse(response);
    if (!parsed.success) throw incompatibleResponse();
    return parsed.data;
  }

  const mutate = (path: string, body: unknown, csrfToken?: string) =>
    request(`/account${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
      },
      body: JSON.stringify(body),
    });
  return {
    changePassword: (
      input: { currentPassword: string; password: string },
      csrfToken?: string,
    ) => mutate('/password', input, csrfToken),
    logoutAll: (csrfToken?: string) => mutate('/logout-all', {}, csrfToken),
    async updateProfile(displayName: string, csrfToken?: string) {
      return userSchema.parse(
        await mutate('/profile', { displayName }, csrfToken),
      );
    },
    async users(signal?: AbortSignal) {
      return managedUserSchema
        .array()
        .parse(await request('/account/users', signal ? { signal } : {}));
    },
    async createMember(
      input: { username: string; displayName: string; password: string },
      csrfToken?: string,
    ) {
      return managedUserSchema.parse(await mutate('/users', input, csrfToken));
    },
    async manageMember(
      id: string,
      action:
        | { action: 'disable'; disabled: boolean }
        | { action: 'resetPassword'; password: string },
      csrfToken?: string,
    ) {
      return managedUserSchema.parse(
        await mutate(`/users/${encodeURIComponent(id)}`, action, csrfToken),
      );
    },
    async status(signal?: AbortSignal) {
      const body = await request('/status', signal ? { signal } : {});
      const parsed = authStatusSchema.safeParse(body);
      if (!parsed.success) throw incompatibleResponse();
      return parsed.data;
    },
    async current(signal?: AbortSignal) {
      const body = await request('/me', signal ? { signal } : {});
      const parsed = authSessionSchema.safeParse(body);
      if (!parsed.success) throw incompatibleResponse();
      return parsed.data;
    },
    setup(input: {
      setupToken: string;
      username: string;
      displayName: string;
      password: string;
    }) {
      return post('/setup', input);
    },
    login(input: { username: string; password: string }) {
      return post('/login', input);
    },
    async logout(csrfToken?: string) {
      await request('/logout', {
        method: 'POST',
        ...(csrfToken ? { headers: { 'X-CSRF-Token': csrfToken } } : {}),
      });
    },
  };
}
