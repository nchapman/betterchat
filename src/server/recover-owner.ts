import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openDatabase } from './db/database.js';
import { AccountError, AccountService } from './services/accounts.js';

// Read from stdin, not argv/environment, to avoid process-list and shell-history
// disclosure. Run against a stopped instance and mount its existing data volume.
const username = process.argv[2];
const dataDir = resolve(process.env.DATA_DIR ?? '.data');
if (
  !username ||
  process.stdin.isTTY ||
  !existsSync(join(dataDir, 'app.sqlite'))
) {
  console.error(
    'Usage: DATA_DIR=/path/to/existing/data node dist/server/recover-owner.js USERNAME < /run/secrets/temporary-password (default DATA_DIR: .data)',
  );
  process.exitCode = 1;
} else {
  let database: ReturnType<typeof openDatabase> | undefined;
  let bytes: Buffer | undefined;
  try {
    database = openDatabase(dataDir);
    bytes = readFileSync(0);
    if (bytes.length > 1024)
      throw new AccountError(400, 'Password input is too large.');
    const password = bytes.toString('utf8').replace(/\r?\n$/, '');
    await new AccountService(database.db).recoverOwner(username, password);
    console.info(
      'Owner recovered. All sessions revoked. Change the temporary password at next sign-in.',
    );
  } catch (error) {
    console.error(
      error instanceof AccountError
        ? error.message
        : 'Recovery failed. Check database access, permissions, and that the instance is stopped.',
    );
    process.exitCode = 1;
  } finally {
    bytes?.fill(0);
    database?.close();
  }
}
