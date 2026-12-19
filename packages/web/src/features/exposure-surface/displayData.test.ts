import { expect, it } from 'vitest';
import type { ExposureResponse } from '@oggregator/protocol';
import { impliedRange, priceChannel, ivDefaults, liveCandles } from './displayData';

const bar = (timestamp: number, close: number) => ({
  timestamp,
  open: close,
  close,
  low: close,
  high: close,
});

it('keeps completed closes and ignores delayed ticks for the live price', () => {
  const history = [bar(60000, 50), bar(120000, 51)];
  const stream = [
    { bar: bar(120000, 52), received: 121000 },
    { bar: bar(60000, 40), received: 122000 },
  ];
  expect(liveCandles(history, stream, 123000)).toEqual({
    spot: 52,
    bars: [history[0], bar(120000, 52)],
  });
  expect(liveCandles(history, stream, 135000)).toEqual({ spot: null, bars: history });
});

it('selects current near-ATM Bybit calls and puts even when older marks are closer', () => {
  const marks: ExposureResponse['marks'] = [
    { time: 1, ivs: { 'BTC-19DEC26-47000-C': 0.5 } },
    {
      time: 2,
      ivs: {
        'bybit:BTC-19DEC26-42000-C-USDT': 0.4,
        'bybit:BTC-19DEC26-47250-P-USDT': 0.5,
        'bybit:BTC-19DEC26-47250-C-USDT': 0.6,
      },
    },
  ];
  expect(ivDefaults(marks, 47000)).toEqual([
    'bybit:BTC-19DEC26-47250-C-USDT',
    'bybit:BTC-19DEC26-47250-P-USDT',
  ]);
});

it('retains the last streamed close until a completed candle is available', () => {
  const history = [bar(60000, 50)];
  const stream = [{ bar: bar(60000, 52), received: 119000 }];
  expect(liveCandles(history, stream, 121000, 90000)).toEqual({
    spot: null,
    bars: [bar(60000, 52)],
  });
});

it('uses only recorded marks known by candle close and leaves gaps after 7.5 minutes', () => {
  const expiryTs = 31536060000;
  const data = {
    expiryTs,
    observedAt: 900000,
    marks: [
      { time: 60000, ivs: { 'bybit:BTC-20DEC26-50-C-USDT': 0.2 } },
      { time: 60001, ivs: { 'bybit:BTC-20DEC26-50-C-USDT': 0.4 } },
      { time: 900000, ivs: { 'bybit:BTC-20DEC26-50-C-USDT': 0.9 } },
    ],
  };
  const path = priceChannel(data, [bar(0, 50), bar(60000, 50), bar(540000, 50), bar(900000, 50)]);
  expect(path.map((p) => p.time)).toEqual([60000, 120000]);
  expect(path[0]?.range).toEqual([40, 60]);
  expect(path[1]?.range).toEqual(impliedRange(50, 0.4, expiryTs - 120000));
  expect(impliedRange(50, 0.4, 0)).toBeNull();
});
