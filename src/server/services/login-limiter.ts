type Bucket = { startedAt: number; attempts: number };

const WINDOW_MS = 15 * 60_000;
const USER_LIMIT = 5;
const MAX_BUCKETS = 4_096;
const MAX_CONCURRENT = 4;

export class LoginLimiter {
  private buckets = new Map<string, Bucket>();
  private active = 0;

  constructor(private readonly now: () => number = Date.now) {}

  acquire(username: string, address: string) {
    const now = this.now();
    for (const [key, bucket] of this.buckets) {
      if (now - bucket.startedAt >= WINDOW_MS) this.buckets.delete(key);
    }
    const key = `${address}\0${username.toLowerCase()}`;
    const bucket = this.buckets.get(key);
    if ((bucket?.attempts ?? 0) >= USER_LIMIT || this.active >= MAX_CONCURRENT)
      return undefined;

    if (!bucket && this.buckets.size >= MAX_BUCKETS) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey !== undefined) this.buckets.delete(oldestKey);
    }
    this.buckets.set(
      key,
      bucket
        ? { ...bucket, attempts: bucket.attempts + 1 }
        : { startedAt: now, attempts: 1 },
    );
    this.active++;
    return () => {
      this.active--;
    };
  }

  succeeded(username: string, address: string) {
    this.buckets.delete(`${address}\0${username.toLowerCase()}`);
  }
}
