/**
 * The account of what the service does and how long it takes (planning/core.md, the Direction "The service instrumented for its performance", steps 2 and 4).
 *
 * Three kinds of thing are counted, each as a count, a total time and a worst time: an operation (`insert`, `tree`, ...), a pass over the whole graph (`load`, `reload`, `linkSweep`,
 * `tombstoneGc`, `startupSweep`, `start`) and a flush (with the bytes it wrote as well). The counters live in memory for the whole run and are shown by `aperas service status` (`snapshot`).
 *
 * Two files are written to `$XDG_CACHE_HOME/aperas/<projectId>/` (`~/.cache/aperas/<projectId>/`), a cache that can be deleted without loss; the event log `service.log` gets nothing from here.
 *  - `perf-summary.jsonl`: one line a minute (`closeMinute`), always on, the lines older than 90 days dropped at the start (`trimSummary`).
 *  - `perf.jsonl`: one line for each operation, flush and pass, only when `detail` is on (the `perfLog` setting of `aperas.config.json`), rotated by size (10 MB, 5 files kept).
 * Lines are held in memory and written by `drain`, which the service calls on its flush interval, so no write is made for an operation.
 *
 * A line of `perf.jsonl` (one JSON object):
 *   {"t":"2026-12-09T10:00:00.123Z","k":"op","n":"insert","ms":12.34,"ok":true,"ids":{"parent":"BlockNode:…","created":{"n":3,"first":["BlockNode:…", …]}}}
 *   (`ids`, the nodes the operation acted on, is `perfTrace.ts`'s, and absent for an operation that names none.)
 *   {"t":"...","k":"flush","n":"content","ms":8.5,"bytes":4194304}
 *   {"t":"...","k":"pass","n":"linkSweep","ms":2310.2,"note":"startup"}
 * A line of `perf-summary.jsonl`, for the minute that ends at `t`:
 *   {"t":"...","s":60,"cpuMs":{"user":41.2,"system":3.1},"rssMb":341,"ops":{"insert":{"n":3,"ms":41.2,"max":20.1,"err":0}},"flush":{"n":2,"ms":17,"max":9,"bytes":8388608},"passes":{"linkSweep":{"n":0,...}}}
 * (`ops` and `passes` list only what ran in the minute.)
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, openSync, readSync, closeSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import type { TraceIds } from './perfTrace';

export const PERF_DETAIL_FILE = 'perf.jsonl';
export const PERF_SUMMARY_FILE = 'perf-summary.jsonl';
/** Size at which `perf.jsonl` is rotated, and how many files (the current one and the rotated ones) are kept: 50 MB at most. */
export const PERF_DETAIL_MAX_BYTES = 10 * 1024 * 1024;
export const PERF_DETAIL_KEEP_FILES = 5;
/** How long the lines of the summary are kept. */
export const PERF_SUMMARY_KEEP_DAYS = 90;

/** The directory of the performance log of a project: `$XDG_CACHE_HOME/aperas/<projectId>`, else `~/.cache/aperas/<projectId>` (a relative `XDG_CACHE_HOME` is ignored, as the specification says). */
export function perfDirOf(projectId: string, env: NodeJS.ProcessEnv = process.env): string {
  const xdg = env.XDG_CACHE_HOME;
  const base = xdg !== undefined && xdg !== '' && isAbsolute(xdg) ? xdg : join(homedir(), '.cache');
  return join(base, 'aperas', projectId);
}

export interface Tally {
  /** How many times. */
  n: number;
  /** The total time in ms. */
  totalMs: number;
  /** The worst time in ms. */
  maxMs: number;
}

export interface OpTally extends Tally {
  /** How many of the calls ended in an error. */
  errors: number;
}

export interface FlushTally extends Tally {
  /** The bytes written, all flushes. */
  bytes: number;
  /** The last flush: its time and size. */
  lastMs: number;
  lastBytes: number;
}

/** What `aperas service status` shows: the counters of the run so far. */
export interface PerfSnapshot {
  /** When the counters began, the start of the process. */
  since: string;
  /** Whether `perf.jsonl` is written (the setting `perfLog`). */
  detail: boolean;
  dir: string;
  ops: Record<string, OpTally>;
  flush: FlushTally;
  passes: Record<string, Tally>;
  cpuMs: { user: number; system: number };
  rssMb: number;
}

export interface PerfAccountOptions {
  /** The directory the two files are in. */
  dir: string;
  /** Whether `perf.jsonl` is written. */
  detail: boolean;
  /** The clock of the lines, in ms since the epoch (a test's own). */
  now?: () => number;
  detailMaxBytes?: number;
  detailKeepFiles?: number;
  summaryKeepDays?: number;
}

const round = (ms: number): number => Math.round(ms * 100) / 100;
const newTally = (): Tally => ({ n: 0, totalMs: 0, maxMs: 0 });
const newFlush = (): FlushTally => ({ ...newTally(), bytes: 0, lastMs: 0, lastBytes: 0 });

function add(tally: Tally, ms: number): void {
  tally.n++;
  tally.totalMs += ms;
  if (ms > tally.maxMs) tally.maxMs = ms;
}

function tallyOf<T extends Tally>(map: Map<string, T>, name: string, make: () => T): T {
  let t = map.get(name);
  if (t === undefined) { t = make(); map.set(name, t); }
  return t;
}

/** One window of counters: the whole run, or one minute. */
class Window {
  ops = new Map<string, OpTally>();
  passes = new Map<string, Tally>();
  flush = newFlush();
  op(name: string, ms: number, ok: boolean): void {
    const t = tallyOf(this.ops, name, () => ({ ...newTally(), errors: 0 }));
    add(t, ms);
    if (!ok) t.errors++;
  }
  pass(name: string, ms: number): void { add(tallyOf(this.passes, name, newTally), ms); }
  flushed(ms: number, bytes: number): void {
    add(this.flush, ms);
    this.flush.bytes += bytes;
    this.flush.lastMs = ms;
    this.flush.lastBytes = bytes;
  }
}

const plain = <T extends Tally>(map: Map<string, T>): Record<string, T> => Object.fromEntries([...map].map(([k, v]) => [k, { ...v }]));
const brief = (t: Tally): { n: number; ms: number; max: number } => ({ n: t.n, ms: round(t.totalMs), max: round(t.maxMs) });

export class PerfAccount {
  private readonly dir: string;
  private detail: boolean;
  private readonly now: () => number;
  private readonly detailMax: number;
  private readonly keepFiles: number;
  private readonly keepDays: number;
  private readonly startedAt: number;
  private run = new Window();
  private minute = new Window();
  private minuteBegan: number;
  private cpuMark = process.cpuUsage();
  private detailBuf: string[] = [];
  private summaryBuf: string[] = [];
  private detailBytes = -1; // the size of `perf.jsonl` on disk, read at the first write

  constructor(options: PerfAccountOptions) {
    this.dir = options.dir;
    this.detail = options.detail;
    this.now = options.now ?? Date.now;
    this.detailMax = options.detailMaxBytes ?? PERF_DETAIL_MAX_BYTES;
    this.keepFiles = Math.max(1, options.detailKeepFiles ?? PERF_DETAIL_KEEP_FILES);
    this.keepDays = options.summaryKeepDays ?? PERF_SUMMARY_KEEP_DAYS;
    this.startedAt = this.now();
    this.minuteBegan = this.startedAt;
  }

  private line(kind: string, name: string, ms: number, extra: string): void {
    this.detailBuf.push(`{"t":"${new Date(this.now()).toISOString()}","k":"${kind}","n":${JSON.stringify(name)},"ms":${round(ms)}${extra}}\n`);
  }

  /** Whether `perf.jsonl` is written, so that a caller makes what only its lines carry (`perfTrace.ts`) only then. */
  get detailOn(): boolean { return this.detail; }
  /** Turns the detail file on or off (a `reload` that finds the setting `perfLog` changed). */
  setDetail(on: boolean): void { this.detail = on; }

  /** One operation of the service ended after `ms`, in an error or not; `ids` are the nodes it acted on (`perfTrace.ts`), for its line of `perf.jsonl` only. */
  op(name: string, ms: number, ok: boolean, ids?: TraceIds): void {
    this.run.op(name, ms, ok);
    this.minute.op(name, ms, ok);
    if (this.detail) this.line('op', name, ms, `,"ok":${ok}${ids === undefined ? '' : `,"ids":${JSON.stringify(ids)}`}`);
  }

  /** One flush of the graph `graph` took `ms` and wrote `bytes`. */
  flushed(graph: string, ms: number, bytes: number): void {
    this.run.flushed(ms, bytes);
    this.minute.flushed(ms, bytes);
    if (this.detail) this.line('flush', graph, ms, `,"bytes":${bytes}`);
  }

  /** A pass over the whole graph took `ms`; `note` says where it ran (`startup`, `reload`). */
  pass(name: string, ms: number, note?: string): void {
    this.run.pass(name, ms);
    this.minute.pass(name, ms);
    if (this.detail) this.line('pass', name, ms, note === undefined ? '' : `,"note":${JSON.stringify(note)}`);
  }

  snapshot(): PerfSnapshot {
    const cpu = process.cpuUsage();
    return {
      since: new Date(this.startedAt).toISOString(),
      detail: this.detail,
      dir: this.dir,
      ops: plain(this.run.ops),
      flush: { ...this.run.flush },
      passes: plain(this.run.passes),
      cpuMs: { user: round(cpu.user / 1000), system: round(cpu.system / 1000) },
      rssMb: Math.round(process.memoryUsage.rss() / 1048576),
    };
  }

  /** Ends the minute: its line goes to the buffer of the summary, and the counters of the minute begin again. Gives the line. */
  closeMinute(): string {
    const end = this.now();
    const cpu = process.cpuUsage(this.cpuMark);
    this.cpuMark = process.cpuUsage();
    const w = this.minute;
    const ops: Record<string, unknown> = {};
    for (const [name, t] of w.ops) ops[name] = { ...brief(t), err: t.errors };
    const passes: Record<string, unknown> = {};
    for (const [name, t] of w.passes) passes[name] = brief(t);
    const line = JSON.stringify({
      t: new Date(end).toISOString(),
      s: round((end - this.minuteBegan) / 1000),
      cpuMs: { user: round(cpu.user / 1000), system: round(cpu.system / 1000) },
      rssMb: Math.round(process.memoryUsage.rss() / 1048576),
      ops,
      flush: { ...brief(w.flush), bytes: w.flush.bytes },
      passes,
    }) + '\n';
    this.summaryBuf.push(line);
    this.minute = new Window();
    this.minuteBegan = end;
    return line;
  }

  /** Writes the lines held in memory. Best-effort: a failure to log never takes the service down, and the lines of a failed write are dropped, not kept to grow. */
  drain(): void {
    const summary = this.summaryBuf.join('');
    const detail = this.detailBuf.join('');
    this.summaryBuf = [];
    this.detailBuf = [];
    if (summary === '' && detail === '') return;
    try {
      if (!existsSync(this.dir)) mkdirSync(this.dir, { recursive: true });
      if (summary !== '') appendFileSync(join(this.dir, PERF_SUMMARY_FILE), summary);
      if (detail !== '') this.writeDetail(detail);
    } catch {
      // best-effort only
    }
  }

  /** The end of the run: the last, partial minute is closed and everything is written. */
  close(): void {
    this.closeMinute();
    this.drain();
  }

  private writeDetail(text: string): void {
    const file = join(this.dir, PERF_DETAIL_FILE);
    if (this.detailBytes < 0) this.detailBytes = existsSync(file) ? statSync(file).size : 0;
    const bytes = Buffer.byteLength(text);
    if (this.detailBytes > 0 && this.detailBytes + bytes > this.detailMax) {
      this.rotate(file);
      this.detailBytes = 0;
    }
    appendFileSync(file, text);
    this.detailBytes += bytes;
  }

  /** `perf.jsonl.<keep-1>` is deleted, each other file moves up one, and the current file becomes `perf.jsonl.1`. */
  private rotate(file: string): void {
    rmSync(`${file}.${this.keepFiles - 1}`, { force: true });
    for (let i = this.keepFiles - 2; i >= 1; i--) if (existsSync(`${file}.${i}`)) renameSync(`${file}.${i}`, `${file}.${i + 1}`);
    if (this.keepFiles > 1) renameSync(file, `${file}.1`);
    else rmSync(file, { force: true });
  }

  /** At the start: drops the lines of the summary older than the days kept. The lines are in the order of time, so the first line says whether there is anything to drop (a file whose first line is recent is not read). */
  trimSummary(): void {
    const file = join(this.dir, PERF_SUMMARY_FILE);
    try {
      if (!existsSync(file)) return;
      const cutoff = this.now() - this.keepDays * 86_400_000;
      const fd = openSync(file, 'r');
      let head: string;
      try {
        const buf = Buffer.alloc(4096);
        head = buf.toString('utf8', 0, readSync(fd, buf, 0, buf.length, 0));
      } finally { closeSync(fd); }
      const first = head.split('\n')[0] ?? '';
      const at = Date.parse((/"t":"([^"]+)"/.exec(first) ?? [])[1] ?? '');
      if (Number.isFinite(at) && at >= cutoff) return;
      const kept = readFileSync(file, 'utf8').split('\n').filter((line) => {
        if (line === '') return false;
        const t = Date.parse((/"t":"([^"]+)"/.exec(line) ?? [])[1] ?? '');
        return !Number.isFinite(t) || t >= cutoff;
      });
      writeFileSync(file, kept.length > 0 ? kept.join('\n') + '\n' : '');
    } catch {
      // best-effort only
    }
  }
}
