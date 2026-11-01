import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { expect, it } from 'vitest';
import { createApp } from '../app.js';
import { openDatabase } from '../db/database.js';
import { sessions, users } from '../db/schema.js';
import { AccountService } from '../services/accounts.js';
import { DocumentService } from '../services/documents.js';
import { ProviderService } from '../services/providers.js';
import { SecretBox } from '../services/secret-box.js';
import { ConversationService } from '../spike/conversations.js';
import { createGenerator } from '../spike/provider.js';
import { SqliteConversationPersistence } from './persistence.js';

function barrier() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function fixture(imageInput: boolean | null = true, holdModels = false) {
  const dir = mkdtempSync(join(tmpdir(), 'vision-routes-'));
  const database = openDatabase(dir);
  function identity(role: 'owner' | 'member') {
    const id = randomUUID();
    database.db
      .insert(users)
      .values({
        id,
        username: id,
        displayName: role,
        role,
        passwordHash: 'unused',
        createdAt: Date.now(),
      })
      .run();
    database.db
      .insert(sessions)
      .values({
        userId: id,
        tokenHash: createHash('sha256').update(id).digest('hex'),
        csrfToken: id,
        createdAt: Date.now(),
        expiresAt: Date.now() + 60000,
      })
      .run();
    return id;
  }
  const owner = identity('owner');
  const foreign = identity('member');
  const entered = barrier(),
    release = barrier();
  const requests: { messages: { role: string; content: unknown }[] }[] = [];
  let modelRequests = 0;
  const server = createServer(async (req, res) => {
    if (req.url === '/v1/models') {
      modelRequests++;
      entered.resolve();
      if (holdModels) await release.promise;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'vision' }] }));
      return;
    }
    if (req.url !== '/v1/chat/completions') {
      res.writeHead(404).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    requests.push(JSON.parse(Buffer.concat(chunks).toString()));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'A photo' }, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No address');
  const providers = new ProviderService(
    database.db,
    new SecretBox(Buffer.alloc(32, 7)),
    false,
  );
  const config = {
    name: 'Vision',
    scope: 'personal' as const,
    baseURL: `http://127.0.0.1:${address.port}/v1`,
    model: 'vision',
    apiKey: 'fixture-secret',
    modelOverrides: imageInput === null ? [] : [{ id: 'vision', imageInput }],
  };
  const provider = providers.save(owner, config);
  const documents = new DocumentService(database.db);
  const chat = new ConversationService(
    async function* (messages, signal, model, context) {
      if (!context?.ownerId || !context.providerId)
        throw new Error('Missing provider');
      yield* createGenerator(
        providers.resolve(context.ownerId, context.providerId),
      )(messages, signal, model, context);
    },
    2000,
    new SqliteConversationPersistence(database.db),
  );
  const app = createApp({
    serverId: database.serverId,
    chat,
    documents,
    providers,
    accounts: {
      service: new AccountService(database.db),
      setupToken: 'unused',
    },
  });
  const state = chat.create(owner);
  const post = (path: string, body: unknown) =>
    app.request(`/api/v1/chat/conversations/${state.id}/${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${owner}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
  const snapshot = () => chat.snapshot(state.id, owner);
  const upload = (actor = owner, name = 'photo.png') =>
    documents.upload(
      actor,
      name,
      name.endsWith('.png')
        ? createCanvas(32, 16).toBuffer('image/png')
        : Buffer.from('plain text'),
      null,
    );
  const select = (id: string) =>
    post('images', {
      revision: snapshot().revision,
      documentIds: [id],
      consent: true,
    });
  const command = () => ({
    action: 'send' as const,
    text: 'Describe this image',
    requestId: randomUUID(),
    revision: snapshot().revision,
    providerId: provider.id,
    model: 'vision',
  });
  const finished = () =>
    new Promise<void>((resolve) => {
      const check = () => {
        if (snapshot().run?.status !== 'running') {
          off();
          resolve();
        }
      };
      const off = chat.subscribe(state.id, check, owner);
      check();
    });
  return {
    dir,
    owner,
    foreign,
    documents,
    requests,
    entered,
    release,
    upload,
    select,
    command,
    post,
    snapshot,
    finished,
    modelRequests: () => modelRequests,
    disable: () =>
      providers.save(
        owner,
        { ...config, modelOverrides: [{ id: 'vision', imageInput: false }] },
        provider.id,
      ),
    async close() {
      // Release discovery first, abort generation, then close HTTP sockets before SQLite/files.
      release.resolve();
      chat.close();
      documents.close();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      });
      database.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

it('sends consented image parts through the app and replays accepted commands despite deleted originals and disabled capability', async () => {
  const f = await fixture();
  try {
    const image = f.upload();
    expect((await f.select(image.id)).status).toBe(200);
    const command = f.command();
    const accepted = await f.post('commands', command);
    expect(accepted.status).toBe(202);
    const result = await accepted.json();
    await f.finished();
    expect(f.snapshot().run?.status).toBe('completed');
    expect(f.modelRequests()).toBe(1);
    expect(f.requests).toHaveLength(1);
    const messages = f.requests[0]!.messages;
    const lastUser = messages.filter((m) => m.role === 'user').at(-1)!;
    expect(lastUser.content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'text' }),
        {
          type: 'image_url',
          image_url: {
            url: expect.stringMatching(/^data:image\/jpeg;base64,/),
          },
        },
      ]),
    );
    expect(
      JSON.stringify(messages.filter((m) => m !== lastUser)),
    ).not.toContain('data:image/');
    f.documents.delete(f.owner, image.id);
    f.disable();
    const replay = await f.post('commands', command);
    expect(replay.status).toBe(202);
    expect((await replay.json()).run.id).toBe(result.run.id);
    expect(
      (await f.post('commands', { ...command, text: 'Changed payload' }))
        .status,
    ).toBe(409);
    expect(f.requests).toHaveLength(1);
  } finally {
    await f.close();
  }
}, 10000);

it.each(['unknown', 'false'] as const)(
  'rejects %s image capability before accepting messages',
  async (capability) => {
    const f = await fixture(capability === 'false' ? false : null);
    try {
      expect((await f.select(f.upload().id)).status).toBe(200);
      expect((await f.post('commands', f.command())).status).toBe(409);
      expect(f.snapshot().messages).toEqual([]);
      expect(f.requests).toEqual([]);
    } finally {
      await f.close();
    }
  },
  10000,
);

it('rejects real foreign images and owned non-images at selection', async () => {
  const f = await fixture();
  try {
    expect((await f.select(f.upload(f.foreign).id)).status).toBe(409);
    expect((await f.select(f.upload(f.owner, 'notes.txt').id)).status).toBe(
      400,
    );
    expect(f.snapshot().imageSources).toBeUndefined();
    expect(f.snapshot().messages).toEqual([]);
    expect(f.requests).toEqual([]);
  } finally {
    await f.close();
  }
}, 10000);

it.each(['deleted', 'altered'] as const)(
  'rejects %s originals after selection without text fallback',
  async (mode) => {
    const f = await fixture();
    try {
      const image = f.upload();
      expect((await f.select(image.id)).status).toBe(200);
      if (mode === 'deleted') f.documents.delete(f.owner, image.id);
      else
        writeFileSync(
          join(f.dir, 'uploads', 'documents', `${image.id}.bin`),
          Buffer.from('tampered'),
        );
      expect((await f.post('commands', f.command())).status).toBe(409);
      expect(f.snapshot().messages).toEqual([]);
      expect(f.requests).toEqual([]);
    } finally {
      await f.close();
    }
  },
  10000,
);

it.each(['revision', 'connection'] as const)(
  'revalidates %s after held initial HTTP model discovery',
  async (change) => {
    const f = await fixture(true, true);
    let pending: Promise<Response> | undefined;
    try {
      expect((await f.select(f.upload().id)).status).toBe(200);
      pending = Promise.resolve(f.post('commands', f.command()));
      await f.entered.promise;
      if (change === 'connection') f.disable();
      else
        expect(
          (
            await f.post('images', {
              revision: f.snapshot().revision,
              documentIds: [],
            })
          ).status,
        ).toBe(200);
      f.release.resolve();
      expect((await pending).status).toBe(409);
      expect(f.snapshot().messages).toEqual([]);
      expect(f.snapshot().run).toBeNull();
      expect(f.requests).toEqual([]);
      expect(f.modelRequests()).toBe(1);
    } finally {
      f.release.resolve();
      await pending;
      await f.close();
    }
  },
  10000,
);

it('rejects stale and invalid retry commands before HTTP discovery', async () => {
  const f = await fixture();
  try {
    const stale = f.command();
    expect((await f.select(f.upload().id)).status).toBe(200);
    expect((await f.post('commands', stale)).status).toBe(409);
    expect(
      (
        await f.post('commands', {
          ...f.command(),
          action: 'retry',
          text: undefined,
        })
      ).status,
    ).toBe(409);
    expect(f.modelRequests()).toBe(0);
    expect(f.requests).toEqual([]);
  } finally {
    await f.close();
  }
});

it('admits one preparation per account while another account independently proceeds', async () => {
  const f = await fixture(true, true);
  const other = await fixture(true, true);
  let pending: Promise<Response> | undefined;
  let otherPending: Promise<Response> | undefined;
  try {
    await f.select(f.upload().id);
    pending = Promise.resolve(f.post('commands', f.command()));
    await f.entered.promise;
    expect((await f.post('commands', f.command())).status).toBe(429);
    expect(f.modelRequests()).toBe(1);
    await other.select(other.upload().id);
    otherPending = Promise.resolve(other.post('commands', other.command()));
    await other.entered.promise;
    expect(other.modelRequests()).toBe(1);
    f.release.resolve();
    other.release.resolve();
    expect((await pending).status).toBe(202);
    expect((await otherPending).status).toBe(202);
    await Promise.all([f.finished(), other.finished()]);
  } finally {
    f.release.resolve();
    other.release.resolve();
    await Promise.all([pending, otherPending]);
    await Promise.all([f.close(), other.close()]);
  }
});
