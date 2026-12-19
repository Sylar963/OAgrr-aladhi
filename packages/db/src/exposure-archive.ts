import { ExposureFrameSchema, type ExposureFrame } from '@oggregator/protocol';
import { link, mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gzip, gunzip } from 'node:zlib';
import type { Pool } from 'pg';

const compress = promisify(gzip);
const decompress = promisify(gunzip);
const DAY = 86_400_000;

export class ExposureArchive {
  constructor(
    private readonly dir: string,
    private readonly now = Date.now,
  ) {}

  private async files() {
    await mkdir(this.dir, { recursive: true });
    return (await readdir(this.dir)).filter((name) => /^\d+\.json\.gz$/.test(name)).sort();
  }

  private async atomic(name: string, data: Buffer | string) {
    const path = join(this.dir, name);
    await writeFile(path + '.tmp', data);
    await rename(path + '.tmp', path);
  }

  async append(slot: number, frame: unknown) {
    const files = await this.files();
    const name = slot + '.json.gz';
    if (files.includes(name)) return;
    const bytes = await compress(JSON.stringify(frame));
    if (files.length >= 2016 || bytes.length > 512 * 1024)
      throw new Error('BTC exposure spool full or frame oversized');
    await this.atomic(name, bytes);
  }

  private get replayDir() {
    return join(this.dir, 'replay');
  }

  private tail = Promise.resolve();

  private serialize(work: () => Promise<void>) {
    const result = this.tail.then(work);
    this.tail = result.catch(() => {});
    return result;
  }

  record(frame: ExposureFrame) {
    return this.serialize(() => this.save(frame));
  }

  private async save(frame: ExposureFrame) {
    const checked = ExposureFrameSchema.parse(frame);
    const slot = Math.floor(checked.observedAt / 300000) * 300000;
    if ((await this.entries()).some((e) => Math.floor(e.observedAt / 300000) * 300000 === slot))
      return;
    await this.append(slot, checked);
    const pending = join(this.dir, slot + '.json.gz');
    const original = ExposureFrameSchema.parse(
      JSON.parse((await decompress(await readFile(pending))).toString()),
    );
    await mkdir(this.replayDir, { recursive: true });
    const dest = join(this.replayDir, original.observedAt + '_' + original.expiry + '.gz');
    await link(pending, dest).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== 'EEXIST') throw err;
    });
    for (const entry of await this.entries()) {
      if (entry.observedAt < this.now() - 7 * DAY) await unlink(join(this.replayDir, entry.name));
    }
  }

  private async entries() {
    const names = await readdir(this.replayDir).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return [];
      throw err;
    });
    return names
      .flatMap((name) => {
        const match = /^(\d+)_(\d{4}-\d{2}-\d{2})\.gz$/.exec(name);
        return match ? [{ name, observedAt: Number(match[1]), expiry: match[2]! }] : [];
      })
      .sort((a, b) => a.observedAt - b.observedAt);
  }

  async timeline() {
    const now = this.now();
    return (await this.entries())
      .filter((e) => e.observedAt >= now - 7 * DAY && e.observedAt <= now)
      .map(({ observedAt, expiry }) => ({ observedAt, expiry }));
  }

  async readAt(at: number, expiry: string) {
    if (!Number.isSafeInteger(at) || at > this.now() || !/^\d{4}-\d{2}-\d{2}$/.test(expiry))
      throw new Error('Invalid exposure key');
    const bytes = await readFile(join(this.replayDir, at + '_' + expiry + '.gz'));
    const frame = ExposureFrameSchema.parse(JSON.parse((await decompress(bytes)).toString()));
    if (frame.observedAt !== at || frame.expiry !== expiry || frame.chainAsOf > at)
      throw new Error('Exposure replay timestamp mismatch');
    return frame;
  }

  private pushing: Promise<void> | null = null;

  pushDuringDailySync(pool: Pick<Pool, 'query'>) {
    this.pushing ??= this.serialize(() => this.push(pool)).finally(() => {
      this.pushing = null;
    });
    return this.pushing;
  }

  private async push(pool: Pick<Pool, 'query'>) {
    const files = await this.files();
    if (!files.length) return;
    const marker = join(this.dir, 'last-attempt');
    const previous = await readFile(marker, 'utf8').catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return null;
      throw err;
    });
    const now = this.now();
    if (previous !== null && !(now - Number(previous) >= DAY)) return;
    // Reserve the entire window before SQL, including failures and restarts.
    await this.atomic('last-attempt', String(now));
    const damaged: string[] = [];
    for (let i = 0; i < files.length; i += 48) {
      const batch = files.slice(i, i + 48);
      const valid: string[] = [];
      const values: (Date | Buffer)[] = [];
      for (const file of batch) {
        const bytes = await readFile(join(this.dir, file));
        try {
          await decompress(bytes);
        } catch {
          damaged.push(file);
          continue;
        }
        valid.push(file);
        values.push(new Date(Number(file.split('.')[0])), bytes);
      }
      if (!valid.length) continue;
      const tuples = valid.map((_, j) => '($' + (2 * j + 1) + ',$' + (2 * j + 2) + ')');
      const insert = () =>
        pool.query(
          'INSERT INTO btc_exposure_frames (slot_ts,payload_gzip) VALUES ' +
            tuples.join(',') +
            ' ON CONFLICT (slot_ts) DO NOTHING',
          values,
        );
      try {
        await insert();
      } catch (err) {
        if (!(err instanceof Error) || !('code' in err) || err.code !== '42P01') throw err;
        // Bootstrap only inside the existing daily write window, never on server startup.
        const ddl = await readFile(
          new URL('../migrations/0048_create_btc_exposure_frames.sql', import.meta.url),
          'utf8',
        );
        await pool.query(ddl);
        await insert();
      }
      for (const file of valid) await unlink(join(this.dir, file));
    }
    if (damaged.length)
      throw new Error('Damaged BTC exposure frames retained: ' + damaged.join(','));
  }
}
