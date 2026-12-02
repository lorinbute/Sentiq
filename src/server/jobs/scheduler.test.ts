// FIX-STALLS: the scheduler says which jobs run and since when (the stall line), and writes a run of a minute or more.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../db/database.ts';
import { LONG_RUN_MS, Scheduler } from './scheduler.ts';

/** Just what the scheduler uses of the database (job_state writes are accepted and forgotten). */
const fakeDb = () =>
  ({
    detached: <T>(fn: () => Promise<T>) => fn(),
    tx: <T>(fn: () => Promise<T>) => fn(),
    run: async () => ({ changes: 1 }),
    get: async () => undefined,
    all: async () => [],
  }) as unknown as Db;

describe('the jobs running and the long runs (FIX-STALLS)', () => {
  afterEach(() => vi.useRealTimers());

  it('runningSince names a job while it runs, with its start; a run of a minute or more is written', async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const lines: string[] = [];
    const s = new Scheduler(fakeDb(), { info: (m) => void lines.push(m), warn: (m) => void lines.push(`W ${m}`), error: () => {} }, { host: 'test' });
    let release: () => void = () => {};
    s.add({ name: 'slow', everyMs: 600_000, timeoutMs: 10 * 60_000, run: () => new Promise<void>((r) => (release = r)) });
    s.add({ name: 'quick', everyMs: 600_000, run: async () => {} });
    expect(s.runningSince()).toEqual([]);
    const slow = s.trigger('slow');
    await vi.advanceTimersByTimeAsync(0);
    expect(s.runningSince()).toEqual([{ name: 'slow', since: 1_000_000 }]);
    expect(s.runningJobs()).toEqual(['slow']);
    await vi.advanceTimersByTimeAsync(LONG_RUN_MS + 4000);
    release();
    await slow;
    expect(s.runningSince()).toEqual([]);
    expect(lines).toEqual(['job slow ran 64 s']);
    // A quick run is not written.
    await s.trigger('quick');
    expect(lines).toHaveLength(1);
    await s.stop(0);
  });

  it('a run that fails after a minute is written too (with its failure)', async () => {
    vi.useFakeTimers({ now: 5_000_000 });
    const lines: string[] = [];
    const s = new Scheduler(fakeDb(), { info: (m) => void lines.push(m), warn: (m) => void lines.push(`W ${m}`), error: () => {} }, { host: 'test' });
    s.add({ name: 'bad', everyMs: 600_000, timeoutMs: 70_000, run: () => new Promise<void>(() => {}) });
    const run = s.trigger('bad');
    await vi.advanceTimersByTimeAsync(70_000);
    await run;
    expect(lines).toEqual(['W job bad failed: Timed out after 70000 ms', 'job bad ran 70 s']);
    await s.stop(0);
  });
});
