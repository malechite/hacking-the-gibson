import * as fs from 'node:fs';
import * as path from 'node:path';
import { StringDecoder } from 'node:string_decoder';

const MAX_READ = 1024 * 1024;

/**
 * Follows the `.jsonl` file in a folder that is currently being appended to.
 * Only text written after start() is delivered. When another file starts growing
 * and the followed one is quiet, it switches to that file.
 */
export class DirFollower {
  private readonly dir: string;
  private readonly onChunk: (text: string, switched: boolean) => void;
  private readonly intervalMs: number;
  private sizes = new Map<string, number>();
  private current: string | null = null;
  private offset = 0;
  private decoder = new StringDecoder('utf8');
  private timer: ReturnType<typeof setInterval> | undefined;
  private primed = false;
  private tick = 0;

  constructor(dir: string, onChunk: (text: string, switched: boolean) => void, intervalMs = 250) {
    this.dir = dir;
    this.onChunk = onChunk;
    this.intervalMs = intervalMs;
  }

  start(): void {
    this.poll();
    this.timer = setInterval(() => this.poll(), this.intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Public so tests can drive it without timers. */
  poll(): void {
    const fullScan = this.tick++ % 8 === 0;
    if (!fullScan && this.current) {
      this.readCurrent();
      return;
    }
    if (!fullScan) return;

    let names: string[];
    try {
      names = fs.readdirSync(this.dir).filter((n) => n.endsWith('.jsonl'));
    } catch {
      return; // folder does not exist yet
    }
    let currentGrew = false;
    let best: { name: string; from: number; mtime: number } | null = null;
    for (const name of names) {
      let st: fs.Stats;
      try {
        st = fs.statSync(path.join(this.dir, name));
      } catch {
        continue;
      }
      const prev = this.sizes.get(name);
      if (!this.primed) {
        this.sizes.set(name, st.size);
        continue;
      }
      if (name === this.current) {
        if (st.size > this.offset) currentGrew = true;
        continue;
      }
      const from = prev ?? 0;
      if (st.size > from) {
        if (!best || st.mtimeMs > best.mtime) best = { name, from, mtime: st.mtimeMs };
      }
      this.sizes.set(name, st.size);
    }
    this.primed = true;

    if (this.current && currentGrew) {
      this.readCurrent();
    } else if (best) {
      this.current = best.name;
      this.offset = best.from;
      this.decoder = new StringDecoder('utf8');
      this.readCurrent(true);
    } else if (this.current) {
      this.readCurrent();
    }
  }

  private readCurrent(switched = false): void {
    if (!this.current) return;
    const file = path.join(this.dir, this.current);
    let size: number;
    try {
      size = fs.statSync(file).size;
    } catch {
      this.current = null;
      return;
    }
    if (size < this.offset) this.offset = size; // truncated
    if (size === this.offset) {
      if (switched) this.onChunk('', true);
      return;
    }
    let from = this.offset;
    let skipped = false;
    if (size - from > MAX_READ) {
      from = size - MAX_READ;
      skipped = true;
    }
    const buf = Buffer.alloc(size - from);
    let fd: number | undefined;
    try {
      fd = fs.openSync(file, 'r');
      fs.readSync(fd, buf, 0, buf.length, from);
    } catch {
      return;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
    this.offset = size;
    this.sizes.set(this.current, size);
    if (skipped) this.decoder = new StringDecoder('utf8');
    let text = this.decoder.write(buf);
    // After a skip the first line is a fragment; drop it.
    if (skipped) text = text.slice(text.indexOf('\n') + 1);
    this.onChunk(text, switched || skipped);
  }
}
