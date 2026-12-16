import { ChainRuntimeRegistry, logger } from '@oggregator/core';
import { z } from 'zod';
import { bookLookup } from './dealer-book-lookup.js';
import { venueSubscriptions } from './venue-subscriptions.js';

const log = logger.child({ component: 'chain-runtime' });

export const chainEngines = new ChainRuntimeRegistry({
  pushIntervalMs:
    z.enum(['250', '500']).default('250').parse(process.env['CHAIN_PUSH_INTERVAL_MS']) === '250'
      ? 250
      : 500,
  coordinator: venueSubscriptions,
  log: { warn: (obj, msg) => log.warn(obj, msg) },
  bookLookup,
});
