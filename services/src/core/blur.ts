import { Jimp } from 'jimp';
import type { Box } from './ports.js';

/** Grow each box so hair, ears and edges of the face are covered too. */
const PAD = 0.2;
const MAX_WIDTH = 1280;

export interface BlurResult {
  jpeg: Uint8Array;
  regions: number;
  fullFrame: boolean;
}

/**
 * Pixelate every face and person box, then re-encode as a fresh JPEG so no EXIF
 * (GPS, device) survives. If nothing was detected we cannot know whether a face
 * was missed, so the WHOLE frame is pixelated and the caller escalates. A food tray photo
 * (`wholeFrameIfNone: false`) is not expected to show anyone: with nothing detected it is only
 * re-encoded, so the trays stay visible.
 */
export async function blurImage(input: Uint8Array, boxes: Box[], opts: { wholeFrameIfNone?: boolean } = {}): Promise<BlurResult> {
  const img = await Jimp.read(Buffer.from(input));
  if (img.bitmap.width > MAX_WIDTH) img.resize({ w: MAX_WIDTH });
  const W = img.bitmap.width;
  const H = img.bitmap.height;

  const fullFrame = boxes.length === 0 && opts.wholeFrameIfNone !== false;
  const regions = fullFrame ? [{ left: 0, top: 0, width: 1, height: 1 }] : boxes;

  for (const b of regions) {
    const padW = b.width * PAD;
    const padH = b.height * PAD;
    const x = Math.max(0, Math.floor((b.left - padW) * W));
    const y = Math.max(0, Math.floor((b.top - padH) * H));
    const x2 = Math.min(W, Math.ceil((b.left + b.width + padW) * W));
    const y2 = Math.min(H, Math.ceil((b.top + b.height + padH) * H));
    const w = x2 - x;
    const h = y2 - y;
    if (w <= 0 || h <= 0) continue;
    const size = Math.max(12, Math.round(Math.max(w, h) / 10));
    img.pixelate({ size, x, y, w, h });
  }

  const out = await img.getBuffer('image/jpeg', { quality: 80 });
  return { jpeg: new Uint8Array(out), regions: fullFrame ? 0 : boxes.length, fullFrame };
}
