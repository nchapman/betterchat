import { createElement } from 'react';
import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ImageAccounting } from './vision-images';

it('separates model-dependent reserve from image count and dimensions', () => {
  const html = renderToStaticMarkup(
    createElement(ImageAccounting, {
      sources: [
        {
          documentId: 'frozen',
          name: 'photo.png',
          sha256: 'a'.repeat(64),
          bytes: 100,
          mediaType: 'image/png',
          normalized: {
            sha256: 'b'.repeat(64),
            bytes: 90,
            width: 800,
            height: 600,
          },
        },
      ],
      reserve: 2048,
    }),
  );
  expect(html).toContain('Selected images: 1');
  expect(html).toContain('Image token reserve (model-dependent): 2048');
  expect(html).toContain('800 × 600');
  expect(html).not.toContain('<img');
});
