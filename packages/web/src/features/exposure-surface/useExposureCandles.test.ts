import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useExposureCandles } from './useExposureCandles';

afterEach(() => {
  vi.useRealTimers();
});
it('expires a tick with no new query data and replaces the previous deadline', () => {
  vi.useFakeTimers();
  vi.setSystemTime(120000);
  const bar = { timestamp: 120000, open: 50, high: 51, low: 49, close: 51 };
  const { result, rerender, unmount } = renderHook(
    (stream) => useExposureCandles(false, undefined, undefined, 0, stream),
    { initialProps: [{ bar, received: 120000 }] },
  );
  act(() => {
    vi.advanceTimersByTime(5000);
  });
  rerender([{ bar, received: 125000 }]);
  act(() => {
    vi.advanceTimersByTime(9999);
  });
  expect(result.current.spot).toBe(51);
  act(() => {
    vi.advanceTimersByTime(1);
  });
  expect(result.current.spot).toBeNull();
  unmount();
});
