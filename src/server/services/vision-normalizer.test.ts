import { describe, expect, it } from 'vitest';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { normalizeVisionImages } from './vision-normalizer.js';
import { ResourceLease } from './resource-admission.js';

const signal = () => new AbortController().signal;
const png = (w = 12, h = 6) => createCanvas(w, h).toBuffer('image/png');
const input = () => ({ bytes: png(), format: 'png' as const });

describe('real vision worker', () => {
  it('reencodes PNG and JPEG, flattens white, preserves size and downsizes', async () => {
    const jpeg = createCanvas(20, 10).toBuffer('image/jpeg');
    const results = await normalizeVisionImages(
      [
        input(),
        { bytes: jpeg, format: 'jpeg' },
        { bytes: png(2048, 1000), format: 'png' },
      ],
      signal(),
    );
    expect(results.map(({ width, height }) => [width, height])).toEqual([
      [12, 6],
      [20, 10],
      [1024, 500],
    ]);
    for (const result of results) {
      expect([...result.data.slice(0, 3)]).toEqual([255, 216, 255]);
      const image = await loadImage(Buffer.from(result.data));
      expect(image.width).toBe(result.width);
    }
    const canvas = createCanvas(12, 6);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(await loadImage(Buffer.from(results[0]!.data)), 0, 0);
    expect([...ctx.getImageData(0, 0, 1, 1).data]).toEqual([
      255, 255, 255, 255,
    ]);
  });

  it('does not retain original JPEG comments or EXIF/ICC segments', async () => {
    const jpeg = createCanvas(8, 8).toBuffer('image/jpeg');
    const segment = (marker: number, text: string) => {
      const body = Buffer.from(text);
      const head = Buffer.from([255, marker, 0, 0]);
      head.writeUInt16BE(body.length + 2, 2);
      return Buffer.concat([head, body]);
    };
    const bytes = Buffer.concat([
      jpeg.subarray(0, 2),
      segment(0xfe, 'private-comment'),
      segment(0xe1, 'Exif\0\0private-exif'),
      segment(0xe2, 'ICC_PROFILE\0private-icc'),
      jpeg.subarray(2),
    ]);
    const [result] = await normalizeVisionImages(
      [{ bytes, format: 'jpg' }],
      signal(),
    );
    for (const text of [
      'private-comment',
      'private-exif',
      'private-icc',
      'Exif\0',
      'ICC_PROFILE',
    ])
      expect(Buffer.from(result!.data).includes(text)).toBe(false);
  });

  it('rejects invalid counts, oversized bytes, unsupported, corrupt and dimension bombs', async () => {
    await expect(normalizeVisionImages([], signal())).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      normalizeVisionImages(Array.from({ length: 5 }, input), signal()),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      normalizeVisionImages(
        [{ bytes: new Uint8Array(2 * 1024 * 1024 + 1), format: 'png' }],
        signal(),
      ),
    ).rejects.toMatchObject({ status: 413 });
    await expect(
      normalizeVisionImages(
        [{ bytes: Buffer.from('GIF89a'), format: 'png' }],
        signal(),
      ),
    ).rejects.toMatchObject({ status: 400 });
    const bomb = png();
    bomb.writeUInt32BE(100000, 16);
    await expect(
      normalizeVisionImages([{ bytes: bomb, format: 'png' }], signal()),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      normalizeVisionImages(
        [{ bytes: png().subarray(0, 33), format: 'png' }],
        signal(),
      ),
    ).rejects.toMatchObject({ status: expect.toBeOneOf([400, 503]) });
  });

  it('retains a real cancelled child lease after the request releases its reference', async () => {
    let released = false;
    let close!: () => void;
    const closed = new Promise<void>((resolve) => {
      close = resolve;
    });
    const lease = new ResourceLease(() => {
      released = true;
      close();
    });
    const controller = new AbortController();
    const work = normalizeVisionImages([input()], controller.signal, lease);
    controller.abort();
    try {
      await expect(work).rejects.toMatchObject({ status: 400 });
      lease.release();
      expect(released).toBe(false);
    } finally {
      lease.release();
      await closed;
    }
    expect(released).toBe(true);
  });

  it('cancels before spawn and in flight, retains slots until close, then recovers', async () => {
    const pre = new AbortController();
    pre.abort();
    await expect(
      normalizeVisionImages([input()], pre.signal),
    ).rejects.toMatchObject({ status: 400 });
    const first = new AbortController();
    const second = new AbortController();
    const a = normalizeVisionImages([input()], first.signal);
    const b = normalizeVisionImages([input()], second.signal);
    const assertions = [
      expect(a).rejects.toMatchObject({ status: 400 }),
      expect(b).rejects.toMatchObject({ status: 400 }),
    ];
    await expect(
      normalizeVisionImages([input()], signal()),
    ).rejects.toMatchObject({ status: 429 });
    first.abort();
    second.abort();
    await expect(
      normalizeVisionImages([input()], signal()),
    ).rejects.toMatchObject({ status: 429 });
    await Promise.all(assertions);
    // Close is asynchronous; retry only busy responses, with a bounded deadline.
    for (let attempt = 0; ; attempt++) {
      try {
        expect(await normalizeVisionImages([input()], signal())).toHaveLength(
          1,
        );
        break;
      } catch (error) {
        if (attempt >= 50 || (error as { status: number }).status !== 429)
          throw error;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    }
  });
});
