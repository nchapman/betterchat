import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import {
  monitorChildRss,
  parseVmRss,
  readChildRss,
} from './child-rss-monitor.js';

it('parses Linux VmRSS in KiB, without confusing virtual size or high-water RSS', () => {
  expect(parseVmRss('VmSize: 999999 kB\nVmHWM: 999 kB\nVmRSS:\t123 kB\n')).toBe(
    123 * 1024,
  );
  expect(parseVmRss('VmRSS: 0 kB\n')).toBe(0);
  for (const status of [
    '',
    'VmRSS: -1 kB',
    'VmRSS: 2 MB',
    'VmRSS: 9999999999999999 kB',
  ])
    expect(() => parseVmRss(status)).toThrow();
});

it('reads real proc-like files, sums descendants once, tolerates exit, and prunes every sample', async () => {
  const root = await mkdtemp(join(tmpdir(), 'child-rss-'));
  const entry = async (
    pid: number,
    rss: number,
    children: string,
    task = pid,
  ) => {
    await mkdir(`${root}/${pid}/task/${task}`, { recursive: true });
    await writeFile(`${root}/${pid}/status`, `VmRSS:\t${rss} kB\n`);
    await writeFile(`${root}/${pid}/task/${task}/children`, children);
  };
  try {
    await entry(10, 100, '20 30');
    await entry(10, 100, '20', 11); // Threads share RSS, do not count twice.
    await entry(20, 200, '40'); // 30 and 40 already exited.
    expect(await readChildRss(10, root)).toBe(300 * 1024);
    await rm(`${root}/20`, { recursive: true });
    expect(await readChildRss(10, root)).toBe(100 * 1024);
    await writeFile(`${root}/10/status`, 'State:\tZ (zombie)\n');
    expect(await readChildRss(10, root)).toBe(0);
    await rm(`${root}/10`, { recursive: true });
    expect(await readChildRss(10, root)).toBeUndefined();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('fails boundedly on corrupt, oversized, or excessive proc entries', async () => {
  const root = await mkdtemp(join(tmpdir(), 'child-rss-'));
  try {
    await mkdir(`${root}/1/task/1`, { recursive: true });
    await writeFile(`${root}/1/status`, 'not a status');
    await expect(readChildRss(1, root)).rejects.toThrow('VmRSS');
    await writeFile(`${root}/1/status`, 'x'.repeat(17 * 1024));
    await expect(readChildRss(1, root)).rejects.toThrow('Oversized');
    await writeFile(`${root}/1/status`, 'VmRSS: 1 kB\n');
    await writeFile(`${root}/1/task/1/children`, '2 '.repeat(129));
    await expect(readChildRss(1, root)).rejects.toThrow('descendants');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

async function liveChild() {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    env: {},
    stdio: 'ignore',
  });
  await once(child, 'spawn');
  const closed = new Promise<void>((resolve) =>
    child.once('close', () => resolve()),
  );
  return {
    child,
    closed,
    async dispose() {
      child.kill('SIGKILL');
      await closed;
    },
  };
}

function scheduler() {
  let tick!: () => Promise<void>;
  let stopped = 0;
  return {
    schedule(sample: () => Promise<void>, ms: number) {
      expect(ms).toBe(100);
      tick = sample;
      return () => {
        stopped++;
      };
    },
    tick: () => tick(),
    stopped: () => stopped,
  };
}

it('serializes deferred reads and ignores late results after explicit stop', async () => {
  const process = await liveChild();
  const clock = scheduler();
  let reads = 0;
  let resolve!: (rss: number) => void;
  let exceeded = 0;
  const stop = monitorChildRss(
    process.child,
    100,
    () => {
      exceeded++;
    },
    {
      schedule: clock.schedule,
      readRss: () => {
        reads++;
        return new Promise((done) => {
          resolve = done;
        });
      },
    },
  );
  try {
    const first = clock.tick();
    await clock.tick();
    expect(reads).toBe(1);
    stop();
    stop();
    resolve(200);
    await first;
    await clock.tick();
    expect(exceeded).toBe(0);
    expect(reads).toBe(1);
    expect(clock.stopped()).toBe(1);
    expect(process.child.killed).toBe(false);
  } finally {
    stop();
    await process.dispose();
  }
});

it('allows the boundary, kills above it once, and observes real close after notification', async () => {
  const process = await liveChild();
  const clock = scheduler();
  let rss = 100;
  const errors: string[] = [];
  let closed = false;
  process.child.once('close', () => {
    closed = true;
  });
  const stop = monitorChildRss(
    process.child,
    100,
    (error) => {
      expect(closed).toBe(false);
      errors.push(error.message);
    },
    { schedule: clock.schedule, readRss: async () => rss },
  );
  try {
    await clock.tick();
    expect(errors).toEqual([]);
    rss++;
    await clock.tick();
    await clock.tick();
    expect(errors).toEqual(['Parser child exceeded resident memory budget.']);
    await process.closed;
    expect(clock.stopped()).toBe(1);
  } finally {
    stop();
    await process.dispose();
  }
});

it('fails closed after three consecutive read failures, resetting on success or process exit', async () => {
  const process = await liveChild();
  const clock = scheduler();
  let metric: number | undefined | Error = new Error('EACCES');
  const errors: string[] = [];
  const stop = monitorChildRss(
    process.child,
    100,
    (error) => {
      errors.push(error.message);
    },
    {
      schedule: clock.schedule,
      readRss: async () => {
        if (metric instanceof Error) throw metric;
        return metric;
      },
    },
  );
  try {
    await clock.tick();
    await clock.tick();
    metric = 20;
    await clock.tick();
    metric = new Error('EACCES');
    await clock.tick();
    await clock.tick();
    metric = Object.assign(new Error('exited'), { code: 'ENOENT' });
    await clock.tick();
    metric = undefined;
    await clock.tick();
    metric = new Error('unavailable');
    await clock.tick();
    await clock.tick();
    expect(errors).toEqual([]);
    await clock.tick();
    expect(errors).toEqual([
      'Parser child resident memory budget monitoring failed.',
    ]);
    await process.closed;
  } finally {
    stop();
    await process.dispose();
  }
});

it('contains a throwing notification, still kills, and stops scheduling', async () => {
  const process = await liveChild();
  const clock = scheduler();
  const stop = monitorChildRss(
    process.child,
    100,
    () => {
      throw new Error('Application notification failed');
    },
    { schedule: clock.schedule, readRss: async () => 200 },
  );
  try {
    await clock.tick();
    await process.closed;
    expect(process.child.killed).toBe(true);
    expect(clock.stopped()).toBe(1);
  } finally {
    stop();
    await process.dispose();
  }
});

it('fails closed on persistently invalid metrics too', async () => {
  const process = await liveChild();
  const clock = scheduler();
  let error: Error | undefined;
  const stop = monitorChildRss(
    process.child,
    100,
    (reason) => {
      error = reason;
    },
    {
      schedule: clock.schedule,
      readRss: async () => NaN,
    },
  );
  try {
    await clock.tick();
    await clock.tick();
    expect(error).toBeUndefined();
    await clock.tick();
    await process.closed;
    expect(error?.message).toContain('monitoring failed');
  } finally {
    stop();
    await process.dispose();
  }
});

it('stops on child close and ignores an in-flight result', async () => {
  const process = await liveChild();
  const clock = scheduler();
  let resolve!: (rss: number) => void;
  let exceeded = false;
  const stop = monitorChildRss(
    process.child,
    100,
    () => {
      exceeded = true;
    },
    {
      schedule: clock.schedule,
      readRss: () =>
        new Promise((done) => {
          resolve = done;
        }),
    },
  );
  try {
    const reading = clock.tick();
    await process.dispose();
    resolve(200);
    await reading;
    expect(exceeded).toBe(false);
    expect(clock.stopped()).toBe(1);
  } finally {
    stop();
    await process.dispose();
  }
});

it.skipIf(process.platform !== 'linux')(
  'kills real touched native allocation using Linux proc RSS',
  async () => {
    const child = spawn(
      process.execPath,
      [
        '--max-old-space-size=128',
        '-e',
        `
    const blocks = [];
    setInterval(() => blocks.push(Buffer.alloc(8 * 1024 * 1024, 1)), 25);
  `,
      ],
      { env: {}, stdio: 'ignore' },
    );
    const closed = once(child, 'close');
    let error: Error | undefined;
    const stop = monitorChildRss(child, 64 * 1024 * 1024, (reason) => {
      error = reason;
    });
    const deadline = setTimeout(() => child.kill('SIGKILL'), 5000);
    try {
      const [code, signal] = await closed;
      expect(code).toBeNull();
      expect(signal).toBe('SIGKILL');
      expect(error?.message).toContain('exceeded resident memory budget');
    } finally {
      clearTimeout(deadline);
      stop();
      child.kill('SIGKILL');
    }
  },
  10_000,
);
