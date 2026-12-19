import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { Replay, type Selection } from './Replay';
import { fetchJson } from '@lib/http';
vi.mock('@lib/http', () => ({ fetchJson: vi.fn() }));
afterEach(cleanup);
const prefetch = vi.fn();
function Session() {
  const [point, setPoint] = useState<Selection | null>(null);
  const [playing, toggle] = useState(false);
  return (
    <Replay
      prefetch={prefetch}
      current={point}
      select={setPoint}
      playing={playing}
      ready
      toggle={toggle}
    />
  );
}
it('advances one recorded frame, stops at a missing interval and allows manual seeking', async () => {
  vi.mocked(fetchJson).mockResolvedValue(
    [1000, 301000, 901000].map((observedAt) => ({ observedAt, expiry: '2026-12-19' })),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Session />
    </QueryClientProvider>,
  );
  const slider = (await screen.findByLabelText('Recorded frame')) as HTMLInputElement;
  fireEvent.change(screen.getByLabelText('Playback speed'), { target: { value: '4' } });
  fireEvent.click(screen.getByText('Play'));
  expect(prefetch).toHaveBeenCalledWith({ expiry: '2026-12-19', at: 301000 });
  await screen.findByText(/Gap of 10m/);
  expect(prefetch).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(screen.getByText('Play')).toBeDefined());
  expect(slider.value).toBe('1');
  fireEvent.click(screen.getByText('Next'));
  expect(slider.value).toBe('2');
  fireEvent.change(slider, { target: { value: '0' } });
  expect(slider.value).toBe('0');
});
