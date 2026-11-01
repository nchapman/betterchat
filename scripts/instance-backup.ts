#!/usr/bin/env -S pnpm exec tsx
import { createHash } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  copyFileSync,
  constants,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

type Entry =
  | { path: string; type: 'directory' }
  | { path: string; type: 'file'; size: number; sha256: string };

// Reject symlinks in every existing component, including destination ancestors.
function safePath(input: string): string {
  const path = resolve(input);
  let cursor = path;
  while (true) {
    try {
      if (lstatSync(cursor).isSymbolicLink())
        throw new Error(`Symlink not allowed: ${cursor}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const parent = dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return path;
}
function digest(path: string): string {
  const hash = createHash('sha256');
  const fd = openSync(path, 'r');
  try {
    const buffer = Buffer.alloc(1024 * 1024);
    let length: number;
    while ((length = readSync(fd, buffer, 0, buffer.length, null)) > 0)
      hash.update(buffer.subarray(0, length));
    return hash.digest('hex');
  } finally {
    closeSync(fd);
  }
}
function inventory(root: string): Entry[] {
  if (!lstatSync(root).isDirectory()) throw new Error('Expected a directory');
  const entries: Entry[] = [];
  function walk(directory: string) {
    for (const name of readdirSync(directory).sort()) {
      if (name.includes('\\'))
        throw new Error('Backslash filenames are not supported');
      const path = join(directory, name);
      const stat = lstatSync(path);
      const local = relative(root, path).split(sep).join('/');
      if (stat.isDirectory()) {
        entries.push({ path: local, type: 'directory' });
        walk(path);
      } else if (stat.isFile() && stat.nlink === 1) {
        entries.push({
          path: local,
          type: 'file',
          size: stat.size,
          sha256: digest(path),
        });
      } else
        throw new Error(
          `Only ordinary files/directories allowed (no links): ${path}`,
        );
    }
  }
  walk(root);
  return entries;
}
function disjoint(a: string, b: string) {
  if (
    a === b ||
    a.startsWith(b + sep) ||
    b.startsWith(a + sep) ||
    a === sep ||
    b === sep
  )
    throw new Error(
      'Source and destination must be separate, non-nested directories',
    );
}
function copyTree(source: string, target: string, entries: Entry[]) {
  for (const entry of entries) {
    const destination = join(target, entry.path);
    if (entry.type === 'directory') mkdirSync(destination, { mode: 0o700 });
    else {
      copyFileSync(
        join(source, entry.path),
        destination,
        constants.COPYFILE_EXCL,
      );
      chmodSync(destination, 0o600);
    }
  }
}
function equal(actual: Entry[], expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected))
    throw new Error(
      'Manifest/hash verification failed; data changed or backup is damaged',
    );
}
function verify(root: string): Entry[] {
  const children = readdirSync(root).sort();
  if (JSON.stringify(children) !== JSON.stringify(['data', 'manifest.json']))
    throw new Error('Unexpected backup layout');
  safePath(join(root, 'manifest.json'));
  safePath(join(root, 'data'));
  const manifest = JSON.parse(
    readFileSync(join(root, 'manifest.json'), 'utf8'),
  ) as { format?: unknown; entries?: unknown };
  if (manifest.format !== 'betterchat-stopped-instance-v1')
    throw new Error('Unsupported backup format');
  const entries = inventory(join(root, 'data'));
  equal(entries, manifest.entries);
  requireDatabase(entries);
  return entries;
}
function requireDatabase(entries: Entry[]) {
  if (!entries.some((e) => e.path === 'app.sqlite' && e.type === 'file'))
    throw new Error('Missing app.sqlite; select the full DATA_DIR');
}

export function run(args: string[]) {
  const [command, sourceArg, destinationArg, acknowledgement] = args;
  if (
    args.length !== 4 ||
    !['backup', 'restore'].includes(command ?? '') ||
    !sourceArg ||
    !destinationArg ||
    acknowledgement !== '--server-stopped'
  )
    throw new Error(
      'Usage: pnpm exec tsx scripts/instance-backup.ts <backup|restore> SOURCE DESTINATION --server-stopped\nStop all server processes/writers first. This flag is your acknowledgement, NOT runtime stop verification.',
    );
  const source = safePath(sourceArg);
  const destination = safePath(destinationArg);
  disjoint(source, destination);
  // All preflight verification precedes destination creation.
  const entries = command === 'backup' ? inventory(source) : verify(source);
  requireDatabase(entries);
  if (command === 'backup') {
    mkdirSync(destination, { mode: 0o700 }); // Must not already exist.
    mkdirSync(join(destination, 'data'), { mode: 0o700 });
    copyTree(source, join(destination, 'data'), entries);
    equal(inventory(source), entries);
    equal(inventory(join(destination, 'data')), entries);
    writeFileSync(
      join(destination, 'manifest.json'),
      JSON.stringify(
        {
          format: 'betterchat-stopped-instance-v1',
          createdAt: new Date().toISOString(),
          entries,
        },
        null,
        2,
      ) + '\n',
      { flag: 'wx', mode: 0o600 },
    );
  } else {
    try {
      mkdirSync(destination, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    if (
      !lstatSync(destination).isDirectory() ||
      readdirSync(destination).length
    )
      throw new Error(
        'Restore destination must be an empty directory or absent',
      );
    chmodSync(destination, 0o700);
    copyTree(join(source, 'data'), destination, entries);
    equal(inventory(destination), entries);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    run(process.argv.slice(2));
    console.log(
      'Completed and hash-verified. Server stop was operator-acknowledged, not detected.',
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Operation failed');
    process.exitCode = 1;
  }
}
