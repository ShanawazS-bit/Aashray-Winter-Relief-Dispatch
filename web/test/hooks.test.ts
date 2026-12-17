import ngeohash from 'ngeohash';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/lib/api';
import { LOCATION_DENIED, locateOnce, NO_GEOLOCATION } from '../src/lib/near';
import { startPolling } from '../src/lib/usePoll';

describe('locateOnce (volunteer location)', () => {
  it('reports only the ~5 km cell, never the exact position', () => {
    const geo = { getCurrentPosition: vi.fn((ok: PositionCallback) => ok({ coords: { latitude: 23.34411, longitude: 85.30961 } } as GeolocationPosition)) };
    const onCell = vi.fn();
    locateOnce(geo, onCell, vi.fn());
    expect(onCell).toHaveBeenCalledWith(ngeohash.encode(23.34411, 85.30961, 5));
    expect(onCell.mock.calls[0]![0]).toHaveLength(5);
    expect(JSON.stringify(onCell.mock.calls)).not.toContain('23.344');
  });

  it('asks for a coarse, cached fix (no GPS lock needed)', () => {
    const geo = { getCurrentPosition: vi.fn() };
    locateOnce(geo, vi.fn(), vi.fn());
    expect(geo.getCurrentPosition.mock.calls[0]![2]).toMatchObject({ enableHighAccuracy: false, maximumAge: 300_000 });
  });

  it('explains a denied permission and a browser with no location', () => {
    const onError = vi.fn();
    locateOnce({ getCurrentPosition: (_ok: PositionCallback, err?: PositionErrorCallback | null) => err!({ code: 1 } as GeolocationPositionError) }, vi.fn(), onError);
    locateOnce(undefined, vi.fn(), onError);
    expect(onError.mock.calls).toEqual([[LOCATION_DENIED], [NO_GEOLOCATION]]);
  });
});

describe('startPolling', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('loads now and then every interval until stopped', async () => {
    const fn = vi.fn().mockResolvedValue([1]);
    const onData = vi.fn();
    const p = startPolling(fn, 1000, onData, vi.fn());
    await vi.advanceTimersByTimeAsync(2500);
    expect(fn).toHaveBeenCalledTimes(3);
    p.stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(fn).toHaveBeenCalledTimes(3);
    expect(onData).toHaveBeenCalledWith([1]);
  });

  it('never overlaps a slow request with the next one', async () => {
    let release!: () => void;
    const fn = vi.fn(() => new Promise<string>((r) => (release = () => r('ok'))));
    const p = startPolling(fn, 1000, vi.fn(), vi.fn());
    await vi.advanceTimersByTimeAsync(3500);
    expect(fn).toHaveBeenCalledTimes(1);
    release();
    await vi.advanceTimersByTimeAsync(1000);
    expect(fn).toHaveBeenCalledTimes(2);
    p.stop();
  });

  it('drops a response that arrives after stop (page left)', async () => {
    let release!: () => void;
    const onData = vi.fn();
    const p = startPolling(() => new Promise<string>((r) => (release = () => r('late'))), 1000, onData, vi.fn());
    p.stop();
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(onData).not.toHaveBeenCalled();
  });

  it('turns API errors into readable text', async () => {
    const onError = vi.fn();
    const p = startPolling(() => Promise.reject(new ApiError(400, 'NEAR_REQUIRED')), 1000, vi.fn(), onError);
    await vi.advanceTimersByTimeAsync(0);
    expect(onError).toHaveBeenCalledWith('Allow location to see requests near you.');
    p.stop();
  });
});
