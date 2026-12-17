const MAX_EDGE = 1600;
const MAX_BYTES = 2 * 1024 * 1024;
/** Strict ceiling under the 2 MB S3 presigned POST policy so multipart headers never trip 413. */
export const STRICT_MAX_JPEG_BYTES = Math.floor(1.8 * 1024 * 1024);

/**
 * Re-encode through a canvas: applies EXIF orientation, drops ALL metadata (GPS, device),
 * and shrinks to fit under `maxBytes` as image/jpeg.
 */
async function encodeJpegUnder(file: File, maxBytes: number): Promise<Blob> {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  for (const q of [0.8, 0.65, 0.5, 0.35]) {
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', q));
    if (blob && blob.size <= maxBytes) return blob;
  }
  throw new Error('Photo too large');
}

export async function prepareImage(file: File): Promise<Blob> {
  return encodeJpegUnder(file, MAX_BYTES);
}

/** Resizes and compresses a photo to image/jpeg strictly under 1.8 MB for S3 presigned POST. */
export async function compressImageToJpeg(file: File): Promise<Blob> {
  return encodeJpegUnder(file, STRICT_MAX_JPEG_BYTES);
}

/** Friction, not a control: reject gallery photos older than 5 minutes. */
export function isFreshCapture(file: File, nowMs = Date.now()): boolean {
  return nowMs - file.lastModified < 5 * 60_000;
}

export function randomToken(): string {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** 36 random bytes -> 48 URL-safe base64 chars (matches API_CONTRACT statusToken /^[A-Za-z0-9_-]{32,128}$/). */
export function randomToken48(): string {
  const b = crypto.getRandomValues(new Uint8Array(36));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
