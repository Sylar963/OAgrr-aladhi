import { defineMessages, useT } from '@lib/i18n';
import { usePanelDocument } from '@lib/panel-document';
import { VENUE_LIST, VENUES } from '@lib/venue-meta';
import { useAppStore, useMarket } from '@stores/app-store';
import { useCallback, useEffect, useRef, useState } from 'react';
import styles from './VenuePickerButton.module.css';

const messages = defineMessages({ all: 'All' }, { all: 'Todos' });

interface VenuePickerButtonProps {
  venueIds?: string[];
  activeVenueIds?: string[];
  onToggleVenue?: (venueId: string) => void;
  label?: string;
  readOnly?: boolean;
}

export default function VenuePickerButton({
  venueIds,
  activeVenueIds,
  onToggleVenue,
  label,
  readOnly = false,
}: VenuePickerButtonProps = {}) {
  const ownerDocument = usePanelDocument();
  const t = useT(messages);
  const storeActiveVenues = useMarket((m) => m.activeVenues);
  const storeToggleVenue = useAppStore((s) => s.toggleVenue);
  const venues = venueIds
    ? venueIds.flatMap((venueId) => {
        const venue = VENUES[venueId];
        return venue ? [venue] : [];
      })
    : VENUE_LIST;
  const activeVenues = activeVenueIds ?? storeActiveVenues;
  const toggleVenue = onToggleVenue ?? storeToggleVenue;
  const allActive = activeVenues.length === venues.length;
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    function handlePointerDown(event: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    function handleEscape(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false);
    }

    ownerDocument.addEventListener('pointerdown', handlePointerDown);
    ownerDocument.addEventListener('keydown', handleEscape);
    return () => {
      ownerDocument.removeEventListener('pointerdown', handlePointerDown);
      ownerDocument.removeEventListener('keydown', handleEscape);
    };
  }, [ownerDocument]);

  const handleToggle = useCallback(() => setOpen((v) => !v), []);

  return (
    <div className={styles.picker} data-open={open || undefined} ref={rootRef}>
      <button type="button" className={styles.trigger} aria-expanded={open} onClick={handleToggle}>
        <span className={styles.logos}>
          {venues.map((venue) => (
            <img
              key={venue.id}
              src={venue.logo}
              alt={venue.shortLabel}
              title={venue.label}
              className={styles.logo}
              data-active={activeVenues.includes(venue.id)}
            />
          ))}
        </span>
        <span className={styles.count}>
          {label ?? (allActive ? t('all') : activeVenues.length.toString())}
        </span>
        <span className={styles.chevron} data-open={open || undefined}>
          ▾
        </span>
      </button>

      {open ? (
        <div className={styles.panel}>
          <div className={styles.grid}>
            {venues.map((venue) => {
              const active = activeVenues.includes(venue.id);
              return (
                <button
                  key={venue.id}
                  type="button"
                  className={styles.option}
                  data-active={active || undefined}
                  onClick={() => {
                    if (!readOnly) toggleVenue(venue.id);
                  }}
                >
                  <img src={venue.logo} alt="" className={styles.optionLogo} />
                  <span className={styles.optionName}>{venue.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
