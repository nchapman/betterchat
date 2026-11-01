# Bounded offline English OCR

PNG/JPG/JPEG and textless PDF pages now produce consentable, untrusted extracted
text. This is a completed bounded slice, **not completion of the roadmap**.
Separate [consented vision inputs](vision.md) are now implemented. Indexing,
stronger OS sandbox/RSS enforcement, and the other
[release gates](release-status.md) remain outstanding.

## Behavior, limits, and privacy

- Pinned Tesseract 7 uses bundled English traineddata, offline, with
  `cacheMethod: 'none'`. No OCR cache writes are permitted.
- Originals are limited to 2,000,000 bytes; images to 4 million pixels and a
  4,096-pixel edge. PDFs allow 50 pages and at most 10 textless OCR pages per file.
  Rendering scale is at most 2 and is also bounded by pixel limits.
- Text-bearing PDF pages use their text layer: images on mixed pages are not
  OCRed. Office embedded images are not OCRed. English only; handwriting and
  noisy scans are unreliable.
- Blank/unrecognizable pages are retained as
  `[OCR: no meaningful English text found; inspect the original page]` while
  other readable pages survive. Entirely unrecognized files fail. Oversized,
  malformed, or strict PDF operator failures fail the whole job, not partial text.
  Strict validation also applies to text layers: a tolerant PDF viewer may display
  a malformed file that this extractor rejects. Re-export a clean PDF or upload
  its text instead; preserving heuristic recovery is not a supported guarantee.
- One child job at a time uses the existing FIFO, cancellation/retry, and durable
  recovery lifecycle. The whole-child deadline is 30 seconds, V8 heap 128 MB,
  extracted text 128,000 bytes, and stdout 260,000 bytes. A heap bound is not RSS
  containment; the child is not a full OS sandbox.
- OCR upload admission checks cheap magic bytes only. Its third-party `image-size`
  parsing runs only in the OCR child. Native pixel buffers are explicitly released/reset within
  the bounds.
- Only ready, validated images can be previewed. The client downloads through
  authenticated access into an object URL; only one preview is retained and its
  URL is revoked on close, replacement, and unmount.
- Downloads and backups preserve exact originals; import performs fresh OCR
  rather than trusting derived text. Only explicitly consented OCR excerpts enter
  model requests as untrusted text, never image pixels. Sending pixels requires
  the separate vision selection/consent flow; OCR consent cannot enable it. Inspect warnings and
  originals before relying on an answer. See [documents](documents.md),
  [storage](file-storage.md), and [citations](citations.md).

## PDF.js upgrade invariant

PDF.js 5.6.205 legacy `pdf.mjs` has a critical `_pumpOperatorList` error-path bug:
marking completion before rejection can spuriously resolve `getOperatorList`.
The pinned pnpm patch `patches/pdfjs-dist@5.6.205.patch` rejects
`opListReadCapability` **before** completion. The worker awaits
`page.getOperatorList` before OCR rendering, with `stopAtErrors: true` and
`maxImageSize`. Ordinary rendering alone is unsafe. Keep the oversized-second-page
regression and revalidate this ordering when upgrading PDF.js; do not simply drop
the patch. Docker copies patches before dependency installation.

The explicit production dependency `@napi-rs/canvas` 0.1.100 matches PDF.js's
version, avoiding native-class-mixing crashes. DOM globals must be available
before loading PDF.js; the proposed lazy-canvas change was declined. Production
packaging was verified in Docker.

## Automated and container evidence

Current reported proof: `pnpm check` passed 343 tests across 45 files, and the
production build passed. Sequential Chromium/Firefox/WebKit runs passed 39 cases
each (117 total), exit 0, recorded in `/tmp/betterchat-ocr-final-browsers.log`.
Blank-PDF and oversized-followed-by-readable-PDF regressions reproduced failure
before fixes. Browser OCR coverage uses unique per-attempt filenames and cleans
up restored copies; it covers PNG, JPG, and scanned PDF, 375px previews, consent,
source inspection, v2 original-byte comparison, and OCR after reimport. Existing
image job, cancellation, and recovery tests remain covered. The `.jpeg` alias,
independent raster area/edge bounds, and import signature validation with otherwise
matching byte counts/checksums have focused tests.

Reproduce the container check:

```sh
docker build -t betterchat-ocr:verify .
pnpm exec tsx scripts/verify-ocr-container.ts
```

The successful arm64 image was
`sha256:d4b90eb443ed868f2bb158ae2c9b2fac57fc839fe5306d48856e6b9d66c3dd3a`,
running as `node` with `--network none --read-only --memory 512m --cpus 1
--pids-limit 128`. PNG/JPEG/PDF returned correct text and exit 0; mixed blank-page
PDF retained text plus the notice; oversized second-page PDF exited 1 with empty
stdout. Corresponding wall times were 1,890/1,145/787/826/901 ms, including container
startup—not RSS measurements or proof of a full OS sandbox. Docker's precreated
volume exists, but no OCR cache writes are allowed on the read-only root.

## Manual production-browser evidence

Chrome at `http://127.0.0.1:3000`, 375px, uploaded `ocr-polaris.png` (17,326 bytes)
and `betterchat-ocr-manual.pdf` (24,034 bytes), waited for ready, previewed the
1,600 × 240 image, and approved both OCR excerpts. The live endpoint was
`http://127.0.0.1:11313/v1`, exact model
`unsloth/LFM2.5-8B-A1B-GGUF:UD-Q4_K_XL`.

Old global test instructions and a 512-output-token budget initially caused a
reasoning-only failure. Corrected per-chat instructions, 2,048 output tokens and
8,192 context, followed by explicit **Retry**, produced no duplicate user turn
and the answer: “Mission: Polaris; Budget: 125; Authorization code: MAPLE. Note OCR
can be inaccurate”. Both filenames appeared as plain references, **not proper
inline anchors**. The Sources (2) panel exposed frozen copies, line/page labels,
hashes, and the OCR warning; response and sources survived reload.

The actual PNG download was 17,326 bytes and matched both original and source
panel SHA-256 `260d733b150096e1272155829dc79cd2cc8aedb85e7691ba62f0c22a2199140c`.
PDF SHA-256 was `de34be5836079cfed6fce1cc4b4b700285189e972e78fe3cf73dad28255ce708`.
Both `innerWidth` and `scrollWidth` were 375; screenshot
`.playwright-mcp/ocr-mobile.png` was inspected. Fresh `/v1/models` discovery found
five models with the exact GGUF ready. Earlier models.dev evidence in other guides
is unchanged; no fresh dataset call is claimed here.

Initial review resolved blank-PDF behavior, retry filenames, timing headroom, and
header-parser placement. Follow-up review added stronger container assertions,
raster-boundary and `.jpeg` tests, discriminating import validation, and OCR test
timeout headroom. The proposed relaxation of strict PDF parsing was declined:
its examples are malformed streams/font tables, while this boundary deliberately
rejects malformed PDFs rather than claiming their recovered text is complete.
No well-formed PDF regression was demonstrated. Strictness is documented above.

Queue fairness/admission controls remain a release gate; the one-worker global
FIFO is not a multi-user throughput guarantee. Engine initialization still relies
on the bounded 30-second child deadline if packaged assets are corrupt. Production
assets were verified offline; a shorter initialization timer is deferred rather
than adding a second arbitrary deadline. Browser step waits are upper bounds,
not expected durations; the 90-second case budget exceeds the measured ~10-second
flow. No additional review loop was run merely to clear nonblocking suggestions.
Authenticated live Parallel/Brave proof remains narrowly blocked by absent
credentials; other unfinished roadmap work is not externally blocked.
