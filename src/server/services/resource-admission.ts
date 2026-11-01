/** Process-local deterministic abuse budgets, not an OS sandbox. */
export class ResourceAdmissionError extends Error {
  readonly status = 429;
  constructor(
    message: string,
    readonly retryAfter: number,
  ) {
    super(message);
    this.name = 'ResourceAdmissionError';
  }
}

export class ResourceLease {
  private references = 1;
  constructor(private readonly onRelease: () => void) {}
  retain(): () => void {
    if (!this.references) throw new Error('Lease already released');
    this.references++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.drop();
    };
  }
  private released = false;
  release(): void {
    if (this.released) return;
    this.released = true;
    this.drop();
  }
  private drop(): void {
    if (--this.references === 0) this.onRelease();
  }
}

export class ResourceAdmission {
  private readonly entries = new Map<
    string,
    { active: boolean; starts: number[] }
  >();
  constructor(
    private readonly now = () => performance.now(),
    private readonly capacity = 4096,
  ) {}
  acquire(owner: string): ResourceLease {
    const now = this.now();
    // Only expired, inactive identities may be removed. Never evict debt.
    for (const [key, entry] of this.entries) {
      entry.starts = entry.starts.filter((time) => time > now - 60_000);
      if (!entry.active && !entry.starts.length) this.entries.delete(key);
    }
    let entry = this.entries.get(owner);
    if (entry?.active)
      throw new ResourceAdmissionError(
        'An operation for this account is still running. Retry after it finishes.',
        1,
      );
    if (entry && entry.starts.length >= 12)
      throw new ResourceAdmissionError(
        `Account resource limit reached. Retry in ${Math.ceil((entry.starts[0]! + 60_000 - now) / 1000)} seconds.`,
        Math.ceil((entry.starts[0]! + 60_000 - now) / 1000),
      );
    if (!entry) {
      if (this.entries.size >= this.capacity)
        throw new ResourceAdmissionError(
          'Resource admission is full. Retry in 60 seconds.',
          60,
        );
      entry = { active: false, starts: [] };
      this.entries.set(owner, entry);
    }
    entry.active = true;
    entry.starts.push(now);
    return new ResourceLease(() => {
      entry.active = false;
    });
  }
}
export const visionAdmission = new ResourceAdmission();
export const pdfAdmission = new ResourceAdmission();
