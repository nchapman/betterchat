# Accounts, member administration, and recovery

Open **Account settings** in the workspace sidebar (on mobile, open history first). Accounts can change their display name, change their password using the current password, and sign out all devices. Password changes revoke every session, including the current one; sign in again with the new password.

The owner can create members, disable/re-enable them, and issue replacement temporary passwords. Share temporary passwords through a secure channel. Temporary sessions can only inspect their own session, change their password, or sign out: chat, provider discovery, and administration are blocked until the password is changed. Members cannot list/manage other accounts. Owner administration does not expose members' conversations. Owner access cannot be disabled or reset through member administration.

Disabling or resetting an account revokes all its sessions transactionally. Re-enabling does not restore old sessions. Logins recheck password/status after asynchronous password verification so an in-flight login cannot resurrect access after a reset/disable. SSE streams recheck their session before sending each snapshot; revocation does not recall bytes already sent or implicitly cancel an already accepted generation. Active sessions use the same cookie-CSRF or remote bearer-session rules as chat. Account password operations use bounded login-limiter capacity.

The service currently limits an instance to 100 accounts. There is no public signup, email workflow, or account deletion endpoint. Members cannot configure arbitrary provider endpoints; that policy remains separate outstanding work.

## Lost owner access

Recovery requires host/container-operator access, not an HTTP endpoint. Stop the application first and back up its complete volume. Prepare a private file containing a new temporary password (12–256 characters); protect it with mode `0600`. Do not put the password in a command argument, environment variable, shell history, or issue report.

For a built local checkout:

```sh
DATA_DIR=.data node dist/server/recover-owner.js OWNER_USERNAME < /secure/temporary-password
```

Use the actual data directory if different. The default matches the application's `.data` directory. The command refuses a nonexistent database rather than silently creating a replacement instance.

For the Docker image and named volume (replace the names with your deployment's):

```sh
docker stop betterchat
docker run --rm -i -v betterchat-data:/data betterchat:local \
  node dist/server/recover-owner.js OWNER_USERNAME < /secure/temporary-password
docker start betterchat
```

The image already sets `DATA_DIR=/data` and runs as its non-root application user. Recovery preserves the account ID and owned data, enables the owner, revokes all owner sessions, and requires another password change at next login. It never prints the password. Delete the temporary password file securely according to your storage policy. Backups still need `encryption.key` to restore provider credentials; see [provider connections](provider-connections.md).

The operator controlling the host and storage can ultimately access underlying account data. Encryption at rest is not protection against that operator.

## API

Under `/api/v1/auth/account`, authenticated mutations require cookie CSRF or bearer auth:

- `POST /password`: `{currentPassword, password}`; revokes all sessions.
- `POST /logout-all`: revokes all sessions for the caller.
- `POST /profile`: `{displayName}`.
- `GET /users`: owner-only account summaries, without password hashes.
- `POST /users`: owner-only `{username, displayName, password}`; always creates a member with a temporary password.
- `POST /users/:id`: owner-only `{action: "disable", disabled: boolean}` or `{action: "resetPassword", password}`; targets members only.

## Verification and scope

- `pnpm check`: 102 tests across 15 files passed. Service/route tests cover authorization, cookie CSRF, temporary-session restrictions, current-password validation, revocation, disable/re-enable, reset, owner recovery, and an in-flight login/disable race. A subprocess test exercises the recovery CLI against a real SQLite database and checks output redaction.
- `pnpm test:e2e`: 18 Chromium tests passed. Separate owner/member browser contexts exercise member creation, mandatory password change, profile changes, logout-all, password reset, disable/re-enable, and owner/member UI separation. An Escape regression was reproduced before fixing password-field cleanup.
- Manual Chrome exercise opened Account settings in the 375px mobile workspace, inspected the administration form, and submitted the display-name form using the real session/CSRF path. It reported `Display name saved.`; document width remained 375px and dialog width 337px. Screenshot: `.playwright-mcp/account-settings-mobile.png`.
- Review fixes include the recovery-directory default, unique retry-safe member test identities, and password clearing on every dialog-close path. The repeated review claim that Playwright `mode: 'default'` does not serialize this file is contradicted by the installed scheduler, which explicitly groups default suites sequentially (see the provider guide's evidence). Existing aggregate provider-body limits remain deliberate. Normalizing new client schema-error messages is deferred nonblocking polish.

These account flows are implemented, but the full roadmap and release security/operational verification are not complete. Container recovery/backup restore still needs the full deployment walkthrough; the CLI itself is covered by a real-process test.
