# Operator deployment and stopped-instance recovery

This is an offline full-instance workflow, not account export/import or a live SQLite backup. It does not establish release readiness. Use a trusted local filesystem and a single server process/volume; do not share SQLite over a network filesystem.

## What must stay together

`DATA_DIR` defaults to `.data`, or `/data` in the image. SQLite uses WAL mode. Preserve **every file** in this directory: `app.sqlite`, any `app.sqlite-wal`/`app.sqlite-shm` or journal files, `encryption.key`, `uploads/`, `derived/`, and future files. The 32-byte encryption key is stored separately from SQLite with mode 0600; losing it can make stored provider credentials unrecoverable. Never regenerate or substitute it during restore. A backup of only the live main database is unsafe.

The script copies the complete tree without opening SQLite, checkpointing, migrating, or interpreting application records. Missing `app.sqlite` is rejected; a missing key is not automatically rejected (older instances may not have one), so the operator must establish whether the source is complete. Keep deployment configuration, external environment secrets, application image/version and migration revision separately: they are not all in `DATA_DIR`.

Document originals and derived text now live in `uploads/documents/` and
`derived/documents/`, not inline SQLite payloads. Preserve both directories even
for a cleanly stopped backup. Legacy data migrates at startup; make a complete
stopped-instance backup before upgrading. See [filesystem storage](file-storage.md)
for commit, recovery, migration, and single-writer assumptions. The operator test
suite also restores real filesystem-backed text/PDF documents and verifies exact
originals, retrieved evidence, owner isolation, and private permissions.

## Local backup and restore

Stop the API, development watcher, and all other writers first. Disable supervisors/restart automation during the operation. **`--server-stopped` is a mandatory operator acknowledgement, not a lock or runtime stop detector.** The script cannot prove that the server is stopped. Keep it stopped through verification.

From a checkout with dependencies installed:

```sh
# Stop the server using your process manager first.
pnpm exec tsx scripts/instance-backup.ts backup /srv/betterchat/data /srv/backups/betterchat-2026-07-20 --server-stopped
# Destination parent must exist; backup destination must NOT exist.

# Restore into a separate absent or empty directory, never over an existing instance.
pnpm exec tsx scripts/instance-backup.ts restore /srv/backups/betterchat-2026-07-20 /srv/betterchat/restored-data --server-stopped
```

Paths are positional arguments: quote paths containing spaces. No subprocesses or shell command construction are used. Source and destination cannot overlap. Symlinks (including ancestor symlinks), hard-linked files and special files are rejected. Work only in operator-controlled directories: hostile concurrent filesystem changes are not defended against. Keep backup storage outside the source tree.

A backup contains `data/` and a versioned `manifest.json` with SHA-256 and size for every file, including empty directories in its inventory. Before publishing the manifest the script checks both source and copied inventories; restore checks the entire inventory before writing and hashes the result afterward. Extra/missing files, changed bytes, and manifest path alterations fail verification. Hashes detect accidental damage, **not authenticity**: an attacker able to rewrite both manifest and files can forge a backup. Store encrypted/offline copies with restricted access and independently authenticated checksums where required. Backups contain password hashes, sessions, private chats and usable encryption keys.

Files are normalized to 0600 and directories to 0700, including the restore root. Bytes are retained, not original ownership, timestamps, ACLs, extended attributes or executable bits. Run as the intended service owner or correct ownership before starting. Do not broaden key permissions. Preserve the original backup unchanged.

Failure can leave an incomplete destination; there is no rollback, atomic publish or power-loss durability guarantee. Do not start a server there. Inspect and remove/quarantine that incomplete directory manually, then retry into a new empty location. A backup without a valid manifest is incomplete. The tool never deletes the source or automatically removes a failed destination.

## Docker named-volume example

The production image contains Node 24 but not `tsx` or these scripts. Mount the script read-only and use Node 24's native TypeScript support for the helper. The following are Linux shell examples; run from the repository root. Docker Desktop host permissions may differ. These commands require operator review of the volume name and paths.

```sh
docker compose stop betterchat
docker compose ps -a
# Inspect the actual named volume; Compose usually prefixes its name.
docker inspect "$(docker compose ps -aq betterchat)" --format '{{json .Mounts}}'
# Substitute the exact inspected volume name, not a guessed fresh volume.
VOLUME=betterchat_betterchat-data
IMAGE=betterchat:operator
docker build -t "$IMAGE" .
mkdir -p /srv/betterchat-backups
# The image runs as UID/GID 1000. Restrict this directory to that owner.
sudo chown 1000:1000 /srv/betterchat-backups
sudo chmod 700 /srv/betterchat-backups

docker run --rm --network none --read-only --user 1000:1000 \
  --mount "type=volume,src=$VOLUME,dst=/source,readonly" \
  --mount type=bind,src=/srv/betterchat-backups,dst=/backups \
  --mount "type=bind,src=$PWD/scripts,dst=/operator,readonly" \
  --entrypoint node "$IMAGE" /operator/instance-backup.ts \
  backup /source /backups/instance-2026-07-20 --server-stopped
```

Confirm no other containers/processes mount/write this volume. `compose stop` alone does not prove that. Do not use `docker compose down --volumes`: it deletes persistent data.

Restore to a **new** named volume, retaining the original for rollback:

```sh
docker volume create betterchat-restored
# A fresh named volume is root-owned; grant the app access while it is empty.
docker run --rm --network none --user 0:0 \
  --mount type=volume,src=betterchat-restored,dst=/restore \
  --entrypoint chown "$IMAGE" 1000:1000 /restore

docker run --rm --network none --read-only --user 1000:1000 \
  --mount type=volume,src=betterchat-restored,dst=/restore \
  --mount type=bind,src=/srv/betterchat-backups,dst=/backups,readonly \
  --mount "type=bind,src=$PWD/scripts,dst=/operator,readonly" \
  --entrypoint node "$IMAGE" /operator/instance-backup.ts \
  restore /backups/instance-2026-07-20 /restore --server-stopped
```

Configure the service's `/data` mount to use `betterchat-restored` (for example an external named volume in a reviewed Compose override) before starting it. Do not accidentally start the original service against a different or empty volume. Test recovery in an isolated deployment with the same application version first; startup can run migrations. Avoid outbound provider requests during inspection. Check health, instance identity, login, representative chats, and decryption of stored credentials without exposing their values. Session state is also restored: older revoked sessions can reappear. Treat rollback and session revocation as explicit incident decisions.

## TLS and proxy boundary

Keep the Compose loopback binding unless a reviewed proxy network replaces it. Terminate TLS at a reverse proxy, forward to the private HTTP backend, and block direct public backend access. Use `NODE_ENV=production` and `COOKIE_SECURE=true` for HTTPS; do not weaken secure cookies to work around proxy configuration. Keep browser and API same-origin where practical. Separate frontends need exact `ALLOWED_ORIGINS` entries, not wildcards. A path-prefix proxy must strip the prefix upstream and serve the frontend at the prefix's trailing-slash URL.

Support streaming responses without proxy buffering, with suitable idle timeouts and disconnect propagation. Keep authentication headers/cookies out of access logs. Do not expose development model endpoints, setup tokens, database files, backup directories or environment secrets through the proxy. TLS does not replace application authorization or operational hardening.

## Verification gates and limitations

The focused automated tests use real temporary directories and exercise complete-tree byte retention, WAL/key inclusion, permissions, corruption, path/overwrite rejection and acknowledgement requirements. A separate real SQLite roundtrip uses the application database opener and migrations, seeds an owner and encrypted provider credential using `SecretBox` and the generated `encryption.key`, writes a binary upload, closes the database before backup, removes the source, and restores into a new directory. It then reopens the restored database, checks the stable server identity and saved ciphertext, and decrypts the credential with the byte-identical restored key. The synthetic WAL/SHM fixture tests file inclusion only; it does not simulate crash recovery. Run them with:

```sh
pnpm exec vitest run scripts/instance-backup.test.ts
```

These tests demonstrate a cleanly stopped local SQLite/key roundtrip and credential decryption, not live-provider connectivity, runtime stop detection, Docker volume recovery, disaster recovery on another host, TLS/proxy streaming, offsite retention, power-loss resilience or release readiness. During this slice, `docker version` succeeded (exit 0): stdout reported client 29.8.2 on darwin/arm64, context `orbstack`, and Docker Engine 29.8.2 on linux/arm64; stderr was empty. The daemon is reachable, so Docker availability is not a blocker to attempting the walkthrough. That initial availability check did not run containers. The isolated Docker walkthrough recorded below subsequently exercised container replacement and stopped named-volume recovery; no Docker configuration was changed. Before deployment, perform and record a real stopped-instance restore drill using representative SQLite data and encrypted credentials, confirm the proxy/TLS/auth boundary and streaming behavior, verify backup ownership and encrypted offsite retention, and measure recovery time. Do not declare those gates passed solely because hashes match.

## Isolated Docker verification — 2026-11-01

Run clock: approximately 09:33–09:40 UTC, Docker Desktop-compatible OrbStack engine on linux/arm64. This verifies the working-tree build captured at that time, including document work, not a committed release or subsequent concurrent edits. Only this document was edited by the verification task; unrelated working-tree changes were preserved.

### Context and build

Read `Dockerfile`, `.dockerignore`, `compose.yaml`, `.env.example`, auth routes/schemas, API prefix, startup/shutdown code, and the backup helper. Ran `git status --short`, `docker version`, `docker compose config`, and a filename scan for SQLite/key/PEM/environment/backup artifacts outside ignored directories before building. Existing `.data`, `.env`/`.env.*` (except placeholder-only `.env.example`), `.git`, local dependencies/build output, test reports and local tool state are excluded. No additional secret/user-data files were identified by that scan. This is a current-checkout review, not a general secret-scanner guarantee: arbitrary future data directories are not automatically excluded. Compose binds `127.0.0.1:3000`, uses init and a 15-second stop grace period; its “scaffold has no authentication” comment is stale. Compose itself was not started.

Executed `docker build -t betterchat-ops-verify:20260720-$(date +%s) .`; resolved tag was `betterchat-ops-verify:20260720-1793525629` (the date-looking prefix was only a label). Build succeeded, including frozen dependency installation, `pnpm build` (typecheck/client/server), and production pruning. Context transfer: 1.04 MB. Vite emitted a non-fatal >500 kB chunk warning. No build failure attributable to new code occurred. Image manifest-list digest: `sha256:9d1fde0086c8c40a2fe83a1b226fe6b409f1e641a0c804dd0958c441ea000299`.

### Commands and isolation

The following records the Docker command forms executed by an inline Node assertion harness (no script file or dependency added). Values were:

```sh
IMAGE=betterchat-ops-verify:20260720-1793525629
PREFIX=bc-ops-1793525629
VOLUME=$PREFIX-data
RESTORED=$PREFIX-restored
BACKUPS=$PREFIX-backups
# Each was explicitly created with docker volume create.
# App names: $PREFIX-first, $PREFIX-replacement, $PREFIX-restored.
docker run -d --name "$PREFIX-first" --init --user 1000:1000 \
  -p 127.0.0.1:18376:3000 \
  -e SETUP_TOKEN=ops-only-dummy-setup-token-1793525629-not-secret \
  -e COOKIE_SECURE=false \
  --mount "type=volume,src=$VOLUME,dst=/data" "$IMAGE"
docker inspect --format 'user={{.Config.User}} ports={{json .HostConfig.PortBindings}}' "$PREFIX-first"
docker exec "$PREFIX-first" id
docker exec "$PREFIX-first" sh -c 'stat -c "%u:%g %a %n" /data /data/*; wc -c /data/encryption.key'
docker stop --time 15 "$PREFIX-first"
docker inspect --format '{{json .State}}' "$PREFIX-first"
docker rm "$PREFIX-first"
# Repeated run with replacement name and SAME original volume, verified, stopped.
docker ps --filter "volume=$VOLUME" --format '{{.Names}}'
```

Port publication succeeded and inspection showed only `127.0.0.1:18376`; no personal volume was mounted. Readiness used explicit `/healthz` fetches with at most 20 attempts, 250 ms between failed attempts, and a 5-second per-request timeout. No shell polling/sleep loops were used.

Exercised the documented Node 24 stopped-volume helper with its read-only script mount, unprivileged user, read-only root filesystem, no network, and mandatory acknowledgement. **Adaptation:** backup storage was a third disposable named volume instead of the example's host `/srv` bind mount, so host-bind ownership behavior was not tested.

```sh
docker run --rm --network none --user 0:0 \
  --mount "type=volume,src=$RESTORED,dst=/restore" \
  --mount "type=volume,src=$BACKUPS,dst=/backups" \
  --entrypoint sh "$IMAGE" -c 'chown 1000:1000 /restore /backups && chmod 700 /backups'
docker run --rm --network none --read-only --user 1000:1000 \
  --mount "type=volume,src=$VOLUME,dst=/source,readonly" \
  --mount "type=volume,src=$BACKUPS,dst=/backups" \
  --mount "type=bind,src=$PWD/scripts,dst=/operator,readonly" \
  --entrypoint node "$IMAGE" /operator/instance-backup.ts \
  backup /source /backups/instance --server-stopped
docker run --rm --network none --read-only --user 1000:1000 \
  --mount "type=volume,src=$RESTORED,dst=/restore" \
  --mount "type=volume,src=$BACKUPS,dst=/backups,readonly" \
  --mount "type=bind,src=$PWD/scripts,dst=/operator,readonly" \
  --entrypoint node "$IMAGE" /operator/instance-backup.ts \
  restore /backups/instance /restore --server-stopped
# Started third app with the same run flags but $RESTORED mounted at /data.
```

Both helper commands reported “Completed and hash-verified.” No running container mounted the source at backup time. An additional network-disabled, read-only Node helper mounted source and restore read-only and used `assert.deepEqual(readFileSync(...), readFileSync(...))` on `app.sqlite` and `encryption.key`: both were byte-identical before restored startup.

### HTTP assertions and outcomes

Real routes use `/api/v1`, not `/api`. The inline harness supplied JSON bodies and retained the returned session cookie/CSRF token in memory; session secrets were not logged. Synthetic owner: `ops_owner`, initial display name `Ops Owner`, password `Ops-only-password-1793525629` (disposable test credentials only).

- `GET /healthz`: 200, `status: ok`, on all three instances.
- `GET /api/v1/auth/status`: initially `setupRequired: true`; false after replacement and restore.
- `GET /api/v1/auth/me` without a cookie: 401. `POST /api/v1/auth/setup` with an incorrect >=32-character token: 401.
- Correct setup body `{setupToken, username, displayName, password}`: 200, owner role. Cookie was HttpOnly, SameSite=Lax, without Secure as explicitly configured for local HTTP.
- `POST /api/v1/auth/account/profile` with cookie and `X-CSRF-Token`, body `{displayName: "Persisted Ops Owner"}`: 200. Incorrect-password login: 401.
- After removing the first container and starting its replacement on the original volume: original cookie authenticated the same owner ID; fresh `POST /api/v1/auth/login` with `{username,password}` returned that owner and the updated display name.
- After backup/restore to the new volume: the same assertions passed, including the original session. `GET /api/v1/info` retained server ID `6df6f060-4ca9-43b7-a28d-409f13cda665` across all three instances.
- Restored `POST /api/v1/auth/logout` with cookie/CSRF: 200; subsequent `/auth/me` using that cookie: 401.

Two initial harness attempts were corrected, not application failures: an unversioned `/api/info` request returned 404; an incorrect setup token returned 401 rather than the harness's assumed 403. Each aborted attempt cleaned up its test resources before retrying from fresh volumes.

### Permissions, stop, cleanup, and remaining gates

`id` confirmed `uid=1000(node) gid=1000(node)`; Docker configured user was `1000:1000`. Fresh `/data`, `uploads`, and `derived` were owned by 1000:1000 with mode 0755; SQLite/main/WAL/SHM files were 0644. **Hardening finding:** fresh database/directory permissions are broader than backup/restore normalization. The 32-byte encryption key was correctly 0600. After restore, directories were 0700 and SQLite/key files 0600, still owned by 1000:1000, and startup/auth succeeded. No permissions were changed in application source.

All three successful-run app containers stopped with exit code 0, no OOM, and no Docker state error, in approximately 133/157/141 ms including inspect overhead, well inside the 15-second limit. Docker warned that `--time` is deprecated in favor of `--timeout`. This was idle-server graceful shutdown, not a streaming-drain test. The short-lived containers were stopped before the scheduled Docker healthcheck ran (`Health.Log` empty); explicit HTTP health passed, but Docker's periodic healthy-state transition was not established.

Cleanup removed only the test app containers, the three named test volumes (including synthetic backup), helper anonymous volumes via `--rm`, and the isolated image tag. Final filtered `docker ps -a` and `docker volume ls` returned no matching test resources. No prune, Compose down, unrelated resource removal, or commit was performed.

**Still unverified:** TLS/reverse-proxy boundary and Secure-cookie behavior over HTTPS; cross-browser UI/auth behavior; proxy streaming/disconnect handling; real-model connectivity; encrypted provider-credential decryption in this Docker drill (account persistence was exercised instead); representative chats/document payload recovery; cross-host disaster recovery; host-bind backup permissions; encrypted offsite retention; crash/power-loss recovery. This successful local stopped-instance drill is not release readiness.

### Docker permission follow-up — 2026-11-01

Rebuilt an isolated image after startup gained `process.umask(0o077)`, using a fresh disposable named volume. Build passed (Vite emitted its large-chunk warning). Explicit loopback HTTP health returned **200**, `{"status":"ok"}`. Docker's own scheduled healthcheck also passed: a bounded event listener observed `health_status: healthy` at Unix time `1793526484`; health inspection showed `healthy`, failing streak 0, and a real health log entry with exit code 0. No sleep/poll loop or healthcheck override was used.

Measured while running, all owned by **1000:1000**:

| Path                              | Mode |
| --------------------------------- | ---- |
| `/data`                           | 0755 |
| `/data/app.sqlite`                | 0600 |
| `/data/app.sqlite-wal`            | 0600 |
| `/data/app.sqlite-shm`            | 0600 |
| `/data/uploads`                   | 0700 |
| `/data/derived`                   | 0700 |
| `/data/encryption.key` (32 bytes) | 0600 |

The `/data` volume root retains the Dockerfile's pre-created 0755 directory; umask does not retroactively chmod it. Newly created application files/subdirectories now have restrictive modes, resolving the fresh-creation finding above (not a migration of existing permissive data). `id` confirmed uid/gid 1000, and port inspection confirmed only `127.0.0.1:18497`. Idle graceful stop took **0.156 s**, exit 0, OOM false, empty state error. Removed only this drill's container, volume, and image tag; all three final scoped listings were empty. Earlier evidence and test commands remain unchanged; other readiness gates above remain unverified.

Exact commands (repository root; Python event listener exits on the healthy event, with Docker's `--until` bounding absence of that event to 75 seconds):

```sh
docker build -t betterchat-umask-followup:20261101-verify-7d92 .
docker volume create betterchat-umask-7d92-data
docker run -d --name betterchat-umask-7d92-app --init --user 1000:1000 \
  -p 127.0.0.1:18497:3000 \
  -e SETUP_TOKEN=umask-followup-7d92-disposable-setup-token \
  -e COOKIE_SECURE=false \
  --mount type=volume,src=betterchat-umask-7d92-data,dst=/data \
  betterchat-umask-followup:20261101-verify-7d92
python3 - <<'PY'
import subprocess, datetime
since=subprocess.check_output(['docker','inspect','--format','{{.State.StartedAt}}','betterchat-umask-7d92-app'],text=True).strip()
until=(datetime.datetime.now(datetime.timezone.utc)+datetime.timedelta(seconds=75)).isoformat()
p=subprocess.Popen(['docker','events','--since',since,'--until',until,'--filter','container=betterchat-umask-7d92-app','--filter','event=health_status: healthy','--format','{{json .}}'],stdout=subprocess.PIPE,text=True)
try:
    line=p.stdout.readline()
    if not line: raise SystemExit('No healthy event within bound')
    print(line.strip())
finally:
    p.terminate()
    p.wait(timeout=5)
PY
curl --fail --silent --show-error --max-time 5 -w '\nHTTP %{http_code}\n' http://127.0.0.1:18497/healthz
docker inspect --format 'user={{.Config.User}} ports={{json .HostConfig.PortBindings}} health={{json .State.Health}}' betterchat-umask-7d92-app
docker exec betterchat-umask-7d92-app id
docker exec betterchat-umask-7d92-app sh -c 'stat -c "%u:%g %a %n" /data /data/app.sqlite /data/uploads /data/derived /data/encryption.key; for f in /data/app.sqlite-wal /data/app.sqlite-shm; do if [ -e "$f" ]; then stat -c "%u:%g %a %n" "$f"; fi; done; wc -c /data/encryption.key'
python3 - <<'PY'
import subprocess,time
start=time.monotonic()
subprocess.run(['docker','stop','--timeout','15','betterchat-umask-7d92-app'],check=True)
print(f'stop elapsed: {time.monotonic()-start:.3f}s')
PY
docker inspect --format 'exit={{.State.ExitCode}} oom={{.State.OOMKilled}} error={{json .State.Error}}' betterchat-umask-7d92-app
docker rm betterchat-umask-7d92-app
docker volume rm betterchat-umask-7d92-data
docker image rm betterchat-umask-followup:20261101-verify-7d92
docker ps -a --filter name=betterchat-umask-7d92 --format '{{.Names}}'
docker volume ls --filter name=betterchat-umask-7d92 --format '{{.Name}}'
docker image ls betterchat-umask-followup:20261101-verify-7d92 --format '{{.Repository}}:{{.Tag}}'
```
