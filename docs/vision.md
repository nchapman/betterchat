# Consented vision inputs

Vision input is implemented for explicitly selected PNG/JPG/JPEG originals and an
explicit saved connection whose **exact selected model** declares image input.
OpenAI compatibility alone is not evidence of vision support. Exact, unique
models.dev matches or owner-maintained exact-model declarations can supply this
metadata; they never grant permission to send a file. See `model-capabilities.md`.

## User contract

1. Upload a supported image in **Documents**. Uploading, OCR, previewing, or
   selecting OCR excerpts does not authorize sending pixels.
2. In **Vision images**, check the complete desired set and explicitly consent
   with **Send selected image pixels to the model provider**, then **Use images**.
   This replaces the active set; to retain an existing image, check it again.
   The active filenames are listed separately. Unapplied checkbox selections
   are not recovered after closing the panel.
3. Select a saved connection and a model with declared image support. Unknown or
   false capability fails closed; the app never silently switches models or sends
   a text-only substitute. Clear images explicitly to return to text-only chat.
4. Saved selection applies to subsequent sends, edits, and retries until replaced
   or cleared. Historical answer evidence does not reselect images automatically.

There are at most four images, each within the document upload limit of 2,000,000
bytes. OCR need not succeed: image originals without recognized text remain usable
and portable. Deleted, foreign, altered, or unavailable originals cannot be sent.
Commands with images require both the selection's current revision and prepared
bytes matching it. Accepted command replay returns the recorded result before
rechecking files/capabilities; it cannot repeat the provider request. Changing the
payload under an accepted request ID is rejected.

## Pixel and provenance boundaries

- Originals remain private immutable documents. The native decoder receives bytes,
  never a URL. PNG/JPEG headers and dimensions are validated before decoding:
  at most 4096px per edge and 4,000,000 pixels.
- A bounded subprocess decodes the first frame, flattens transparency onto white,
  resizes to a maximum 1024px edge, and encodes a new quality-85 JPEG. Original
  metadata is not copied; encoder EXIF/ICC/comment segments are stripped. This is
  deliberately lossy; image details/color can change.
- Two children globally, 10-second worker deadline, bounded input/output, empty
  child environment, 128 MiB V8 heap, and cancellation until child close. These
  are not OS sandbox or native-memory/RSS guarantees. Separate [per-account
  admission](resource-admission.md) now enforces one preparation in flight and
  12 starts per rolling minute. Untrusted multi-tenant deployment remains a gate.
- Connection configuration is fingerprinted before asynchronous discovery and
  rechecked after preparation. Original ownership/hash/metadata is checked again
  after normalization; concurrent conversation changes fail revision validation
  before acceptance. Aborted preflight does not accept a command.
- Only the last user message receives ephemeral AI SDK file parts. The HTTP
  provider gets JPEG data URLs, not original PNG/JPEG files. Snapshots, SSE,
  evidence, and conversation exports contain metadata, not image bytes/base64.
- Frozen answer provenance records original ID/name/hash/size/MIME and normalized
  hash/size/dimensions. Source inspection remains available after deleting the
  original and does not fetch images. Backup imports remap provenance IDs but
  clear active image selections: importing an archive does not restore consent.

## Accounting and deadlines

The context estimate adds a disclosed **2048-token reserve per image** to the text
heuristic and output reservation. This is not model-specific tokenization, a
billing estimate, or a guarantee that a provider's real image context fits.
Provider-reported usage remains authoritative where available. The reserve appears
in the composer, context preview, and frozen run details.

Command requests allow 30 seconds for bounded metadata discovery and image
preparation to return actionable errors. Caller cancellation still wins. A real
10.2-second fetch-boundary regression test first failed with the old 10-second
client timeout and now preserves the server's normalization-timeout guidance.

## Verification

```sh
mise exec -- pnpm check
mise exec -- pnpm build
for browser in chromium firefox webkit; do
  E2E_BROWSER=$browser mise exec -- pnpm exec playwright test
done
docker build -t betterchat-vision:verify .
mise exec -- pnpm exec tsx scripts/verify-vision-container.ts
```

Verified: **390 tests in 51 files**, production build, **42 cases per browser / 126
total**. Route tests use real SQLite, authenticated accounts, encrypted provider
configuration, uploaded originals, and an actual HTTP provider. They cover exact
capability gates, consent/ownership, changed/deleted files, replay, stale revision,
and connection-change races during held model discovery. The latter first
accepted an unsafe stale capability (202); connection fingerprint validation now
rejects it (409). Worker tests cover multiple ordered images, resizing, metadata,
corruption, limits, cancellation, and released capacity. Portable failed-OCR image
originals have a regression test.

The integrated browser flow checks separate OCR/pixel consent, preserved drafts,
JPEG multipart transmission, metadata-only snapshots, the image reserve, frozen
citations, deleted-original rejection without a second provider call, clear-and-
resume text, and 375px geometry. The container proof ran as UID 1000/arm64 with
network disabled, read-only root, 512 MiB memory, one CPU, and 128-process limit.
It normalized a transparent 2000×1000 PNG to a **3471-byte 1024×512 JPEG**, decoded
it, and checked red center `[254,0,0,255]` and white corner `[255,255,255,255]`.

Manual production-build Chrome, 375px:

- Uploaded `ocr-polaris.png`; **Use images** was disabled without separate pixel
  consent. Selected filename and the 2048-token reserve appeared in the composer.
- The saved local connection selected
  `unsloth/LFM2.5-8B-A1B-GGUF:UD-Q4_K_XL` at `127.0.0.1:11313/v1`. Image sending
  returned 409, retaining `Describe this image.`; clearing images and sending a
  text-only request returned **VISION_GATE_OK**. Fresh discovery listed five
  endpoint models. A fresh models.dev request returned HTTP 200, 235 providers,
  and zero exact GGUF matches; no family-name capability inference was used.
  This is live text/capability-gate proof, not real vision proof.
- A separately named fixture connection with an explicit positive declaration
  accepted the preserved draft and returned `Vision fixture received 1 sanitized
image(s).` Source inspection showed the 17,326-byte PNG and 9,472-byte normalized
  JPEG, original/normalized hashes, and **1024×154** dimensions. No horizontal
  overflow occurred. The fixture verifies transport, not visual understanding.

Run logs: `/tmp/betterchat-vision-check.log`, `/tmp/betterchat-vision-{chromium,
firefox,webkit}.log`, and `/tmp/betterchat-vision-container.log` in the verification
environment. Reproducible commands above are the durable evidence entry points.

## Review disposition and remaining gates

Review found suggestions, no blocking findings. The container proof is documented
above. Per-account image/PDF concurrency/rate controls and cheap preflight
rejection are now implemented; see `resource-admission.md`. Native RSS/sandbox
enforcement, broader request limiting, provider-config quarantine, and distinguishing
discovery outages from unknown capabilities remain release hardening work. A degraded catalog currently
fails closed and may require waiting for its short cache expiry before retrying.

Nonblocking UI refinements are deferred: preselecting the active set instead of
explicit replacement, using the shared reserve constant instead of matching copy,
and reconciling an image-selection save closed before its response. Closing a
panel does not undo an accepted save; reload to inspect the authoritative active
set before continuing if the outcome is uncertain. Stale revisions prevent such
an old client state from accepting the next command, so the suggestion that it
silently transmits images on that next send overlooks the revision guard.
Inherited history-pagination/benchmark suggestions are unrelated to this slice
and remain documented in `large-history.md`.

Hosted/real multimodal model interpretation, broader provider interoperability,
and the complete security/operational acceptance matrix remain unverified. This
slice is not full roadmap or production-readiness sign-off.
