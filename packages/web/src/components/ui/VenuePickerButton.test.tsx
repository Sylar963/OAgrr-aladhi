import { VENUE_IDS } from '@lib/venue-meta';
import { selectActiveMarket, useAppStore } from '@stores/app-store';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { setTestMarket } from '@/test/market-state';
import VenuePickerButton from './VenuePickerButton';

beforeEach(() => setTestMarket({ activeVenues: [...VENUE_IDS] }));
afterEach(() => {
  cleanup();
  setTestMarket({ activeVenues: [...VENUE_IDS] });
});

describe('VenuePickerButton', () => {
  it('opens only the clicked picker and switches menus when another picker is clicked', () => {
    render(
      <>
        <VenuePickerButton label="Workspace venues" />
        <VenuePickerButton label="Chain venues" />
      </>,
    );
    const workspace = screen.getByRole('button', { name: /Workspace venues/ });
    const chain = screen.getByRole('button', { name: /Chain venues/ });

    fireEvent.pointerDown(workspace);
    fireEvent.click(workspace);
    expect(workspace.getAttribute('aria-expanded')).toBe('true');
    expect(chain.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getAllByRole('button', { name: 'Deribit' })).toHaveLength(1);

    const deribit = screen.getByRole('button', { name: 'Deribit' });
    fireEvent.pointerDown(deribit);
    fireEvent.click(deribit);
    expect(selectActiveMarket(useAppStore.getState()).activeVenues).not.toContain('deribit');
    expect(workspace.getAttribute('aria-expanded')).toBe('true');
    expect(chain.getAttribute('aria-expanded')).toBe('false');
    for (const trigger of [workspace, chain]) {
      expect(trigger.querySelector('img[title="Deribit"]')?.getAttribute('data-active')).toBe(
        'false',
      );
    }

    fireEvent.pointerDown(chain);
    fireEvent.click(chain);
    expect(workspace.getAttribute('aria-expanded')).toBe('false');
    expect(chain.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getAllByRole('button', { name: 'Deribit' })).toHaveLength(1);

    fireEvent.click(chain);
    expect(chain.getAttribute('aria-expanded')).toBe('false');
  });

  it('dismisses the menu on Escape or an outside pointer press', () => {
    render(<VenuePickerButton label="Venues" />);
    const trigger = screen.getByRole('button', { name: /Venues/ });

    fireEvent.click(trigger);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(trigger);
    fireEvent.pointerDown(document.body);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });
});
