import { describe, expect, it } from 'vitest';
import { LoginLimiter } from './login-limiter.js';

describe('login limiter', () => {
  it('limits attempts by source and username and resets after success', () => {
    const limiter = new LoginLimiter(() => 1_000);
    for (let attempt = 0; attempt < 5; attempt++) {
      const release = limiter.acquire('Alice', '192.0.2.1');
      expect(release).toBeTypeOf('function');
      release!();
    }
    expect(limiter.acquire('alice', '192.0.2.1')).toBeUndefined();
    expect(limiter.acquire('alice', '192.0.2.2')).toBeTypeOf('function');
    limiter.succeeded('ALICE', '192.0.2.1');
    expect(limiter.acquire('alice', '192.0.2.1')).toBeTypeOf('function');
  });

  it('bounds concurrent password hashing and expires attempt buckets', () => {
    let now = 10_000;
    const limiter = new LoginLimiter(() => now);
    const releases = Array.from({ length: 4 }, (_, index) =>
      limiter.acquire(`user-${index}`, '192.0.2.1'),
    );
    expect(limiter.acquire('another-user', '192.0.2.1')).toBeUndefined();
    releases.forEach((release) => release?.());
    now += 15 * 60_000;
    expect(limiter.acquire('another-user', '192.0.2.1')).toBeTypeOf('function');
  });
});
