import { describe, expect, it } from 'vitest';
import {
  ResourceAdmission,
  ResourceAdmissionError,
} from './resource-admission.js';

describe('resource admission', () => {
  it('provides typed retry delays for active, capacity, and rolling-rate rejection', () => {
    let now = 0;
    const gate = new ResourceAdmission(() => now, 1);
    const reject = (owner: string, retryAfter: number) => {
      expect(() => gate.acquire(owner)).toThrow(ResourceAdmissionError);
      expect(() => gate.acquire(owner)).toThrow(
        expect.objectContaining({ status: 429, retryAfter }),
      );
    };
    const lease = gate.acquire('a');
    reject('a', 1);
    reject('b', 60);
    lease.release();
    for (let i = 1; i < 12; i++) gate.acquire('a').release();
    reject('a', 60);
    now = 1;
    reject('a', 60);
    now = 1000;
    reject('a', 59);
    now = 59_999;
    reject('a', 1);
    now = 60_000;
    gate.acquire('a').release();
  });
  it('isolates accounts and retains cancellation debt until child close', () => {
    const gate = new ResourceAdmission();
    const lease = gate.acquire('a');
    const close = lease.retain();
    lease.release();
    lease.release();
    expect(() => gate.acquire('a')).toThrow('still running');
    gate.acquire('b').release();
    close();
    close();
    gate.acquire('a').release();
  });
  it('allows twelve starts per rolling minute with exact refill', () => {
    let now = 0;
    const gate = new ResourceAdmission(() => now);
    for (let i = 0; i < 12; i++) gate.acquire('a').release();
    expect(() => gate.acquire('a')).toThrow('60 seconds');
    now = 59_999;
    expect(() => gate.acquire('a')).toThrow('1 seconds');
    now = 60_000;
    gate.acquire('a').release();
  });
  it('bounds identities without evicting active leases or rate debt', () => {
    let now = 0;
    const gate = new ResourceAdmission(() => now, 2);
    const active = gate.acquire('a');
    gate.acquire('b').release();
    expect(() => gate.acquire('c')).toThrow('full');
    now = 60_000;
    gate.acquire('c').release();
    expect(() => gate.acquire('a')).toThrow('still running');
    active.release();
    gate.acquire('d').release();
  });
});
