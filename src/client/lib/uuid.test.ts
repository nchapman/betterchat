import { afterEach, describe, expect, it, vi } from 'vitest';
import { newId } from './uuid';

describe('newId', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('uses crypto.randomUUID when available', () => {
    vi.stubGlobal('crypto', {
      randomUUID: () => '11111111-2222-4333-8444-555555555555',
    });

    expect(newId()).toBe('11111111-2222-4333-8444-555555555555');
  });

  it('falls back to getRandomValues outside secure contexts', () => {
    vi.stubGlobal('crypto', {
      getRandomValues: (array: Uint8Array) => {
        array.fill(0x12);
        return array;
      },
    });

    expect(newId()).toBe('12121212-1212-4212-9212-121212121212');
  });
});
