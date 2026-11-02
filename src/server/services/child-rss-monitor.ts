import { type ChildProcess } from 'node:child_process';
import { open, opendir } from 'node:fs/promises';

export const CHILD_RSS_LIMIT = 512 * 1024 * 1024;
const MAX_ENTRIES = 128;
const MAX_PROC_FILE = 16 * 1024;

// Bound allocation even if a nonstandard proc mount returns unexpected content.
async function readProcFile(path: string): Promise<string> {
  const file = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(MAX_PROC_FILE + 1);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    if (bytesRead > MAX_PROC_FILE) throw new Error('Oversized proc entry.');
    return buffer.toString('utf8', 0, bytesRead);
  } finally {
    await file.close();
  }
}

export function parseVmRss(status: string): number {
  const match = /^VmRSS:\s+(\d+)\s+kB\s*$/m.exec(status);
  const bytes = match ? Number(match[1]) * 1024 : NaN;
  if (!Number.isSafeInteger(bytes) || bytes < 0)
    throw new Error('Missing or invalid VmRSS.');
  return bytes;
}

const missing = (error: unknown) =>
  (error as NodeJS.ErrnoException).code === 'ENOENT' ||
  (error as NodeJS.ErrnoException).code === 'ESRCH';

/** Sum process RSS, not thread RSS (Tesseract uses worker_threads in the same PID).
 * Traverse every thread's children as well. Each sample rebuilds/prunes its PID
 * set; caps bound work and memory. Shared pages across processes may be counted
 * twice, conservatively. procRoot also permits real-file tests off Linux. */
export async function readChildRss(
  pid: number,
  procRoot = '/proc',
): Promise<number | undefined> {
  const pending = [pid];
  const seen = new Set<number>();
  let total = 0;
  while (pending.length) {
    const current = pending.pop()!;
    if (seen.has(current)) continue;
    seen.add(current);
    if (seen.size > MAX_ENTRIES) throw new Error('Too many parser processes.');
    try {
      const status = await readProcFile(`${procRoot}/${current}/status`);
      // Exited zombies have no resident memory and no VmRSS field.
      if (/^State:\s+Z\b/m.test(status)) continue;
      total += parseVmRss(status);
      const tasks = await opendir(`${procRoot}/${current}/task`);
      let taskCount = 0;
      for await (const entry of tasks) {
        if (++taskCount > MAX_ENTRIES)
          throw new Error('Too many parser threads.');
        const task = entry.name;
        if (!/^\d+$/.test(task)) throw new Error('Invalid proc task.');
        let children: string;
        try {
          children = await readProcFile(
            `${procRoot}/${current}/task/${task}/children`,
          );
        } catch (error) {
          if (missing(error)) continue;
          throw error;
        }
        const ids = children.trim() ? children.trim().split(/\s+/) : [];
        if (ids.length + pending.length > MAX_ENTRIES)
          throw new Error('Too many parser descendants.');
        for (const id of ids) {
          if (!/^\d+$/.test(id) || !Number.isSafeInteger(Number(id)))
            throw new Error('Invalid proc child.');
          pending.push(Number(id));
        }
      }
    } catch (error) {
      if (!missing(error)) throw error;
      if (current === pid) {
        // Distinguish an exited child from an unavailable proc mount on Linux.
        if (procRoot === '/proc') {
          try {
            parseVmRss(await readProcFile('/proc/self/status'));
          } catch {
            throw new Error('Linux proc RSS metrics unavailable.');
          }
        }
        return undefined;
      }
    }
  }
  return total;
}

type Boundary = {
  readRss?: (pid: number) => Promise<number | undefined>;
  schedule?: (sample: () => Promise<void>, milliseconds: number) => () => void;
};

/** Linux polling watchdog, NOT an instantaneous OS memory limit or sandbox.
 * The optional boundary supplies metrics/scheduling for deterministic tests.
 * Three consecutive read failures fail closed; a vanished process is normal.
 * The callback records a worker error; it must not settle a job before close. */
export function monitorChildRss(
  child: ChildProcess,
  limitBytes: number,
  onExceeded?: (error: Error) => void,
  boundary: Boundary = {},
): () => void {
  if (!Number.isSafeInteger(limitBytes) || limitBytes <= 0)
    throw new Error('Invalid child RSS budget.');
  if ((process.platform !== 'linux' && !boundary.readRss) || !child.pid)
    return () => {};
  const pid = child.pid;
  const readRss = boundary.readRss ?? readChildRss;
  const schedule =
    boundary.schedule ??
    ((sample, milliseconds) => {
      const timer = setInterval(() => {
        void sample();
      }, milliseconds);
      timer.unref();
      return () => clearInterval(timer);
    });
  let stopped = false;
  let reading = false;
  let failures = 0;
  let unschedule = () => {};
  const stop = () => {
    if (stopped) return;
    stopped = true;
    unschedule();
    child.removeListener('close', stop);
  };
  const terminate = (message: string) => {
    stop();
    try {
      onExceeded?.(new Error(message));
    } finally {
      child.kill('SIGKILL');
    }
  };
  const sample = async () => {
    if (stopped || reading) return;
    reading = true;
    try {
      const rss = await readRss(pid);
      if (stopped) return;
      if (rss === undefined) {
        failures = 0;
        return;
      }
      if (!Number.isSafeInteger(rss) || rss < 0)
        throw new Error('Invalid RSS metric.');
      failures = 0;
      if (rss > limitBytes)
        terminate('Parser child exceeded resident memory budget.');
    } catch (error) {
      if (stopped) return;
      if (missing(error)) {
        failures = 0;
        return;
      }
      if (++failures >= 3)
        terminate('Parser child resident memory budget monitoring failed.');
    } finally {
      reading = false;
    }
  };
  child.once('close', stop);
  // Explicit rejection handler also contains a throwing application callback.
  unschedule = schedule(() => sample().catch(stop), 100);
  return stop;
}
