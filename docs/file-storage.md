# Filesystem document storage

Document originals and regenerable extracted text belong to the same persistent
`DATA_DIR` as SQLite, but their payloads are no longer stored in database rows:

```text
DATA_DIR/
  app.sqlite
  uploads/documents/<document-UUID>.bin
  derived/documents/<document-UUID>.txt
```

The original filename is display metadata, never a filesystem path. Access still
requires the owning account; knowing a UUID is not download authorization.
Document/source selection and processing controls retain their ownership boundaries.
Compact v2 backups and legacy v1 imports support exact binary originals, including
PNG/JPG/JPEG; imports queue fresh extraction/OCR. See [document formats and consent](documents.md)
and [offline OCR](ocr.md).

## Commit and recovery protocol

- Private application directories use mode 0700 and newly written files 0600.
  A trusted `DATA_DIR` alias is resolved once; owned storage directories cannot
  be symlinks. File keys must be UUIDs; reads
  reject symlinks/nonregular files and enforce size/hash checks.
- A complete file is written to a unique temporary name, flushed, and atomically
  renamed before its database reference commits. Directory flushes make renames
  durable on the supported local filesystem. Originals are immutable; extraction
  artifacts can be replaced from verified originals.
- Original size/SHA-256, derived checksum, storage version, extraction version,
  ownership, and job status remain in SQLite. Completed uploads and imports do
  not retain inline original/base64 or extracted-text payloads there. Copied chat
  evidence remains in conversations deliberately, under its existing retention
  policy.
- Failed transactions clean up newly staged files. A crash between a file write
  and its database commit can leave an orphan; startup reconciliation removes
  recognized unreferenced object/temporary files in the application's owned
  subdirectories. Unknown/operator files elsewhere are not garbage-collected.
- Deletion commits a cleanup record with the metadata removal. Physical cleanup
  then removes original/derived files. If cleanup fails or the process crashes,
  the durable record remains for startup retry. An unremovable orphan is logged
  with a sanitized error code and revisited at the next startup. Files are no longer accessible
  through the application after their metadata is deleted.
- Capacity, permissions/read-only, and transient I/O faults are distinct from
  integrity failures. They expose static operator-repair/retry guidance and log
  only whitelisted error codes. Worker write faults interrupt the active job and
  pause the queue without consuming the backlog; explicitly retry after repair.
- Missing/corrupt derived text can be rebuilt from a verified original. Original
  downloads do not depend on healthy derived text. A missing/corrupt original
  cannot be reconstructed from excerpts: restore an operator backup or delete
  the damaged document. Deletion does not require readable file contents.

**One application instance, one local volume.** Startup reconciliation is not a
concurrent garbage collector for multiple live writers. Do not start a second
application instance against the same data directory, and do not use shared
network storage. Stop all writers before copying or restoring the volume.

## Upgrading an existing installation

Make a stopped-instance full-directory backup before upgrading. Startup migrates
legacy SQLite document payloads to verified files before clearing their inline
fields. Each document has a durable storage marker; restart can resume an
interrupted migration without discarding the authoritative legacy payload or
accepting conflicting original bytes. A migration/storage error fails visibly;
repair the storage or restore the pre-upgrade backup rather than deleting files
by guesswork.

This is a logical storage migration, **not forensic erasure** of old SQLite pages,
WAL history, host snapshots, or previous backups. Preserve and expire historical
operator backups according to the deployment's privacy/retention policy.

## Backup and restore

A database-only copy is now insufficient even for otherwise supported documents.
Use the [stopped-instance operator workflow](operations.md), which inventories,
hashes, and copies the complete directory, including originals and derived text.
Its restore target must be empty. Preserve the instance encryption key as well.

User JSON backups still embed original text or base64 binary bytes, not server
paths. Imports allocate fresh IDs, stage files, and atomically commit metadata and
replay receipts. Binary derived text from an archive is never trusted; fresh local
extraction is queued. A rejected import does not retain staged payloads. Existing
8 MB wire / 64 MB expanded v2 limits and explicit evidence consent apply.

## Verification scope

Real filesystem/SQLite tests cover migration, exact originals, private modes,
file validation, cleanup/recovery, import rollback, and damaged-file access. The
operator round-trip test closes SQLite, backs up the whole tree, deletes the
source, restores to a new location, then checks exact original bytes, retrieved
PDF evidence, permissions, and owner isolation.

The existing three-engine document flow exercises uploads, extracted evidence,
downloads, binary JSON import, and failed-job recovery against filesystem storage.
Manual upgrade evidence and final command results are recorded alongside the
current slice in [document verification](documents.md).

Historical filesystem milestone verification: `pnpm check` passed all 240 tests across 33 files, and
`pnpm test:e2e:all` passed 31 cases in each of Chromium, Firefox, and WebKit.
The production image built successfully; a network-disabled container as UID 1000
verified PDF extraction, exact original bytes, empty inline payloads, 0600 modes,
restart recovery, and physical original/derived deletion. Its output reported
`filesystemExtraction`, `restart`, `exactOriginal`, and `physicalDeletion` all true.
The disposable container/volume and image were removed.

## Review decisions and remaining limits

Fixed operational-error classification, derived-write queue pause/retry, deferred
orphan cleanup, trusted data-root aliases, and recovery of accepted bare `docx`/`xlsx`
filenames. The latter cases were reproduced failing before their fixes.

Integrity checks intentionally require a healthy original even for text retrieval
and JSON export; derived text is not a substitute for an original. Export fails
rather than silently dropping damaged documents. Legacy corruption intentionally
fails startup without clearing authoritative inline bytes: restore the stopped
pre-upgrade backup or repair the volume offline, not through an unavailable UI.
A full backup restores metadata too; copying a repaired text original alone does
not reset an already-failed row. Delete/re-upload is the alternative.

Read-only degraded operation, online orphan cleanup/journaling for rollback
failures, and lazy/batched startup verification are deferred. Reads currently
revalidate private directory permissions, and startup hashes the stored corpus.
Use a writable local volume and size startup deadlines for that work. Recognized
orphans are revisited after restart without needing a second journal; deferred
cleanup is not a promise of forensic erasure. Running recovery tools alongside a
live writer remains unsupported, as with the existing offline operator workflow.
Automatic status-poll retry and parser sandboxing retain the decisions documented
in `documents.md`; repeated findings do not establish new regressions.

OCR and safe image previews are now implemented; current 343-test, 117-browser-case
and read-only/network-disabled container evidence is in [OCR](ocr.md). These checks
do not measure RSS or complete follow-up review.

Stronger parser sandbox/RSS isolation, model vision inputs, indexing, larger streamed
archives, and full power-loss/offsite deployment drills remain separate roadmap
work. File fsync and startup recovery tests do not substitute for those gates.
