import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { it, expect, vi } from 'vitest';
import { AlertSettings, NewsAlerts } from './NewsAlerts';
it('suppresses backfill, expires yellow and keeps red until dismissed', () => {
  vi.useFakeTimers();
  let send: (data: string) => void = () => {};
  class Socket {
    onmessage?: (e: { data: string }) => void;
    constructor() {
      send = (data) => this.onmessage?.({ data });
    }
    close() {}
  }
  vi.stubGlobal('WebSocket', Socket);
  try {
    localStorage.clear();
    render(
      <>
        <AlertSettings />
        <NewsAlerts open={() => {}} />
      </>,
    );
    let sequence = 0;
    function push(id: string, alertTier: string, backfill = false) {
      const now = Date.now();
      const entry = {
        cursor: 'a:' + ++sequence,
        sequence,
        receivedAt: now,
        firstReceivedAt: now,
        revision: 1,
        backfill,
        alertTier,
        observation: {
          id,
          text: id,
          source: 'feed',
          timestamp: now,
          url: '',
          ruleTag: null,
          handle: null,
          classification: 'BAD',
          upstreamCreatedAt: null,
        },
      };
      act(() =>
        send(
          JSON.stringify({
            type: 'events',
            page: {
              events: [entry],
              nextCursor: entry.cursor,
              hasMore: false,
              oldestCursor: null,
              generatedAt: now,
              health: null,
            },
          }),
        ),
      );
    }
    push('old news', 'critical', true);
    push('red story', 'critical');
    push('amber story', 'watch');
    expect(screen.queryByText('old news')).toBeNull();
    expect(screen.getByText('amber story')).toBeTruthy();
    act(() => vi.advanceTimersByTime(6000));
    push('second amber', 'watch');
    act(() => vi.advanceTimersByTime(6000));
    expect(screen.queryByText('amber story')).toBeNull();
    expect(screen.getByText('second amber')).toBeTruthy();
    act(() => vi.advanceTimersByTime(6000));
    expect(screen.queryByText('amber story')).toBeNull();
    expect(screen.getByText('red story')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Dismiss headline'));
    fireEvent.click(screen.getByLabelText(/Red ·/));
    push('muted story', 'critical');
    expect(screen.queryByText('muted story')).toBeNull();
  } finally {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    localStorage.clear();
  }
});
