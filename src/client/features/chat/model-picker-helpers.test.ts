import { expect, it } from 'vitest';
import { filterModels } from './model-picker-helpers';
it('searches the entire catalog by names and ID substrings, bounded to 50', () => {
  const models = Array.from({ length: 10001 }, (_, n) => ({
    id: `endpoint/${n}`,
    name: `Readable name ${n}`,
  }));
  expect(filterModels(models, 'Readable name 10000').results).toEqual([
    models[10000],
  ]);
  expect(filterModels(models, '  ENDPOINT/9999  ').results).toEqual([
    models[9999],
  ]);
  expect(filterModels(models, '  READABLE NAME 10000  ').results).toEqual([
    models[10000],
  ]);
  expect(filterModels(models, '').count).toBe(10001);
  expect(filterModels(models, '').results).toHaveLength(50);
});
