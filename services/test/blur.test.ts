import { Jimp } from 'jimp';
import { describe, expect, it } from 'vitest';
import { blurImage } from '../src/core/blur.js';

/** A noisy test image, so pixelation is measurable. */
async function noisyJpeg(w = 200, h = 200) {
  const img = new Jimp({ width: w, height: h, color: 0x000000ff });
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) img.setPixelColor((x * 7919 + y * 104729) % 2 ? 0xffffffff : 0x000000ff, x, y);
  return new Uint8Array(await img.getBuffer('image/jpeg', { quality: 95 }));
}

/** Distinct colours in a region: low after pixelation. */
async function distinct(jpeg: Uint8Array, x0: number, y0: number, x1: number, y1: number) {
  const img = await Jimp.read(Buffer.from(jpeg));
  const seen = new Set<number>();
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) seen.add(img.getPixelColor(x, y) >>> 12);
  return seen.size;
}

describe('blurImage', () => {
  it('pixelates inside detected boxes and leaves the rest alone', async () => {
    const src = await noisyJpeg();
    const out = await blurImage(src, [{ left: 0.25, top: 0.25, width: 0.25, height: 0.25 }]);
    expect(out.fullFrame).toBe(false);
    expect(out.regions).toBe(1);
    const inside = await distinct(out.jpeg, 60, 60, 90, 90);
    const outside = await distinct(out.jpeg, 150, 150, 180, 180);
    expect(inside).toBeLessThan(outside / 4);
  });

  it('pixelates the whole frame when nothing was detected', async () => {
    const out = await blurImage(await noisyJpeg(), []);
    expect(out.fullFrame).toBe(true);
    expect(await distinct(out.jpeg, 150, 150, 180, 180)).toBeLessThan(40);
  });

  it('re-encodes without an EXIF segment', async () => {
    const out = await blurImage(await noisyJpeg(), [{ left: 0, top: 0, width: 0.5, height: 0.5 }]);
    const ascii = Buffer.from(out.jpeg).toString('latin1');
    expect(ascii.includes('Exif\u0000\u0000')).toBe(false);
  });

  it('rejects input that is not an image (caller escalates)', async () => {
    await expect(blurImage(new Uint8Array([1, 2, 3]), [])).rejects.toThrow();
  });
});
