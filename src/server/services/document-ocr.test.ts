import { expect, it } from 'vitest';
import { validateDimensions } from './document-ocr.js';

it('accepts raster boundaries and rejects oversized or invalid dimensions', () => {
  for (const [width, height] of [
    [2000, 2000],
    [4096, 976],
    [976, 4096],
    [1, 1],
  ])
    expect(() => validateDimensions(width!, height!)).not.toThrow();
  for (const [width, height] of [
    [3000, 2000],
    [4097, 1],
    [1, 4097],
    [0, 1],
    [1, 0],
    [-1, 1],
    [NaN, 1],
    [1, Infinity],
  ])
    expect(() => validateDimensions(width!, height!)).toThrow(
      'Image exceeds valid dimensions',
    );
});
