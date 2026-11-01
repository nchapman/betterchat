import { randomBytes, randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../db/database.js';
import { providers, users } from '../db/schema.js';
import { SecretBox, loadSecretKey } from './secret-box.js';
import { ProviderService } from './providers.js';

const cleanup: (() => void)[] = [];
afterEach(() =>
  cleanup
    .splice(0)
    .reverse()
    .forEach((fn) => fn()),
);
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'betterchat-providers-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const database = openDatabase(dir);
  cleanup.push(() => database.close());
  const owner = randomUUID(),
    other = randomUUID(),
    member = randomUUID();
  for (const id of [owner, other, member])
    database.db
      .insert(users)
      .values({
        id,
        username: id,
        displayName: 'User',
        passwordHash: 'unused',
        role: id === member ? 'member' : 'owner',
        createdAt: Date.now(),
      })
      .run();
  const key = loadSecretKey(join(dir, 'encryption.key'), false);
  return {
    dir,
    database,
    owner,
    other,
    member,
    key,
    service: new ProviderService(database.db, new SecretBox(key), false),
  };
}
const input = {
  name: 'Local',
  scope: 'personal' as const,
  baseURL: 'http://localhost:11313/v1',
  model: 'local-model',
  apiKey: 'secret-api-key',
  headers: { 'X-Provider-Token': 'secret-header' },
};

describe('encrypted provider connections', () => {
  it('persists overrides, retains omitted values, clears explicit arrays, and isolates connections', async () => {
    const { service, owner, other, member, dir, key } = fixture();
    const modelOverrides = [
      { id: 'manual', imageInput: false, contextWindow: 1234 },
    ];
    const saved = service.save(owner, { ...input, modelOverrides });
    expect(saved.modelOverrides).toEqual(modelOverrides);
    expect(() => service.resolve(other, saved.id)).toThrow('not found');
    const reopened = openDatabase(dir);
    try {
      const restored = new ProviderService(
        reopened.db,
        new SecretBox(key),
        false,
      );
      expect(restored.resolve(owner, saved.id).modelOverrides).toEqual(
        modelOverrides,
      );
    } finally {
      reopened.close();
    }
    service.save(owner, input, saved.id);
    expect(service.resolve(owner, saved.id).modelOverrides).toEqual(
      modelOverrides,
    );
    const shared = service.save(owner, {
      ...input,
      scope: 'shared',
      modelOverrides,
    });
    expect(service.list(member)[0]).not.toHaveProperty('modelOverrides');
    expect(() =>
      service.save(member, { ...input, modelOverrides: [] }, shared.id),
    ).toThrow('Only the instance owner');
    const unrelated = service.save(owner, input);
    expect(service.resolve(owner, unrelated.id).modelOverrides).toEqual([]);
    service.save(owner, { ...input, modelOverrides: [] }, saved.id);
    expect(service.resolve(owner, saved.id).modelOverrides).toEqual([]);
  });

  it('rejects duplicate, oversized and invalid overrides without saving', () => {
    const { service, owner } = fixture();
    const invalid = [
      [{ id: 'a' }, { id: 'a' }],
      Array.from({ length: 33 }, (_, i) => ({ id: String(i) })),
      [{ id: 'a', contextWindow: 0 }],
      [{ id: 'a', contextWindow: 10_000_001 }],
      [{ id: 'a', contextWindow: 1.5 }],
      [{ id: 'a', imageInput: 'false' }],
      [{ id: 'a', extra: true }],
      [{ id: '' }],
    ];
    for (const modelOverrides of invalid) {
      expect(() =>
        service.save(owner, { ...input, modelOverrides } as never),
      ).toThrow('Invalid provider');
    }
    expect(service.list(owner)).toEqual([]);
  });

  it('redacts credentials and persists authenticated encryption across reopen', () => {
    const { service, owner, database, dir, key } = fixture();
    const saved = service.save(owner, input);
    expect(saved).toMatchObject({ hasCredentials: true, canManage: true });
    expect(JSON.stringify(service.list(owner))).not.toContain('secret');
    const raw = database.db.select().from(providers).get()!;
    expect(raw.credentials).not.toContain(input.apiKey);
    expect(raw.credentials).not.toContain('secret-header');
    const reopened = openDatabase(dir);
    try {
      const restored = new ProviderService(
        reopened.db,
        new SecretBox(loadSecretKey(join(dir, 'encryption.key'), true)),
        false,
      );
      expect(restored.resolve(owner, saved.id)).toMatchObject({
        apiKey: input.apiKey,
        headers: input.headers,
      });
      expect(loadSecretKey(join(dir, 'encryption.key'), true)).toEqual(key);
    } finally {
      reopened.close();
    }
    expect(statSync(join(dir, 'encryption.key')).mode & 0o777).toBe(0o600);
  });
  it('isolates private connections and lets members use but not manage shared connections', () => {
    const { service, owner, other, member } = fixture();
    const personal = service.save(owner, input);
    expect(service.list(other)).toEqual([]);
    expect(() => service.resolve(other, personal.id)).toThrow('not found');
    expect(() => service.delete(other, personal.id)).toThrow('not found');
    const shared = service.save(owner, { ...input, scope: 'shared' });
    expect(service.list(member)).toEqual([
      expect.objectContaining({ id: shared.id, canManage: false }),
    ]);
    expect(service.list(member)[0]).not.toHaveProperty('baseURL');
    expect(service.resolve(member, shared.id).model).toBe('local-model');
    expect(() => service.save(member, input)).toThrow(
      'Only the instance owner',
    );
    expect(() => service.delete(member, shared.id)).toThrow('administrator');
  });
  it('retains omitted secrets on updates and clears explicit empty values', () => {
    const { service, owner } = fixture();
    const saved = service.save(owner, input);
    const publicInput = {
      name: input.name,
      scope: input.scope,
      baseURL: input.baseURL,
      model: input.model,
    };
    service.save(owner, { ...publicInput, name: 'Renamed' }, saved.id);
    expect(service.resolve(owner, saved.id)).toMatchObject({
      apiKey: input.apiKey,
      headers: input.headers,
    });
    service.save(owner, { ...publicInput, apiKey: '', headers: {} }, saved.id);
    expect(service.list(owner)[0]?.hasCredentials).toBe(false);
    service.delete(owner, saved.id);
    expect(() => service.resolve(owner, saved.id)).toThrow('not found');
  });
  it('rejects unsafe URL and header configuration without persisting it', () => {
    const { service, owner } = fixture();
    for (const baseURL of [
      'file:///etc/passwd',
      'https://user:secret@example.com/v1',
      'https://example.com/?key=secret',
    ]) {
      expect(() => service.save(owner, { ...input, baseURL })).toThrow(
        'Invalid provider',
      );
    }
    for (const headers of [
      { Host: 'example.com' },
      { Authorization: 'secret' },
      { Cookie: 'session' },
      { 'X-Test': 'a\r\nb' },
    ]) {
      expect(() => service.save(owner, { ...input, headers })).toThrow(
        'Invalid provider',
      );
    }
    expect(service.list(owner)).toEqual([]);
  });
  it('keeps other connections accessible and allows deleting a corrupt credential record', () => {
    const { service, owner, database } = fixture();
    const broken = service.save(owner, input);
    const healthy = service.save(owner, { ...input, name: 'Healthy' });
    database.db
      .update(providers)
      .set({ credentials: 'corrupted' })
      .where(eq(providers.id, broken.id))
      .run();
    expect(service.list(owner)).toHaveLength(2);
    expect(service.resolve(owner, healthy.id).apiKey).toBe(input.apiKey);
    expect(() => service.resolve(owner, broken.id)).toThrow();
    service.delete(owner, broken.id);
    expect(service.list(owner)).toHaveLength(1);
  });
  it('fails closed for missing keys and tampered or relocated ciphertext', () => {
    const { service, owner, database, dir, key } = fixture();
    const saved = service.save(owner, input);
    const row = database.db.select().from(providers).get()!;
    const box = new SecretBox(key);
    expect(() => box.open(row.credentials, randomUUID())).toThrow();
    expect(() =>
      new SecretBox(randomBytes(32)).open(row.credentials, saved.id),
    ).toThrow();
    const bytes = readFileSync(join(dir, 'encryption.key'));
    expect(bytes.length).toBe(32);
    unlinkSync(join(dir, 'encryption.key'));
    expect(() => loadSecretKey(join(dir, 'encryption.key'), true)).toThrow(
      'missing',
    );
  });
});
