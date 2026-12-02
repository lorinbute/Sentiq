// FIX-DBSTUCK: the Node process blocked (a long computation, a frozen moment) holds every timer and every unread result,
// and with them the database's write lock: when it could run nothing for a while, the log says how long and which jobs
// were running, so the next stall shows its cause.
// FIX-STALLS: the line also says what the process did meanwhile (its CPU, the part of it spent collecting garbage, the
// pages it had to read back from disk, how often the system took the CPU away), its memory and the machine's, and the
// slowest log write; every 10 minutes a memory line shows the trend between stalls.
import { freemem, totalmem } from 'node:os';
import { PerformanceObserver, performance } from 'node:perf_hooks';
import { getHeapStatistics } from 'node:v8';
import type { Logger } from './log.ts';

/** A job running now and since when (ms). */
export interface RunningJob {
  name: string;
  since: number;
}

/** The process's cumulative counters (since it started). */
export interface Counters {
  /** CPU used by the process, all its threads (ms). */
  cpuMs: number;
  /** Pages the process had to read back from disk. */
  majorFaults: number;
  /** Times the system took the CPU away from the process. */
  preempted: number;
}

/** The process's memory and what is still free for it (MB). */
export interface Memory {
  rssMb: number;
  heapUsedMb: number;
  heapLimitMb: number;
  externalMb: number;
  /** The container's limit when it has one, else the machine's memory. */
  totalMb: number;
  freeMb: number;
}

export interface LoopWatchOptions {
  /** How often it looks. */
  tickMs?: number;
  /** A delay from this long is written. */
  minMs?: number;
  /** How often the memory line is written (0: never). */
  memoryEveryMs?: number;
  /** The wait before a stall's line, so the garbage collections of the stall are counted. */
  settleMs?: number;
  now?: () => number;
  counters?: () => Counters;
  memory?: () => Memory;
  /** Time spent collecting garbage between two `performance.now()` moments (ms). */
  gcMsBetween?: (from: number, to: number) => number;
  perfNow?: () => number;
  /** The slowest log write since the last call (ms); it starts over. */
  slowestLogWrite?: () => number;
}

const MB = 1024 * 1024;

export function processCounters(): Counters {
  const u = process.resourceUsage();
  return { cpuMs: (u.userCPUTime + u.systemCPUTime) / 1000, majorFaults: u.majorPageFault, preempted: u.involuntaryContextSwitches };
}

export function processMemory(): Memory {
  const m = process.memoryUsage();
  const machine = totalmem();
  const limit = process.constrainedMemory?.() ?? 0;
  const total = limit > 0 && limit < machine ? limit : machine;
  const free = typeof process.availableMemory === 'function' ? process.availableMemory() : freemem();
  return { rssMb: m.rss / MB, heapUsedMb: m.heapUsed / MB, heapLimitMb: getHeapStatistics().heap_size_limit / MB, externalMb: m.external / MB, totalMb: total / MB, freeMb: Math.min(free, total) / MB };
}

/** Garbage collections seen by a PerformanceObserver, kept for the last 15 minutes. */
function gcTracker(): { between: (from: number, to: number) => number; stop: () => void } {
  const entries: { start: number; end: number }[] = [];
  let obs: PerformanceObserver | null = null;
  try {
    obs = new PerformanceObserver((list) => {
      for (const e of list.getEntries()) entries.push({ start: e.startTime, end: e.startTime + e.duration });
      const keepFrom = performance.now() - 15 * 60_000;
      let drop = 0;
      while (drop < entries.length && entries[drop]!.end < keepFrom) drop++;
      if (drop) entries.splice(0, drop);
      if (entries.length > 50_000) entries.splice(0, entries.length - 50_000);
    });
    obs.observe({ entryTypes: ['gc'] });
  } catch {
    obs = null;
  }
  return {
    between: (from, to) => {
      let ms = 0;
      for (const e of entries) {
        const a = Math.max(from, e.start);
        const b = Math.min(to, e.end);
        if (b > a) ms += b - a;
      }
      return ms;
    },
    stop: () => obs?.disconnect(),
  };
}

const r = (x: number) => Math.round(x);
/** Seconds: one decimal under 10 s. */
const sec = (ms: number) => (ms >= 9950 ? String(r(ms / 1000)) : (Math.round(ms / 100) / 10).toFixed(1));
export const memoryText = (m: Memory) => `memory: rss ${r(m.rssMb)} MB, heap ${r(m.heapUsedMb)} of ${r(m.heapLimitMb)} MB, external ${r(m.externalMb)} MB; free ${r(m.freeMb)} of ${r(m.totalMb)} MB`;

/** Starts the watch; returns its stop. */
export function watchEventLoop(log: Pick<Logger, 'warn' | 'info'>, running: () => RunningJob[], opts: LoopWatchOptions = {}): () => void {
  const tickMs = opts.tickMs ?? 1000;
  const minMs = opts.minMs ?? 5000;
  const memoryEveryMs = opts.memoryEveryMs ?? 10 * 60_000;
  const settleMs = opts.settleMs ?? 250;
  const now = opts.now ?? Date.now;
  const counters = opts.counters ?? processCounters;
  const memory = opts.memory ?? processMemory;
  const perfNow = opts.perfNow ?? (() => performance.now());
  const gc = opts.gcMsBetween ? null : gcTracker();
  const gcMsBetween = opts.gcMsBetween ?? gc!.between;
  const slowestLogWrite = opts.slowestLogWrite ?? (() => 0);
  let last = now();
  let lastPerf = perfNow();
  let lastCounters = counters();
  // The jobs of the moment before the block: those the block held (one ending during it is still named).
  let before = running();
  let memAt = last;
  let memPerf = lastPerf;
  let memCounters = lastCounters;
  const pending = new Set<NodeJS.Timeout>();
  const later = (fn: () => void) => {
    if (settleMs <= 0) return fn();
    const h = setTimeout(() => {
      pending.delete(h);
      fn();
    }, settleMs);
    h.unref?.();
    pending.add(h);
  };
  const timer = setInterval(() => {
    const t = now();
    const p = perfNow();
    const c = counters();
    const late = t - last - tickMs;
    if (late >= minMs) {
      const since = new Map<string, number>();
      for (const j of [...before, ...running()]) since.set(j.name, Math.min(since.get(j.name) ?? Infinity, j.since));
      const jobs = [...since.entries()].map(([name, s]) => `${name} ${sec(t - s)} s`);
      const c0 = lastCounters;
      const from = lastPerf;
      const blockedMs = t - last;
      const mem = memory();
      // The stall's garbage collections are reported a moment later (their entries arrive after the block).
      later(() =>
        log.warn(
          `event loop: blocked ${Math.round(late / 1000)} s (jobs running: ${jobs.length ? jobs.join(', ') : 'none'})` +
            ` | process CPU ${sec(c.cpuMs - c0.cpuMs)} s of ${sec(blockedMs)} s, GC ${sec(gcMsBetween(from, p))} s, pages read back from disk ${c.majorFaults - c0.majorFaults}, CPU taken away ${c.preempted - c0.preempted} times` +
            ` | ${memoryText(mem)} | slowest log write ${r(slowestLogWrite())} ms`,
        ),
      );
    } else if (memoryEveryMs > 0 && t - memAt >= memoryEveryMs) {
      const span = t - memAt;
      const cpu = c.cpuMs - memCounters.cpuMs;
      const faults = c.majorFaults - memCounters.majorFaults;
      const from = memPerf;
      const mem = memory();
      later(() => log.info(`${memoryText(mem)} | last ${r(span / 60_000)} min: process CPU ${sec(cpu)} s (${r((cpu / span) * 100)}%), GC ${sec(gcMsBetween(from, p))} s, pages read back from disk ${faults}`));
      memAt = t;
      memPerf = p;
      memCounters = c;
    }
    last = t;
    lastPerf = p;
    lastCounters = c;
    before = running();
  }, tickMs);
  timer.unref?.();
  return () => {
    clearInterval(timer);
    for (const h of pending) clearTimeout(h);
    pending.clear();
    gc?.stop();
  };
}
