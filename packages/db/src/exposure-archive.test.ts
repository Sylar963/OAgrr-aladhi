import { mkdtemp, writeFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { ExposureArchive } from './exposure-archive.js';

it('spools locally and reserves the daily window across failure and restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'exposure-'));
  try {
    let now = 1800000000000;
    const open = () => new ExposureArchive(dir, () => now);
    const query = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({});
    await open().append(now, { id: 1 });
    await open().append(now, { id: 2 });
    expect(await readdir(dir)).toHaveLength(1);
    await expect(open().pushDuringDailySync({ query })).rejects.toThrow('offline');
    now += 86399999;
    await open().pushDuringDailySync({ query });
    expect(query).toHaveBeenCalledTimes(1);
    now++;
    await open().pushDuringDailySync({ query });
    expect(query).toHaveBeenCalledTimes(2);
    expect(await readdir(dir)).toEqual(['last-attempt']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('isolates damaged slots and coalesces overlapping daily calls', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'exposure-'));
  try {
    const archive = new ExposureArchive(dir);
    await writeFile(join(dir, '123.json.gz'), 'damaged');
    await archive.append(300000, { id: 2 });
    const query = vi.fn().mockResolvedValue({});
    const first = archive.pushDuringDailySync({ query });
    expect(archive.pushDuringDailySync({ query })).toBe(first);
    await expect(first).rejects.toThrow('Damaged');
    expect(query).toHaveBeenCalledTimes(1);
    expect(await readdir(dir)).toContain('123.json.gz');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('creates the missing table only inside a reserved daily upload', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'exposure-'));
  try {
    const archive = new ExposureArchive(dir);
    const query = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('missing relation'), { code: '42P01' }))
      .mockResolvedValue({});
    await archive.append(300000, { id: 1 });
    expect(query).not.toHaveBeenCalled();
    await archive.pushDuringDailySync({ query });
    expect(query).toHaveBeenCalledTimes(3);
    expect(query.mock.calls[1]?.[0]).toContain('CREATE TABLE IF NOT EXISTS btc_exposure_frames');
    expect(query.mock.calls[2]).toEqual(query.mock.calls[0]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
