const MAX_EDGE = 1600;
const MAX_BYTES = 2 * 1024 * 1024;

/**
 * Re-encode through a canvas: applies EXIF orientation, drops ALL metadata (GPS, device),
 * and shrinks to fit the 2 MB upload policy.
 */
export async function prepareImage(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  for (const q of [0.8, 0.65, 0.5]) {
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', q));
    if (blob && blob.size <= MAX_BYTES) return blob;
  }
  throw new Error('Photo too large');
}

/** Friction, not a control: reject gallery photos older than 5 minutes. */
export function isFreshCapture(file: File, nowMs = Date.now()): boolean {
  return nowMs - file.lastModified < 5 * 60_000;
}

export function randomToken(): string {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
