import { AsyncLocalStorage } from 'node:async_hooks';
import type { MarketInjector } from './market-data-reader.js';

type Pending = Map<string, ReturnType<MarketInjector>>;
const scopes = new AsyncLocalStorage<WeakMap<MarketInjector, Pending>>();

export class MarketReadScope {
  private readonly reads = new WeakMap<MarketInjector, Pending>();

  run<T>(work: () => T): T {
    return scopes.run(this.reads, work);
  }
}

export function readMarketPath(inject: MarketInjector, path: string): ReturnType<MarketInjector> {
  const scope = scopes.getStore();
  if (!scope) return inject(path);
  const pending = scope.get(inject) ?? new Map<string, ReturnType<MarketInjector>>();
  scope.set(inject, pending);
  const existing = pending.get(path);
  if (existing) return existing;
  const read = inject(path).finally(() => pending.delete(path));
  pending.set(path, read);
  return read;
}
