import { test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { DocumentService } from '../src/server/services/documents.js';
import { richDocumentFixtures } from '../tests/fixtures/rich-documents.js';
import assert from 'node:assert/strict';
import {
  realpathSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { openDatabase } from '../src/server/db/database.js';
import { documents, providers, users } from '../src/server/db/schema.js';
import { loadSecretKey, SecretBox } from '../src/server/services/secret-box.js';
import { run } from './instance-backup.js';

function fixture(fn: (root: string, data: string, backup: string) => void) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'betterchat-backup-'));
  const data = join(root, 'data ; $literal');
  mkdirSync(data);
  for (const [name, content] of Object.entries({
    'app.sqlite': 'database',
    'app.sqlite-wal': 'uncheckpointed',
    'app.sqlite-shm': 'shared',
    'encryption.key': 'k'.repeat(32),
  }))
    writeFileSync(join(data, name), content);
  mkdirSync(join(data, 'uploads'));
  writeFileSync(join(data, 'uploads', 'file'), 'attachment');
  mkdirSync(join(data, 'derived'));
  try {
    fn(root, data, join(root, 'backup'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
const stopped = '--server-stopped';
test('stopped SQLite and its real key restore decryptable provider credentials and binary uploads', () => {
  const root = mkdtempSync(
    join(realpathSync(tmpdir()), 'betterchat-sqlite-backup-'),
  );
  const data = join(root, 'data');
  const backup = join(root, 'backup');
  const restored = join(root, 'restored');
  try {
    const source = openDatabase(data);
    const secret = 'roundtrip-only-provider-secret';
    const providerId = 'roundtrip-provider';
    let serverId: string;
    let key: Buffer;
    let credentials: string;
    const upload = Buffer.from([
      0x00, 0xff, 0x89, 0x50, 0x0d, 0x0a, 0x80, 0x01,
    ]);
    try {
      serverId = source.serverId;
      key = loadSecretKey(join(data, 'encryption.key'), false);
      credentials = new SecretBox(key).seal(secret, providerId);
      source.db
        .insert(users)
        .values({
          id: 'owner',
          username: 'restore-owner',
          displayName: 'Restore Owner',
          passwordHash: 'unused-test-password-hash',
          role: 'owner',
          createdAt: 1,
        })
        .run();
      source.db
        .insert(providers)
        .values({
          id: providerId,
          ownerId: 'owner',
          scope: 'personal',
          name: 'Restore provider',
          baseURL: 'https://example.invalid/v1',
          model: 'test-model',
          credentials,
          createdAt: 1,
          updatedAt: 1,
        })
        .run();
      mkdirSync(join(data, 'uploads'), { recursive: true });
      writeFileSync(join(data, 'uploads', 'binary.bin'), upload);
    } finally {
      source.close();
    }
    // All SQLite handles are closed before acknowledging the stopped instance.
    run(['backup', data, backup, stopped]);
    rmSync(data, { recursive: true });
    run(['restore', backup, restored, stopped]);
    assert.deepEqual(readFileSync(join(restored, 'encryption.key')), key);
    assert.equal(
      statSync(join(restored, 'encryption.key')).mode & 0o777,
      0o600,
    );
    assert.deepEqual(
      readFileSync(join(restored, 'uploads', 'binary.bin')),
      upload,
    );
    const recovered = openDatabase(restored);
    try {
      assert.equal(recovered.serverId, serverId);
      const provider = recovered.db
        .select()
        .from(providers)
        .where(eq(providers.id, providerId))
        .get();
      assert.ok(provider);
      assert.equal(provider.credentials, credentials);
      const restoredKey = loadSecretKey(join(restored, 'encryption.key'), true);
      assert.equal(
        new SecretBox(restoredKey).open(provider.credentials, provider.id),
        secret,
      );
    } finally {
      recovered.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test('restores filesystem document originals and derived evidence with their SQLite ownership', async () => {
  const root = mkdtempSync(
    join(realpathSync(tmpdir()), 'betterchat-document-restore-'),
  );
  const data = join(root, 'data'),
    backup = join(root, 'backup'),
    restored = join(root, 'restored');
  const owner = randomUUID();
  const originalText = Buffer.from('\uFEFFMission budget 84 🪐\r\n');
  const pdf = richDocumentFixtures()[0]!;
  try {
    const source = openDatabase(data);
    const library = new DocumentService(source.db);
    let textId: string, pdfId: string;
    try {
      source.db
        .insert(users)
        .values({
          id: owner,
          username: 'file-owner',
          displayName: 'File Owner',
          role: 'owner',
          passwordHash: 'unused',
          createdAt: 0,
        })
        .run();
      textId = library.upload(owner, 'budget.txt', originalText, null).id;
      pdfId = library.upload(owner, pdf.name, pdf.bytes, null).id;
      library.start();
      await library.drain();
      assert.equal(library.get(owner, pdfId).status, 'ready');
      for (const row of source.db.select().from(documents).all()) {
        assert.equal(row.content, '');
        assert.equal(row.originalBase64, null);
      }
      assert.deepEqual(
        readFileSync(join(data, 'uploads', 'documents', `${textId}.bin`)),
        originalText,
      );
      assert.deepEqual(
        readFileSync(join(data, 'uploads', 'documents', `${pdfId}.bin`)),
        pdf.bytes,
      );
    } finally {
      library.close();
      source.close();
    }
    run(['backup', data, backup, stopped]);
    rmSync(data, { recursive: true });
    run(['restore', backup, restored, stopped]);
    const recovered = openDatabase(restored);
    try {
      const files = new DocumentService(recovered.db);
      assert.deepEqual(files.original(owner, textId), originalText);
      assert.deepEqual(files.original(owner, pdfId), pdf.bytes);
      assert.match(
        files.retrieve(owner, { documentIds: [pdfId], query: 'LANTERN' })
          .sources[0]!.text,
        /LANTERN/,
      );
      assert.throws(() => files.original(randomUUID(), pdfId), /not found/);
      for (const [directory, id, extension] of [
        ['uploads', pdfId, 'bin'],
        ['derived', pdfId, 'txt'],
      ] as const)
        assert.equal(
          statSync(join(restored, directory, 'documents', `${id}.${extension}`))
            .mode & 0o777,
          0o600,
        );
    } finally {
      recovered.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test('full tree round trip retains WAL, key, uploads, empty derived and private permissions', () =>
  fixture((root, data, backup) => {
    run(['backup', data, backup, stopped]);
    const restored = join(root, 'restored');
    mkdirSync(restored);
    run(['restore', backup, restored, stopped]);
    for (const name of [
      'app.sqlite',
      'app.sqlite-wal',
      'app.sqlite-shm',
      'encryption.key',
      'uploads/file',
    ])
      assert.deepEqual(
        readFileSync(join(restored, name)),
        readFileSync(join(data, name)),
      );
    assert.ok(statSync(join(restored, 'derived')).isDirectory());
    assert.equal(
      statSync(join(restored, 'encryption.key')).mode & 0o777,
      0o600,
    );
    assert.equal(statSync(restored).mode & 0o777, 0o700);
  }));
test('acknowledgement, nesting and existing destinations are rejected', () =>
  fixture((root, data, backup) => {
    assert.throws(() => run(['backup', data, backup]), /Usage/);
    assert.throws(
      () => run(['backup', data, join(data, 'backup'), stopped]),
      /non-nested/,
    );
    run(['backup', data, backup, stopped]);
    assert.throws(() => run(['backup', data, backup, stopped]), /EEXIST/);
    assert.throws(() => run(['restore', backup, data, stopped]), /empty/);
    assert.equal(readFileSync(join(data, 'app.sqlite'), 'utf8'), 'database');
    symlinkSync(data, join(root, 'link'));
    assert.throws(
      () => run(['restore', backup, join(root, 'link', 'new'), stopped]),
      /Symlink/,
    );
  }));
test('tampered bytes, extra files and traversal manifest cannot be restored', () =>
  fixture((root, data, backup) => {
    run(['backup', data, backup, stopped]);
    const target = join(root, 'restore');
    writeFileSync(join(backup, 'data', 'app.sqlite'), 'tampered');
    assert.throws(
      () => run(['restore', backup, target, stopped]),
      /verification/,
    );
    writeFileSync(join(backup, 'data', 'app.sqlite'), 'database');
    writeFileSync(join(backup, 'data', 'extra'), 'extra');
    assert.throws(
      () => run(['restore', backup, target, stopped]),
      /verification/,
    );
    rmSync(join(backup, 'data', 'extra'));
    const manifest = JSON.parse(
      readFileSync(join(backup, 'manifest.json'), 'utf8'),
    );
    manifest.entries[0].path = '../escape';
    writeFileSync(join(backup, 'manifest.json'), JSON.stringify(manifest));
    assert.throws(
      () => run(['restore', backup, target, stopped]),
      /verification/,
    );
    assert.throws(() => statSync(target), /ENOENT/);
  }));
test('source symlinks and wrong data directories are rejected', () =>
  fixture((root, data, backup) => {
    symlinkSync(join(data, 'encryption.key'), join(data, 'linked-key'));
    assert.throws(() => run(['backup', data, backup, stopped]), /no links/);
    mkdirSync(join(root, 'empty'));
    assert.throws(
      () => run(['backup', join(root, 'empty'), backup, stopped]),
      /Missing app.sqlite/,
    );
  }));
