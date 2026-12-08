import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Member, SessionInfo } from '../../shared/api.js';
import {
  startTestServer,
  type TestServer,
} from '../../../tests/helpers/server.js';

let server: TestServer;

beforeEach(async () => {
  server = await startTestServer();
});

afterEach(async () => {
  await server.close();
});

describe('setup and sessions', () => {
  it('asks for setup until the owner account exists', async () => {
    expect(await server.owner.json<SessionInfo>('/api/session')).toEqual({
      user: null,
      setupRequired: true,
    });

    await server.setup();

    const session = await server.owner.json<SessionInfo>('/api/session');
    expect(session.setupRequired).toBe(false);
    expect(session.user).toMatchObject({ username: 'owner', role: 'owner' });
  });

  it('keeps authenticated data and session failures out of HTTP caches', async () => {
    await server.setup();
    for (const response of [
      await server.owner.request('/api/session'),
      await server.owner.request('/api/chats'),
      await server.client().request('/api/chats'),
    ])
      expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('allows setup only once', async () => {
    await server.setup();
    const response = await server.client().request('/api/setup', {
      method: 'POST',
      json: { username: 'intruder', displayName: 'X', password: 'password123' },
    });
    expect(response.status).toBe(409);
  });

  it('requires a session for the API', async () => {
    await server.setup();
    expect((await server.client().request('/api/chats')).status).toBe(401);
  });

  it('signs in with the right password only', async () => {
    await server.setup();
    const visitor = server.client();
    const wrong = await visitor.request('/api/login', {
      method: 'POST',
      json: { username: 'owner', password: 'nope-nope' },
    });
    expect(wrong.status).toBe(401);

    await visitor.json('/api/login', {
      method: 'POST',
      json: { username: 'OWNER', password: 'password123' },
    });

    expect(
      (await visitor.json<SessionInfo>('/api/session')).user?.username,
    ).toBe('owner');
  });

  it('ends the session on logout', async () => {
    await server.setup();
    await server.owner.request('/api/logout', { method: 'POST' });
    expect((await server.owner.request('/api/chats')).status).toBe(401);
  });

  it('rejects cross-site form posts', async () => {
    await server.setup();
    const response = await server.owner.request('/api/files', {
      method: 'POST',
      headers: { Origin: 'https://evil.example' },
      body: new FormData(),
    });
    expect(response.status).toBe(403);
  });
});

describe('bearer-token sessions', () => {
  it('returns a token on login and accepts it as a bearer header', async () => {
    await server.setup();
    const login = await server.raw('/api/login', {
      method: 'POST',
      json: { username: 'owner', password: 'password123' },
    });
    const { token } = (await login.json()) as { token: string };
    expect(token).toBeTruthy();

    const chats = await server.raw('/api/chats', {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(chats.status).toBe(200);
  });

  it('rejects an invalid bearer token', async () => {
    await server.setup();
    const chats = await server.raw('/api/chats', {
      headers: { Authorization: 'Bearer not-a-real-token' },
    });
    expect(chats.status).toBe(401);
  });

  it('ends the bearer session on logout', async () => {
    await server.setup();
    const login = await server.raw('/api/login', {
      method: 'POST',
      json: { username: 'owner', password: 'password123' },
    });
    const { token } = (await login.json()) as { token: string };

    const logout = await server.raw('/api/logout', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(logout.status).toBe(204);

    const chats = await server.raw('/api/chats', {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(chats.status).toBe(401);
  });
});

describe('accounts', () => {
  beforeEach(async () => {
    await server.setup();
  });

  it('lets the owner manage members', async () => {
    const member = await server.addMember('alice');
    const members = await server.owner.json<Member[]>('/api/members');
    const alice = members.find((entry) => entry.username === 'alice')!;

    await server.owner.json(`/api/members/${alice.id}/password`, {
      method: 'POST',
      json: { password: 'new-password' },
    });
    await server.owner.request(`/api/members/${alice.id}`, {
      method: 'DELETE',
    });

    expect((await member.request('/api/chats')).status).toBe(401);
    expect(await server.owner.json<Member[]>('/api/members')).toHaveLength(1);
  });

  it('keeps member management away from members', async () => {
    const member = await server.addMember('bob');
    expect((await member.request('/api/members')).status).toBe(403);
  });

  it('changes a password after checking the current one', async () => {
    const wrong = await server.owner.request('/api/me/password', {
      method: 'POST',
      json: { currentPassword: 'wrong-pass', newPassword: 'another-password' },
    });
    expect(wrong.status).toBe(400);

    await server.owner.json('/api/me/password', {
      method: 'POST',
      json: { currentPassword: 'password123', newPassword: 'another-password' },
    });

    const visitor = server.client();
    const login = await visitor.request('/api/login', {
      method: 'POST',
      json: { username: 'owner', password: 'another-password' },
    });
    expect(login.status).toBe(200);
    expect((await server.owner.request('/api/chats')).status).toBe(200);
  });

  it('saves profile instructions', async () => {
    await server.owner.json('/api/me', {
      method: 'PATCH',
      json: { displayName: 'The Owner', instructions: 'Be brief.' },
    });
    const session = await server.owner.json<SessionInfo>('/api/session');
    expect(session.user).toMatchObject({
      displayName: 'The Owner',
      instructions: 'Be brief.',
    });
  });
});
