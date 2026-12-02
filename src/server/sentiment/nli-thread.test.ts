// FIX-STALLS: the NLI model in its own thread. score() never throws and never waits for the model; a failed, crashed or
// stuck thread puts the model out (null scores: the rules score alone) until the retry pause; scores keep their order.
import { afterEach, describe, expect, it } from 'vitest';
import { TransformersNli } from './local.ts';

const fake = new URL('./__fixtures__/fake-nli-worker.ts', import.meta.url);
const logs: string[] = [];
const log = { info: (m: string) => void logs.push(`I ${m}`), warn: (m: string) => void logs.push(`W ${m}`), error: (m: string) => void logs.push(`E ${m}`) };
const open: TransformersNli[] = [];
const make = (mode: string, opts: { scoreTimeoutMs?: number; retryMs?: number } = {}) => {
  const n = new TransformersNli(mode, log, { workerUrl: fake, ...opts });
  open.push(n);
  return n;
};
const until = async (cond: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
};

afterEach(async () => {
  await Promise.all(open.splice(0).map((n) => n.close()));
  logs.length = 0;
});

describe('the NLI model in its own thread (FIX-STALLS)', () => {
  it('before it is ready: null at once and the thread starts; then P(good) − P(bad), matched by label', async () => {
    const n = make('ok');
    const readies: number[] = [];
    n.onReady(() => readies.push(1));
    expect(n.status().state).toBe('idle');
    expect(await n.score('good news')).toBeNull();
    expect(n.status().state).toBe('loading');
    await until(() => n.status().state === 'ready');
    expect(n.status()).toMatchObject({ state: 'ready', progress: 100, error: null });
    expect(readies).toEqual([1]);
    expect(await n.score('good news')).toBeCloseTo(0.7, 10);
    expect(await n.score('a crash')).toBeCloseTo(-0.6, 10);
    expect(logs.some((l) => l.includes('ready (own thread)'))).toBe(true);
  });

  it('many scores at once each get their own answer', async () => {
    const n = make('ok');
    n.warmUp();
    await until(() => n.status().state === 'ready');
    const texts = Array.from({ length: 40 }, (_, i) => (i % 2 ? `good ${i}` : `bad ${i}`));
    const out = await Promise.all(texts.map((t) => n.score(t)));
    out.forEach((v, i) => expect(v).toBeCloseTo(i % 2 ? 0.7 : -0.6, 10));
  });

  it('warmUp twice starts one thread; scores while loading are null', async () => {
    const n = make('slow');
    n.warmUp();
    n.warmUp();
    expect(await n.score('good')).toBeNull();
    await until(() => n.status().state === 'ready');
    expect(await n.score('good')).toBeCloseTo(0.7, 10);
  });

  it('an inference error: null for that text, the model stays', async () => {
    const n = make('ok');
    n.warmUp();
    await until(() => n.status().state === 'ready');
    expect(await n.score('boom')).toBeNull();
    expect(n.status().state).toBe('ready');
    expect(logs).toContain('W NLI inference failed: bad input');
    expect(await n.score('good')).toBeCloseTo(0.7, 10);
  });

  it('a model that does not load: failed, with the reason; no new thread before the pause', async () => {
    const n = make('fail', { retryMs: 60_000 });
    n.warmUp();
    await until(() => n.status().state === 'failed');
    expect(n.status().error).toBe('sentiment model failed to load: no model files');
    expect(await n.score('good')).toBeNull();
    expect(n.status().state).toBe('failed');
  });

  it('a thread that throws at start: failed; after the pause it is tried again', async () => {
    const n = make('crash', { retryMs: 50 });
    n.warmUp();
    await until(() => n.status().state === 'failed');
    expect(n.status().error).toMatch(/thread (stopped|ended)/);
    await new Promise((r) => setTimeout(r, 80));
    n.warmUp();
    expect(n.status().state).toBe('loading');
    await until(() => n.status().state === 'failed');
  });

  it('a thread that ends mid-score: that score and the ones waiting get null, the model is out', async () => {
    const n = make('ok');
    n.warmUp();
    await until(() => n.status().state === 'ready');
    const waiting = n.score('hang');
    const dying = n.score('die');
    expect(await dying).toBeNull();
    expect(await waiting).toBeNull();
    expect(n.status().state).toBe('failed');
    expect(n.status().error).toMatch(/thread ended \(code 3\)/);
  });

  it('a score not answered in time: null, the thread is stopped and the model is out until the pause', async () => {
    const n = make('ok', { scoreTimeoutMs: 150, retryMs: 60_000 });
    n.warmUp();
    await until(() => n.status().state === 'ready');
    const t0 = Date.now();
    expect(await n.score('hang')).toBeNull();
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(n.status().state).toBe('failed');
    expect(n.status().error).toMatch(/took over 0 s|took over/);
    expect(await n.score('good')).toBeNull();
  });
});
