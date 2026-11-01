import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

// The deployment key lives beside the database, not inside it. Back up both.
export function loadSecretKey(path: string, hasEncryptedRecords: boolean) {
  try {
    const key = readFileSync(path);
    if (key.length !== 32) throw new Error('Invalid encryption key file.');
    return key;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    if (hasEncryptedRecords)
      throw new Error(
        'Provider encryption key is missing. Restore encryption.key from backup.',
        { cause: error },
      );
    const key = randomBytes(32);
    try {
      writeFileSync(path, key, { flag: 'wx', mode: 0o600 });
      return key;
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== 'EEXIST') throw cause;
      return loadSecretKey(path, true);
    }
  }
}

export class SecretBox {
  constructor(private readonly key: Buffer) {
    if (key.length !== 32)
      throw new Error('Encryption requires a 32-byte key.');
  }
  seal(value: string, identity: string) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, nonce);
    cipher.setAAD(Buffer.from(identity));
    const encrypted = Buffer.concat([
      cipher.update(value, 'utf8'),
      cipher.final(),
    ]);
    return [
      'v1',
      nonce.toString('base64'),
      cipher.getAuthTag().toString('base64'),
      encrypted.toString('base64'),
    ].join('.');
  }
  open(value: string, identity: string) {
    const [version, nonce, tag, ciphertext] = value.split('.');
    if (version !== 'v1' || !nonce || !tag || ciphertext === undefined)
      throw new Error('Invalid encrypted credential.');
    const decipher = createDecipheriv(
      'aes-256-gcm',
      this.key,
      Buffer.from(nonce, 'base64'),
    );
    decipher.setAAD(Buffer.from(identity));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([
      decipher.update(Buffer.from(ciphertext, 'base64')),
      decipher.final(),
    ]).toString('utf8');
  }
}
