# Private local document indexing

Selected document retrieval now uses embedded SQLite FTS5. There is no vector
service, embedding model, or external indexing request: **file content never
leaves the instance for indexing**. Pixel/model consent and excerpt/model consent
remain separate. This is lexical retrieval, not semantic understanding.

## Retrieval contract

- Select one to five owned, ready files, preview the excerpts, then explicitly
  consent to storing/sending them. Unselected or foreign documents cannot enter
  candidate or ranking result sets. Project association does not grant sharing.
- Up to 32 distinct Unicode query terms are quoted and prefix-matched with OR
  semantics. Matching ignores case and accents. More distinct matching terms
  rank first; ties preserve selected-file and chunk order. User text is not FTS
  syntax. `CAFE` finds `Café`, `budg` finds `budget`, but `udget` does not.
- An actually blank query selects beginning excerpts. Punctuation-only queries
  return no results, not the entire document. The UI disables consented use of an
  empty result.
- Results remain at most eight 1,800-UTF-16-unit excerpts with whole Unicode
  characters, exact extracted-line ranges, original names/IDs/SHA-256. Existing
  limits remain 20 files/account, 128,000 bytes of extracted text/file, and five
  selected files/query. This does not claim unlimited-library support.

## Index lifecycle and isolation

Migration `0015_document_index` adds regenerable versioned index metadata, chunks,
FTS, and lifecycle triggers. These artifacts are custom SQL, separate from the
Drizzle-managed domain schema. The matching custom-migration snapshot preserves
that domain schema's generator baseline.

Indexing is lazy and limited to the selected, verified ready records; startup does
not parse the whole library. Original and derived filesystem checksums are still
verified on warm queries. A fingerprint/version mismatch causes an atomic rebuild;
failed rebuilds do not return partial or stale results. Document updates invalidate
artifacts, and deletion cascades through chunks and FTS postings transactionally.
Imports and older ready records are indexed from verified local extraction, never
from an archive-supplied index. Nonready or foreign selections are rejected before
any selected record is indexed.

Normalized document keys are indexed separately from text. Both candidate MATCH
expressions and per-term ranking expressions include the selected keys, preventing
foreign/unselected postings from being materialized for ranking. All SQL values
are bound. There is no corpus-wide relevance score that depends on another
account's documents. Chunk windows use bounded slicing rather than per-character
string construction while preserving newline ownership and surrogate pairs.

## Verification and benchmark

```sh
mise exec -- pnpm check
mise exec -- pnpm build
for browser in chromium firefox webkit; do
  E2E_BROWSER=$browser mise exec -- pnpm exec playwright test
done
mise exec -- pnpm exec tsx scripts/benchmark-documents.ts
docker build -t betterchat-index:verify .
mise exec -- pnpm exec tsx scripts/verify-document-index-container.ts
```

Behavior tests use real SQLite/filesystem artifacts and cover Unicode/prefixes,
operator-like inputs, selected/owner isolation, ranking/order, excerpt bounds and
line boundaries, restart/backfill, version/metadata changes, cancellation/retry
invalidation, deletion, corrupt/missing files, and forced rebuild rollback.
The existing three-browser document flow now verifies accent-insensitive lookup,
rejected substrings/punctuation, consent, actual provider evidence, exact originals,
frozen citations after deletion, and mobile source inspection.

Measured on Node 24/darwin arm64: 20 documents × 127,232 bytes, five selected
(636,160 bytes/query), 50 cold and 50 warm samples. Cold p50/p95/max were
18.61/21.61/34.40 ms; warm 3.40/3.77/3.92 ms. Event-loop p95/max were
24.92/40.24 ms. This is cold versus warm indexing, **not** a controlled pre-change
speedup claim. The benchmark runs EXPLAIN against the actual exported query
builder and asserts FTS use. Cold rebuilding and integrity reads remain
synchronous within these small enforced bounds; larger corpora need a background
indexing/admission design before raising limits.

The production arm64 image proved non-root SQLite FTS, owner isolation, persisted
warm lookup across reopen without rebuilding, and deletion of postings. It ran
with no network, read-only root, private 64 MiB tmpfs, 512 MiB memory, one CPU, and
128 PIDs. This is a reproducible deployment check, not full parser sandbox proof.

Manual production-build Chrome at 375px uploaded `indexed-cafe-proof.txt` (74
bytes). `---` returned no excerpts and could not be applied; `CAFE` found the
accented source with lines 1–3. Consent preserved the composer draft. The saved
local `unsloth/LFM2.5-8B-A1B-GGUF:UD-Q4_K_XL` connection returned:

> INDEX_OK: Budget: 73 credits; Approval: INDEX_ORCHID

The prompt did not contain the budget or approval code. The answer and frozen
source survived reload with no horizontal overflow. The model did not name the
file in its answer; the app's frozen source association remains inspectable.

Review found no blockers. The custom migration snapshot and reproducible container
runbook were added in response to suggestions. Broader library/archive capacity,
semantic quality, complex-table fixtures, OS/RSS isolation, and remaining roadmap
requirements are not implied by this slice. Final suite counts are recorded in
`release-status.md`.
