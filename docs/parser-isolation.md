# Parser memory isolation and deployment budget

## What is enforced

Document extraction, vision normalization, and PDF export run in separate Node
children with **`env: {}`** (no inherited API keys), a **128 MiB V8 old-space
limit**, bounded input/output, and existing deadlines. On Linux they also use
`monitorChildRss` with a **512 MiB resident-memory budget per child**.

| Work                      | Concurrent children |   Deadline | Input bound                       |
| ------------------------- | ------------------: | ---------: | --------------------------------- |
| Document extraction / OCR |                   1 | 30 seconds | 2,000,000 bytes                   |
| Vision normalization      |                   2 | 10 seconds | 4 images; 2 MiB each, 8 MiB total |
| PDF export                |                   2 | 10 seconds | 512,000 UTF-8 bytes               |

The common watchdog samples `/proc/<pid>/status` `VmRSS` (KiB converted to bytes)
**every 100 ms**, without overlapping async samples. It includes descendants
found through each thread's `/proc/<pid>/task/<tid>/children`. Tesseract's
`worker_threads` share the parser PID/address space: their native/WASM memory is
already in that PID's RSS, not an additional process to count. Shared pages
between different processes can be counted twice, conservatively.

A sample above budget records a distinct **“exceeded resident memory budget”**
worker error and sends `SIGKILL`. Three consecutive metric-read failures fail
closed with a distinct **“resident memory budget monitoring failed”** error.
Successful reads reset the failure count. ENOENT/ESRCH from an exited process or
thread is normal; a missing child on the real proc mount is checked against
`/proc/self/status` so an unavailable proc mount does not silently disable the
Linux guard. Zombies have zero RSS. The monitor holds no historical PID list:
each sample rebuilds/prunes its traversal, with 128-process/thread/pending-entry
caps and 16 KiB proc-file read caps. Unexpected topology/metrics fail closed.

The timer is unref'd. Close, cancellation/error cleanup, and promise `finally`
stop it; a late read cannot act on a stopped monitor. On cancellation, timeout,
RSS failure, or other errors, **promises settle only after child `close`**.
Document jobs and vision/PDF admission slots and retained leases therefore
remain occupied while the child is being killed, including until stdio closes.
There is no kill-and-immediately-replace path.

### Limits of the protection

This is an **admission policy plus a polling watchdog**, not an instantaneous
OS-enforced per-process bound, `RLIMIT_RSS`, or a sandbox. Allocation can overshoot
512 MiB between samples (nominally 100 ms, longer under event-loop/read pressure).
Three failed samples also take time to detect. Native allocations, WASM, thread
stacks, and Buffer memory are why a V8 heap limit alone is insufficient.

On macOS and other non-Linux systems the RSS watchdog is explicitly skipped;
heap/input/output/time/admission limits still apply. Do not describe local macOS
tests as evidence of an OS RSS bound. Linux containers need their normal procfs
mount/read access; persistent metric failures terminate work rather than
silently running without the watchdog.

The parent watchdog cannot protect against native-code execution, a compromised
parser deliberately escaping the process tree, or reading application data.
`env: {}` prevents accidental environment-secret inheritance, **not** filesystem
or network access. No separate user, filesystem namespace, seccomp policy, or
network sandbox is established per parser. Current workers do not spawn external
OCR processes; killing the parser terminates its Tesseract threads. Operators
requiring protection against native RCE need an external isolation boundary,
including restrictions on credentials, mounts, egress, and process creation.

## Aggregate container limit

`compose.yaml` sets **`mem_limit: 3g`** and **`pids_limit: 128`**. These are runtime
container controls (not merely Swarm deploy metadata). Five children at their
512 MiB thresholds consume **2,560 MiB**, leaving **512 MiB** of the **3,072 MiB**
container budget for the parent, other native memory, and accounting overhead.
This is a planning envelope, **not reserved memory or guaranteed headroom**:
child RSS double-counts shared pages whereas cgroup memory includes other
charges; the parent/database/cache/workload can exceed the allowance, and
polling permits overshoot. The container may OOM-kill a process before the
watchdog acts. Monitor cgroup `memory.current`, `memory.events`, and application
latency/errors, and size memory/admission together for the actual workload.
Raising concurrency without raising the aggregate budget is unsafe. The PID
limit counts threads too; observed worker thread counts below fit 128 with the
parent, but hardware/library changes can change pool sizes.

The container limit is the **hard aggregate OS boundary**, not a per-parser RSS
guarantee and not a claim that the application container is a native-code sandbox.
Deployments not using Compose must supply equivalent cgroup limits themselves.

## Validation and measurements

Focused checks:

```sh
pnpm exec vitest run src/server/services/child-rss-monitor.test.ts \
  src/server/services/document-extractor.test.ts \
  src/server/services/document-ocr.test.ts \
  src/server/services/document-jobs.test.ts \
  src/server/services/vision-normalizer.test.ts \
  src/server/services/pdf-export.test.ts
```

The monitor tests use real temporary proc-like files for parsing, process-tree
aggregation/pruning, disappearance, corruption and traversal bounds. Deterministic
manual scheduling and deferred metric reads exercise no-overlap, stop/late-read,
close, exact thresholds, and consecutive-failure handling against real child
processes, without mocking internal collaborators or timing polls. A Linux-only
test touches growing native Buffers under the normal 100 ms watchdog and requires
SIGKILL and the resident-budget error. It is intentionally skipped on macOS.

A Linux Docker run using the existing `betterchat:templates` image's worker
artifacts and the new source watchdog, with `--network none --memory 3g
--pids-limit 128`, measured these sampled RSS peaks (MiB). Fixture measurement
used a **10 ms** sampling boundary to observe short-lived workers; production
remains **100 ms**. These are observations, not worst-case proofs:

| Fixture                                                         |           Peak MiB | Maximum observed threads |
| --------------------------------------------------------------- | -----------------: | -----------------------: |
| Rich PDF / DOCX / XLSX                                          | 97.1 / 45.6 / 45.0 |               27 / 7 / 7 |
| English OCR PNG / JPEG                                          |      220.2 / 213.2 |                  12 / 12 |
| Scanned one-page PDF                                            |              262.3 |                       28 |
| 4,000,000-pixel PNG OCR                                         |              228.2 |                       12 |
| Ten scanned pages, 3,992,004-pixel page renders                 |              344.5 |                       28 |
| Two concurrent four-image, 4,000,000-pixel/image vision batches |      127.1 / 125.7 |                  27 each |
| Two concurrent 512,000-byte PDF exports                         |      128.5 / 153.4 |                   7 each |

The simultaneous **one document + two vision + two PDF** run completed all five
workers successfully under these container limits, with a sampled aggregate
child RSS peak of **478.2 MiB** and document peak **336.2 MiB**. A separate real
native-Buffer allocator was killed by the default 100 ms watchdog at a 64 MiB
test budget. These measurements support the deliberately generous **512 MiB**
production budget (128 MiB old space plus native/WASM/rendering headroom), not a
claim that all valid inputs fit or that production RSS cannot overshoot.
The max-page measurement used an equal-length `999 999` MediaBox replacement,
keeping the PDF's xref offsets valid and producing 3,992,004 render pixels per
page. Sampling and scheduling vary between runs; short-lived vision children
may finish before the other workers reach their peak. These are not the sum of
each worker's individual peak, nor cgroup peak measurements.

### Rebuilt-image acceptance

The final shared production image `betterchat:model-tools` was built successfully
as nonroot user `node` (image ID
`sha256:937b13c79b9454e60aca090dc18e5167a1fdef228da9273918022804a9f0d685`).
The proof below passed against that image with networking disabled, a 3 GiB
container limit, and a 128-PID limit. All five workers exited 0 with no watchdog
failure. Sampled peaks were **340.6 MiB** for the ten-page scanned PDF,
**143.6 / 128.3 MiB** for the two vision batches, and **158.9 / 154.5 MiB** for the
two PDF exports. The native Buffer allocator was killed with `SIGKILL` and the
expected **exceeded resident memory budget** error under the default 100 ms
cadence. These are fixture observations, not a worst-case RSS or sandbox proof.

Command logs: `/tmp/betterchat-tools-commit-docker-build.log` and
`/tmp/betterchat-tools-commit-parser-proof.log` in the validation environment.
Repeat this proof after worker/dependency/image changes. It needs the built
image, repo source (for the helper/fixtures), and installed production
dependencies, and exercises production compiled workers with an empty environment,
the five-child topology, the real RSS reader, and default-cadence native kill:

```sh
# For example: IMAGE=betterchat:model-tools
docker run --rm -i --network none --memory 3g --pids-limit 128 \
  -v "$PWD:/source:ro" "$IMAGE" node --input-type=module <<'JS'
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { monitorChildRss, readChildRss, CHILD_RSS_LIMIT }
  from '/source/src/server/services/child-rss-monitor.ts';
import { ocrDocumentFixtures, scannedPdf }
  from '/source/tests/fixtures/ocr-documents.ts';
const require = createRequire('/app/package.json');
const { createCanvas, loadImage } = require('@napi-rs/canvas');
const jpeg = ocrDocumentFixtures()[1].bytes;
const canvas = createCanvas(2000, 2000), ctx = canvas.getContext('2d');
ctx.fillStyle = 'white'; ctx.fillRect(0, 0, 2000, 2000);
ctx.drawImage(await loadImage(jpeg), 0, 0, 1600, 240);
const png = canvas.toBuffer('image/png');
const vision = JSON.stringify(Array.from({ length: 4 }, () =>
  ({ data: png.toString('base64'), format: 'png' })));
const scan = Buffer.from(scannedPdf(jpeg, 10).toString('latin1')
  .replaceAll('/MediaBox [0 0 800 120]', '/MediaBox [0 0 999 999]'), 'latin1');
const text = 'Transcript line with plain text 0123456789 '.repeat(13000).slice(0, 512000);
async function run(label, worker, input, args = []) {
  const child = spawn(process.execPath, ['--max-old-space-size=128',
    `/app/dist/server/services/${worker}.js`, ...args],
    { env: {}, stdio: ['pipe', 'pipe', 'ignore'] });
  let peak = 0, failure;
  const stop = monitorChildRss(child, CHILD_RSS_LIMIT,
    error => { failure = error.message; }, {
      readRss: async pid => {
        const rss = await readChildRss(pid);
        peak = Math.max(peak, rss ?? 0); return rss;
      },
      // Measurement cadence only; native-kill proof below uses the default.
      schedule: sample => {
        const timer = setInterval(() => { void sample(); }, 10);
        timer.unref(); return () => clearInterval(timer);
      },
    });
  const deadline = setTimeout(() => child.kill('SIGKILL'), 30000);
  child.stdout.resume(); child.stdin.on('error', () => {}); child.stdin.end(input);
  try {
    const [code, signal] = await once(child, 'close');
    console.log({ label, code, signal, peakMiB: peak / 2**20, failure });
    if (code !== 0 || failure) throw new Error(`${label} failed`);
  } finally { clearTimeout(deadline); stop(); child.kill('SIGKILL'); }
}
await Promise.all([
  run('document', 'document-worker', scan, ['pdf']),
  run('vision A', 'vision-normalizer-worker', vision),
  run('vision B', 'vision-normalizer-worker', vision),
  run('PDF A', 'pdf-export-worker', text),
  run('PDF B', 'pdf-export-worker', text),
]);
const child = spawn(process.execPath, ['--max-old-space-size=128', '-e',
  'const a=[];setInterval(()=>a.push(Buffer.alloc(8*1024*1024,1)),25)'],
  { env: {}, stdio: 'ignore' });
let reason;
const stop = monitorChildRss(child, 64 * 2**20, error => { reason = error.message; });
const deadline = setTimeout(() => child.kill('SIGKILL'), 5000);
try {
  const [code, signal] = await once(child, 'close');
  console.log({ code, signal, reason });
  if (signal !== 'SIGKILL' || !reason?.includes('exceeded resident memory budget'))
    throw new Error('RSS watchdog proof failed');
} finally { clearTimeout(deadline); stop(); child.kill('SIGKILL'); }
JS
```
