import { describe, expect, it } from 'vitest';
import { bboxParam, RANCHI_BBOX, toNearCell } from '../src/lib/near';

describe('volunteer location is coarse before it leaves the phone', () => {
  it('sends a 5-character geohash (~4.9 km), not coordinates', () => {
    const cell = toNearCell(23.344112, 85.309621);
    expect(cell).toMatch(/^[0-9b-hjkmnp-z]{5}$/);
    expect(cell).not.toMatch(/\d+\.\d+/);
    // Two points ~300 m apart share the cell, so the server cannot tell them apart.
    expect(toNearCell(23.3441, 85.3096)).toBe(toNearCell(23.3457, 85.3111));
  });
});

describe('bboxParam', () => {
  it('formats the viewport the way the API parses it', () => {
    expect(bboxParam(RANCHI_BBOX)).toBe('23.130,84.940,23.610,85.450');
  });
});
