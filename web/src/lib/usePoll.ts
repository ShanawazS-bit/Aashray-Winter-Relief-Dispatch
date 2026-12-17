import { useCallback, useEffect, useState } from 'react';
import { errorText } from './api';

/**
 * Call fn now and every ms. A slow response never overlaps the next one, and a result that
 * arrives after stop() is dropped (so a page you left cannot be updated). Returns stop.
 */
export function startPolling<T>(fn: () => Promise<T>, ms: number, onData: (d: T) => void, onError: (msg: string) => void) {
  let stopped = false;
  let busy = false;
  const tick = async () => {
    if (busy || stopped) return;
    busy = true;
    try {
      const d = await fn();
      if (!stopped) onData(d);
    } catch (e) {
      if (!stopped) onError(errorText(e));
    } finally {
      busy = false;
    }
  };
  void tick();
  const t = setInterval(() => void tick(), ms);
  return { tick, stop: () => ((stopped = true), clearInterval(t)) };
}

/** Poll an endpoint. Volunteers get new tickets through this in-app list (no SMS in dev). */
export function usePoll<T>(fn: () => Promise<T>, ms: number, deps: unknown[] = []) {
  const [data, setData] = useState<T | undefined>();
  const [error, setError] = useState('');
  // deps are the caller's: load changes only when they do.
  const load = useCallback(fn, deps);
  const onData = useCallback((d: T) => {
    setData(d);
    setError('');
  }, []);
  const refresh = useCallback(async () => {
    try {
      onData(await load());
    } catch (e) {
      setError(errorText(e));
    }
  }, [load, onData]);
  useEffect(() => startPolling(load, ms, onData, setError).stop, [load, ms, onData]);
  return { data, error, refresh };
}
