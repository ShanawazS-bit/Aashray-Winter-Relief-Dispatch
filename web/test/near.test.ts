import { describe, expect, it } from 'vitest';
import { bboxParam, DELHI_BBOX, toNearCell } from '../src/lib/near';

describe('volunteer location is coarse before it leaves the phone', () => {
  it('sends a 5-character geohash (~4.9 km), not coordinates', () => {
    const cell = toNearCell(28.613912, 77.209021);
    expect(cell).toMatch(/^[0-9b-hjkmnp-z]{5}$/);
    expect(cell).not.toMatch(/\d+\.\d+/);
    // Two points ~300 m apart share the cell, so the server cannot tell them apart.
    expect(toNearCell(28.6139, 77.209)).toBe(toNearCell(28.6155, 77.2105));
  });
});

describe('bboxParam', () => {
  it('formats the viewport the way the API parses it', () => {
    expect(bboxParam(DELHI_BBOX)).toBe('28.400,76.840,28.880,77.350');
  });
});
