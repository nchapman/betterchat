import { createServer, request as httpRequest } from 'node:http';
import { readFileSync } from 'node:fs';
import {
  createServer as createHttpsServer,
  request as httpsRequest,
} from 'node:https';
import type { RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it, vi } from 'vitest';
import { checkPublicUrl, createPublicUrlChecker } from './public-url.js';

const signal = () => new AbortController().signal;
it.each([
  'http://127.1',
  'http://2130706433',
  'http://0x7f000001',
  'http://0177.0.0.1',
  'http://10.0.0.1',
  'http://100.64.0.1',
  'http://169.254.169.254',
  'http://192.0.0.1',
  'http://192.0.2.1',
  'http://198.18.0.1',
  'http://224.1.1.1',
  'http://240.0.0.1',
  'http://168.63.129.16',
  'http://[::1]',
  'http://[::ffff:8.8.8.8]',
  'http://[64:ff9b::808:808]',
  'http://[2001::1]',
  'http://[2001:db8::1]',
  'http://[2002::1]',
  'http://[3fff::1]',
  'http://[3ffe::1]',
  'http://[fc00::1]',
  'http://localhost',
  'http://printer.local',
  'http://foo.internal',
  'ftp://example.com',
  'http://user:secret@example.com',
  'http://example.com:8080',
  `http://example.com/${'a'.repeat(2000)}`,
])('rejects prohibited input %s before transport', async (input) => {
  await expect(checkPublicUrl(input, signal())).rejects.toMatchObject({
    status: 400,
  });
});

it('rejects overlong serialized URLs before DNS or extraction can begin', async () => {
  const resolverFactory = vi.fn(() => {
    throw new Error('Unexpected DNS');
  });
  const request = vi.fn();
  const check = createPublicUrlChecker({ resolverFactory, request });
  const input = 'https://example.com/' + 'é'.repeat(400);
  expect(input.length).toBeLessThan(2000);
  expect(new URL(input).href.length).toBeGreaterThan(2000);
  await expect(check(input, signal())).rejects.toMatchObject({
    status: 400,
    message: 'URL is too long.',
  });
  expect(resolverFactory).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});

it('rejects mixed DNS and cancels the scoped resolver', async () => {
  const cancel = vi.fn();
  const request = vi.fn();
  const checker = createPublicUrlChecker({
    resolverFactory: () => ({
      resolve4: vi.fn().mockResolvedValue(['8.8.8.8']),
      resolve6: vi.fn().mockResolvedValue(['::1']),
      cancel,
    }),
    request,
  });
  await expect(checker('http://example.com', signal())).rejects.toMatchObject({
    status: 400,
  });
  expect(cancel).toHaveBeenCalledOnce();
  expect(request).not.toHaveBeenCalled();
});

it('cancels stalled DNS on caller abort without awaiting the resolver', async () => {
  let entered!: () => void;
  const barrier = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const cancel = vi.fn();
  const controller = new AbortController();
  const checker = createPublicUrlChecker({
    resolverFactory: () => ({
      resolve4: vi.fn(() => {
        entered();
        return new Promise<string[]>(() => {});
      }),
      resolve6: vi.fn().mockResolvedValue([]),
      cancel,
    }),
  });
  const result = checker('http://example.com', controller.signal);
  const assertion = expect(result).rejects.toMatchObject({ status: 504 });
  await barrier;
  controller.abort();
  await assertion;
  expect(cancel).toHaveBeenCalledOnce();
});

const cert = readFileSync('tests/fixtures/public-url-cert.pem');
const key = readFileSync('tests/fixtures/public-url-key.pem');
// Development-only certificate. CA trust is scoped to this fixture transport.
async function fixture(
  handler: RequestListener,
  run: (context: {
    check: ReturnType<typeof createPublicUrlChecker>;
    requested: string[];
    resolve4: ReturnType<typeof vi.fn>;
    resolve6: ReturnType<typeof vi.fn>;
  }) => Promise<void>,
  tls = false,
) {
  const server = tls
    ? createHttpsServer({ cert, key }, handler)
    : createServer(handler);
  const requested: string[] = [];
  const resolve4 = vi.fn().mockResolvedValue(['8.8.8.8']);
  const resolve6 = vi.fn().mockResolvedValue([]);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const check = createPublicUrlChecker({
    resolverFactory: () => ({ resolve4, resolve6, cancel: vi.fn() }),
    request: (url, options, callback) => {
      requested.push(url.href);
      expect(url.hash).toBe('');
      expect(options).toMatchObject({
        agent: false,
        autoSelectFamily: false,
        rejectUnauthorized: true,
        servername: url.hostname === '8.8.8.8' ? '' : url.hostname,
        maxHeaderSize: 16384,
        family: 4,
        method: 'GET',
        headers: { 'Accept-Encoding': 'identity' },
      });
      for (const all of [false, true]) {
        let called = false;
        options.lookup!(url.hostname, { all }, (error, address, family) => {
          called = true;
          expect(error).toBeNull();
          expect(address).toEqual(
            all ? [{ address: '8.8.8.8', family: 4 }] : '8.8.8.8',
          );
          if (!all) expect(family).toBe(4);
        });
        expect(called).toBe(true);
      }
      // Preserve every production option, including SNI and verification; only
      // route the approved connection to our local fixture and add its CA.
      return (tls ? httpsRequest : httpRequest)(
        url,
        {
          ...options,
          hostname: '127.0.0.1',
          port: (server.address() as AddressInfo).port,
          headers: { ...options.headers, Host: url.host },
          ...(tls ? { ca: cert } : {}),
        },
        callback,
      );
    },
  });
  try {
    await run({ check, requested, resolve4, resolve6 });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

it('strips fragments from requests and receipts and resolves once per hop despite rebinding', async () => {
  await fixture(
    (req, res) => {
      expect(req.headers.host).toBe('public.example.com');
      expect(req.headers['accept-encoding']).toBe('identity');
      if (req.url === '/')
        res.writeHead(302, { location: '/final#section' }).end();
      else res.writeHead(200, { 'content-type': 'text/html' }).flushHeaders();
    },
    async ({ check, requested, resolve4, resolve6 }) => {
      resolve4
        .mockResolvedValueOnce(['8.8.8.8'])
        .mockResolvedValueOnce(['8.8.8.8'])
        .mockResolvedValue(['127.0.0.1']);
      const result = await check(
        'http://PUBLIC.example.com:80/#section',
        signal(),
      );
      expect(result).toEqual({
        requestedUrl: 'http://public.example.com/',
        finalUrl: 'http://public.example.com/final',
        checkedUrls: [
          'http://public.example.com/',
          'http://public.example.com/final',
        ],
      });
      expect(requested).toEqual(result.checkedUrls);
      expect(resolve4).toHaveBeenCalledTimes(2);
      expect(resolve6).toHaveBeenCalledTimes(2);
    },
  );
});

it.each([
  'http://127.0.0.1/secret',
  '//169.254.169.254/latest',
  'http://private.example.com/secret',
])(
  'never requests private redirect %s after a relative hop',
  async (target) => {
    await fixture(
      (req, res) =>
        res
          .writeHead(302, { location: req.url === '/' ? '/next' : target })
          .end(),
      async ({ check, requested, resolve4 }) => {
        resolve4
          .mockResolvedValueOnce(['8.8.8.8'])
          .mockResolvedValueOnce(['8.8.8.8'])
          .mockResolvedValue(['10.0.0.1']);
        await expect(
          check('http://public.example.com', signal()),
        ).rejects.toMatchObject({ status: 400 });
        expect(requested).toEqual([
          'http://public.example.com/',
          'http://public.example.com/next',
        ]);
      },
    );
  },
);

it.each([3, 4])(
  'allows exactly three redirect hops, not four (%s)',
  async (hops) => {
    await fixture(
      (req, res) => {
        const n = Number(req.url!.slice(1));
        if (n < hops) res.writeHead(302, { location: `/${n + 1}` }).end();
        else res.writeHead(200, { 'content-type': 'text/plain' }).end();
      },
      async ({ check, requested }) => {
        const result = check('http://public.example.com/0', signal());
        if (hops === 3)
          expect((await result).finalUrl).toBe('http://public.example.com/3');
        else await expect(result).rejects.toThrow('Too many redirects');
        expect(requested).toHaveLength(4);
      },
    );
  },
);

it('rejects fragment-normalized loops before requesting again', async () => {
  await fixture(
    (_req, res) => res.writeHead(302, { location: '/#again' }).end(),
    async ({ check, requested }) => {
      await expect(
        check('http://public.example.com', signal()),
      ).rejects.toThrow('Redirect loop');
      expect(requested).toHaveLength(1);
    },
  );
});

it.each([
  [302, {}, 'Redirect destination is missing'],
  [503, {}, 'unsuccessful status'],
  [200, { 'content-encoding': 'gzip' }, 'encoding is not supported'],
  [200, { 'content-length': '262145' }, 'response is too large'],
  [200, { 'x-oversized': 'a'.repeat(17000) }, 'connection failed'],
] as const)(
  'rejects HTTP boundary response %#',
  async (status, headers, message) => {
    await fixture(
      (_req, res) =>
        res
          .writeHead(status, { 'content-type': 'text/html', ...headers })
          .flushHeaders(),
      async ({ check }) => {
        await expect(
          check('http://public.example.com', signal()),
        ).rejects.toThrow(message);
      },
    );
  },
);

it('literal public IP bypasses DNS', async () => {
  await fixture(
    (req, res) => {
      expect(req.headers.host).toBe('8.8.8.8');
      res.writeHead(200, { 'content-type': 'text/plain' }).end();
    },
    async ({ check, resolve4, resolve6 }) => {
      await check('http://8.8.8.8', signal());
      expect(resolve4).not.toHaveBeenCalled();
      expect(resolve6).not.toHaveBeenCalled();
    },
  );
});

it.each(['public.example.com', 'wrong.example.com'])(
  'verifies actual TLS certificate hostname %s with scoped CA',
  async (host) => {
    const received: string[] = [];
    await fixture(
      (req, res) => {
        received.push(req.headers.host!);
        res.writeHead(200, { 'content-type': 'text/plain' }).end();
      },
      async ({ check }) => {
        const result = check(`https://${host}`, signal());
        if (host === 'public.example.com') {
          await result;
          expect(received).toEqual([host]);
        } else {
          await expect(result).rejects.toThrow('connection failed');
          expect(received).toEqual([]);
        }
      },
      true,
    );
  },
);

it('rejects HTTPS downgrade before requesting target', async () => {
  await fixture(
    (_req, res) =>
      res.writeHead(302, { location: 'http://public.example.com/plain' }).end(),
    async ({ check, requested }) => {
      await expect(
        check('https://public.example.com', signal()),
      ).rejects.toThrow('HTTPS downgrade');
      expect(requested).toEqual(['https://public.example.com/']);
    },
    true,
  );
});

it('five-second DNS deadline cancels resolver and prevents late network work', async () => {
  vi.useFakeTimers();
  let answer!: (value: string[]) => void;
  const cancel = vi.fn();
  const request = vi.fn();
  try {
    const check = createPublicUrlChecker({
      resolverFactory: () => ({
        resolve4: vi.fn(
          () =>
            new Promise<string[]>((resolve) => {
              answer = resolve;
            }),
        ),
        resolve6: vi.fn().mockResolvedValue([]),
        cancel,
      }),
      request,
    });
    const result = expect(
      check('http://public.example.com', signal()),
    ).rejects.toMatchObject({ status: 504 });
    await vi.advanceTimersByTimeAsync(5000);
    await result;
    expect(cancel).toHaveBeenCalledOnce();
    answer(['8.8.8.8']);
    await vi.runAllTimersAsync();
    expect(request).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it('native request cancellation closes the stalled socket without leaving network work', async () => {
  let entered!: () => void;
  const barrier = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let closed!: Promise<void>;
  await fixture(
    (req) => {
      closed = new Promise<void>((resolve) =>
        req.socket.once('close', () => resolve()),
      );
      entered();
    },
    async ({ check }) => {
      const controller = new AbortController();
      const result = expect(
        check('http://public.example.com', controller.signal),
      ).rejects.toMatchObject({ status: 504 });
      await barrier;
      controller.abort();
      await result;
      await closed;
    },
  );
});

it('five-second header deadline destroys the native request and socket', async () => {
  let entered!: () => void;
  const barrier = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let closed!: Promise<void>;
  await fixture(
    (req) => {
      closed = new Promise<void>((resolve) =>
        req.socket.once('close', () => resolve()),
      );
      entered();
    },
    async ({ check }) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      try {
        const result = expect(
          check('http://public.example.com', signal()),
        ).rejects.toMatchObject({ status: 504 });
        await barrier;
        await vi.advanceTimersByTimeAsync(5000);
        await result;
        await closed;
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    },
  );
});

it('DNS failure cancels a stalled sibling query and never starts transport', async () => {
  const cancel = vi.fn();
  const request = vi.fn();
  const check = createPublicUrlChecker({
    resolverFactory: () => ({
      resolve4: vi
        .fn()
        .mockRejectedValue(
          Object.assign(new Error('timeout'), { code: 'ETIMEOUT' }),
        ),
      resolve6: vi.fn(() => new Promise<string[]>(() => {})),
      cancel,
    }),
    request,
  });
  await expect(
    check('http://public.example.com', signal()),
  ).rejects.toMatchObject({ status: 502 });
  expect(cancel).toHaveBeenCalledOnce();
  expect(request).not.toHaveBeenCalled();
});
