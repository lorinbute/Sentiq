// FIX-DBSTUCK: a blocked process is written in the log with the jobs that were running; a short delay is not.
// FIX-STALLS: the line says how long each job had run, what the process did during the block and its memory; a memory
// line comes every 10 minutes.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { memoryText, processCounters, processMemory, watchEventLoop, type Counters, type Memory, type RunningJob } from './loop-watch.ts';

const mem: Memory = { rssMb: 980.4, heapUsedMb: 610, heapLimitMb: 1450, externalMb: 210, totalMb: 1750, freeMb: 120 };
const MEM = 'memory: rss 980 MB, heap 610 of 1450 MB, external 210 MB; free 120 of 1750 MB';

function setup(opts: { memoryEveryMs?: number; settleMs?: number } = {}) {
  vi.useFakeTimers();
  const s = { t: 100_000, perf: 0, c: { cpuMs: 0, majorFaults: 0, preempted: 0 } as Counters, gcMs: 0, slowest: 0 };
  const lines: string[] = [];
  let jobs: RunningJob[] = [];
  const gcCalls: [number, number][] = [];
  const stop = watchEventLoop({ warn: (m) => void lines.push(`W ${m}`), info: (m) => void lines.push(`I ${m}`) }, () => jobs, {
    tickMs: 1000,
    minMs: 5000,
    memoryEveryMs: opts.memoryEveryMs ?? 0,
    settleMs: opts.settleMs ?? 0,
    now: () => s.t,
    perfNow: () => s.perf,
    counters: () => ({ ...s.c }),
    memory: () => mem,
    gcMsBetween: (a, b) => {
      gcCalls.push([a, b]);
      return s.gcMs;
    },
    slowestLogWrite: () => {
      const v = s.slowest;
      s.slowest = 0;
      return v;
    },
  });
  /** Time passes by `ms` (the clocks and the counters given), then one tick runs. */
  const pass = (ms: number, add: Partial<Counters> = {}) => {
    s.t += ms;
    s.perf += ms;
    s.c = { cpuMs: s.c.cpuMs + (add.cpuMs ?? 0), majorFaults: s.c.majorFaults + (add.majorFaults ?? 0), preempted: s.c.preempted + (add.preempted ?? 0) };
    vi.advanceTimersByTime(1000);
  };
  return { s, lines, stop, pass, gcCalls, setJobs: (j: RunningJob[]) => void (jobs = j) };
}

describe('the event loop watch (FIX-DBSTUCK, FIX-STALLS)', () => {
  afterEach(() => vi.useRealTimers());

  it('writes a block of 5 s or more, with each job and how long it had run; nothing under it', () => {
    const w = setup();
    w.setJobs([{ name: 'news.fetch', since: w.s.t - 3000 }]);
    // A normal second, then one 4 s late: nothing.
    w.pass(1000);
    w.pass(5000);
    expect(w.lines).toEqual([]);
    // 12 s late; a job started meanwhile: both named, with their time up to the end of the block.
    const newsSince = w.s.t - 6000 - 1000 - 5000 + 0;
    w.setJobs([
      { name: 'news.fetch', since: newsSince },
      { name: 'sentiment.score', since: w.s.t + 4000 },
    ]);
    w.s.slowest = 2.6;
    w.pass(13_000, { cpuMs: 1200, majorFaults: 4800, preempted: 310 });
    w.s.gcMs = 0;
    expect(w.lines).toHaveLength(1);
    expect(w.lines[0]).toBe(
      `W event loop: blocked 12 s (jobs running: news.fetch 25 s, sentiment.score 9.0 s) | process CPU 1.2 s of 13 s, GC 0.0 s, pages read back from disk 4800, CPU taken away 310 times | ${MEM} | slowest log write 3 ms`,
    );
    // The jobs of before the block are still named when they ended during it.
    w.setJobs([]);
    w.pass(7000, { cpuMs: 6900 });
    expect(w.lines[1]).toMatch(/^W event loop: blocked 6 s \(jobs running: news\.fetch 32 s, sentiment\.score 16 s\) \| process CPU 6\.9 s of 7\.0 s/);
    w.pass(7000);
    expect(w.lines[2]).toMatch(/^W event loop: blocked 6 s \(jobs running: none\) \| process CPU 0\.0 s of 7\.0 s/);
    w.stop();
    w.pass(60_000);
    expect(w.lines).toHaveLength(3);
  });

  it('the GC counted is the block\'s, read a moment after it (its entries arrive late)', () => {
    const w = setup({ settleMs: 250 });
    w.pass(1000);
    const from = w.s.perf;
    w.s.gcMs = 9_400;
    w.pass(11_000, { cpuMs: 10_500 });
    expect(w.lines).toEqual([]);
    vi.advanceTimersByTime(250);
    expect(w.lines[0]).toMatch(/blocked 10 s .* process CPU 11 s of 11 s, GC 9\.4 s,/);
    expect(w.gcCalls.at(-1)).toEqual([from, from + 11_000]);
  });

  it('a memory line every 10 minutes, with the CPU and GC of the span', () => {
    const w = setup({ memoryEveryMs: 600_000 });
    for (let i = 0; i < 599; i++) w.pass(1000, { cpuMs: 120 });
    expect(w.lines).toEqual([]);
    w.s.gcMs = 3200;
    w.pass(1000, { cpuMs: 120, majorFaults: 7 });
    expect(w.lines).toEqual([`I ${MEM} | last 10 min: process CPU 72 s (12%), GC 3.2 s, pages read back from disk 7`]);
    for (let i = 0; i < 600; i++) w.pass(1000);
    expect(w.lines).toHaveLength(2);
    expect(w.lines[1]).toMatch(/last 10 min: process CPU 0\.0 s \(0%\)/);
    w.stop();
  });

  it('a stop clears a line still waiting', () => {
    const w = setup({ settleMs: 250 });
    w.pass(9000);
    w.stop();
    vi.advanceTimersByTime(1000);
    expect(w.lines).toEqual([]);
  });

  it('reads the real process: counters that grow, memory within the machine', () => {
    const a = processCounters();
    let x = 0;
    for (let i = 0; i < 3e6; i++) x += Math.sqrt(i);
    const b = processCounters();
    expect(x).toBeGreaterThan(0);
    expect(b.cpuMs).toBeGreaterThan(a.cpuMs);
    const m = processMemory();
    expect(m.rssMb).toBeGreaterThan(10);
    expect(m.heapLimitMb).toBeGreaterThan(m.heapUsedMb);
    expect(m.freeMb).toBeLessThanOrEqual(m.totalMb);
    expect(memoryText(m)).toMatch(/^memory: rss \d+ MB, heap \d+ of \d+ MB, external \d+ MB; free \d+ of \d+ MB$/);
  });
});
