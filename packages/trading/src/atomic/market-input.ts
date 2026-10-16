import type { QuoteKey, QuoteProvider } from '../gateways/quote-provider.js';

export interface MarketInput {
  value: number;
  source: string;
  asOfMs: number | null;
}

export interface FreshnessPolicy {
  maxAgeMs: number;
}

export const DEFAULT_FRESHNESS_POLICY: FreshnessPolicy = { maxAgeMs: 60_000 };

export function isFreshInput(
  asOfMs: number | null | undefined,
  decisionAtMs: number,
  policy: FreshnessPolicy,
): boolean {
  return (
    asOfMs != null &&
    Number.isFinite(asOfMs) &&
    asOfMs > 0 &&
    asOfMs <= decisionAtMs &&
    decisionAtMs - asOfMs <= policy.maxAgeMs
  );
}

// An aggregate is only as fresh as its oldest contributor, and untimestamped
// if any contributor is.
export function aggregateInputs(inputs: MarketInput[], source: string): MarketInput | null {
  if (inputs.length === 0) return null;
  let asOfMs: number | null = Number.POSITIVE_INFINITY;
  for (const input of inputs) {
    if (input.asOfMs == null || asOfMs == null) {
      asOfMs = null;
    } else {
      asOfMs = Math.min(asOfMs, input.asOfMs);
    }
  }
  const value = inputs.reduce((sum, input) => sum + input.value, 0) / inputs.length;
  return { value, source, asOfMs };
}

export function quoteKeyId(key: QuoteKey): string {
  return `${key.underlying}|${key.expiry}|${key.strike}|${key.optionRight}`;
}

export class ExecutionMarketGateway {
  constructor(private readonly quotes: QuoteProvider) {}

  async markInput(key: QuoteKey): Promise<MarketInput | null> {
    const books = await this.quotes.getBooks(key, []);
    const contributors: MarketInput[] = [];
    for (const book of books) {
      if (book.markUsd == null) continue;
      contributors.push({ value: book.markUsd, source: book.venue, asOfMs: book.asOfMs ?? null });
    }
    return aggregateInputs(contributors, `mark:${quoteKeyId(key)}`);
  }

  async spotInput(
    key: QuoteKey,
    venues: Parameters<QuoteProvider['getBooks']>[1],
  ): Promise<MarketInput | null> {
    const books = await this.quotes.getBooks(key, venues);
    for (const book of books) {
      if (book.underlyingPriceUsd != null && book.underlyingPriceUsd > 0) {
        return {
          value: book.underlyingPriceUsd,
          source: `spot:${book.venue}`,
          asOfMs: book.asOfMs ?? null,
        };
      }
    }
    return null;
  }
}
