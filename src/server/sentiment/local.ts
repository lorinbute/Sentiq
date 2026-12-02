// Local engine: zero-shot NLI (deberta-v3-small, ONNX q8) + domain rules (TD §6.2, research §3).
import { Worker } from 'node:worker_threads';
import type { Logger } from '../log.ts';
import { combine, labelFor, type ScoredItem, type SentimentEngine, type SentimentInput } from './engine.ts';
import { applyRules } from './rules.ts';

export const NLI_MODEL = 'Xenova/nli-deberta-v3-small';
export const NLI_LABELS = ['good news for crypto and stock prices', 'bad news for crypto and stock prices', 'neutral news'] as const;
export const NLI_TEMPLATE = 'This is {}.';
const RETRY_MS = 30 * 60_000;
/** FIX-STALLS: a title is scored in tens of ms; a minute without an answer means the model's thread is stuck. */
export const SCORE_TIMEOUT_MS = 60_000;

export type ModelState = 'idle' | 'loading' | 'ready' | 'failed';

export interface ModelStatus {
  state: ModelState;
  progress: number | null;
  error: string | null;
  model: string;
}

export interface NliScorer {
  status(): ModelStatus;
  /** Starts loading in the background (idempotent). */
  warmUp(): void;
  /** P(good) − P(bad), or null when the model is not available. */
  score(text: string): Promise<number | null>;
  onReady(cb: () => void): void;
}

export interface TransformersNliOptions {
  /** The worker's script (tests: a stand-in). */
  workerUrl?: URL;
  /** A score not answered in this long stops the worker (the model is retried after RETRY_MS). */
  scoreTimeoutMs?: number;
  retryMs?: number;
}

type FromWorker =
  | { t: 'progress'; pct: number }
  | { t: 'ready' }
  | { t: 'failed'; error: string }
  | { t: 'scored'; id: number; labels: string[]; scores: number[] }
  | { t: 'scoreFailed'; id: number; error: string };

/**
 * FIX-STALLS: the transformers.js pipeline runs in a worker thread (nli-worker.ts), loaded on first need; score()
 * never throws and never waits for the model to load (null until it is ready, so the rules score alone).
 */
export class TransformersNli implements NliScorer {
  private state: ModelState = 'idle';
  private progress: number | null = null;
  private error: string | null = null;
  private failedAt = 0;
  private worker: Worker | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (v: number | null) => void; timer: NodeJS.Timeout }>();
  private readonly readyCallbacks: (() => void)[] = [];
  private readonly cacheDir: string;
  private readonly log: Logger;
  private readonly workerUrl: URL;
  private readonly scoreTimeoutMs: number;
  private readonly retryMs: number;

  constructor(cacheDir: string, log: Logger, opts: TransformersNliOptions = {}) {
    this.cacheDir = cacheDir;
    this.log = log;
    this.workerUrl = opts.workerUrl ?? new URL('./nli-worker.ts', import.meta.url);
    this.scoreTimeoutMs = opts.scoreTimeoutMs ?? SCORE_TIMEOUT_MS;
    this.retryMs = opts.retryMs ?? RETRY_MS;
  }

  status(): ModelStatus {
    return { state: this.state, progress: this.progress, error: this.error, model: NLI_MODEL };
  }

  onReady(cb: () => void): void {
    this.readyCallbacks.push(cb);
  }

  warmUp(): void {
    if (this.worker) return;
    if (this.state === 'failed' && Date.now() - this.failedAt < this.retryMs) return;
    this.state = 'loading';
    this.progress = 0;
    let worker: Worker;
    try {
      worker = new Worker(this.workerUrl, { workerData: { cacheDir: this.cacheDir, model: NLI_MODEL, dtype: 'q8' } });
    } catch (err) {
      this.fail(`the model's thread could not start: ${(err as Error).message}`);
      return;
    }
    // The thread never keeps the server alive (a shutdown ends it with the process).
    worker.unref();
    this.worker = worker;
    worker.on('message', (m: FromWorker) => this.onMessage(worker, m));
    worker.on('error', (err: unknown) => {
      if (this.worker === worker) this.fail(`the model's thread stopped: ${err instanceof Error ? err.message : String(err)}`);
    });
    worker.on('exit', (code) => {
      if (this.worker === worker) this.fail(`the model's thread ended (code ${code})`);
    });
  }

  private onMessage(worker: Worker, m: FromWorker): void {
    if (this.worker !== worker) return;
    if (m.t === 'progress') this.progress = m.pct;
    else if (m.t === 'ready') {
      this.state = 'ready';
      this.progress = 100;
      this.error = null;
      this.log.info(`sentiment model ${NLI_MODEL} ready (own thread)`);
      for (const cb of this.readyCallbacks) {
        try {
          cb();
        } catch {
          // ignore listener errors
        }
      }
    } else if (m.t === 'failed') this.fail(`sentiment model failed to load: ${m.error}`);
    else if (m.t === 'scored' || m.t === 'scoreFailed') {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.t === 'scoreFailed') {
        this.log.warn(`NLI inference failed: ${m.error}`);
        p.resolve(null);
        return;
      }
      const pr = (label: string) => m.scores[m.labels.indexOf(label)] ?? 0;
      p.resolve(pr(NLI_LABELS[0]) - pr(NLI_LABELS[1]));
    }
  }

  /** The model is out until RETRY_MS: the thread ends, the scores waiting get null (the rules score alone). */
  private fail(message: string): void {
    const worker = this.worker;
    this.worker = null;
    this.state = 'failed';
    this.failedAt = Date.now();
    this.progress = null;
    this.error = message.slice(0, 300);
    this.log.warn(message);
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.resolve(null);
    }
    this.pending.clear();
    if (worker) void worker.terminate().catch(() => undefined);
  }

  async score(text: string): Promise<number | null> {
    // Never wait for a (170 MB) download here: start it and let the caller fall back to the rules.
    if (this.state !== 'ready' || !this.worker) {
      this.warmUp();
      return null;
    }
    const worker = this.worker;
    const id = this.nextId++;
    return new Promise<number | null>((resolve) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.fail(`NLI inference took over ${Math.round(this.scoreTimeoutMs / 1000)} s: the model's thread is stopped`);
      }, this.scoreTimeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, timer });
      worker.postMessage({ t: 'score', id, text, labels: [...NLI_LABELS], template: NLI_TEMPLATE });
    });
  }

  /** Ends the thread (tests; a shutdown ends it with the process). */
  async close(): Promise<void> {
    const worker = this.worker;
    this.worker = null;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.resolve(null);
    }
    this.pending.clear();
    if (worker) await worker.terminate().catch(() => undefined);
  }
}

export class LocalEngine implements SentimentEngine {
  readonly id = 'local';
  private readonly nli: NliScorer;

  constructor(nli: NliScorer) {
    this.nli = nli;
  }

  async score(items: SentimentInput[], signal?: AbortSignal): Promise<ScoredItem[]> {
    const out: ScoredItem[] = [];
    for (const it of items) {
      if (signal?.aborted) break;
      const rules = applyRules(it.title);
      const model = await this.nli.score(it.title);
      const score = combine(model, rules.score, rules.hits.length);
      out.push({
        id: it.id,
        score,
        label: labelFor(score),
        engine: model === null ? 'rules' : 'local',
        meta: {
          model: model === null ? null : Math.round(model * 1000) / 1000,
          rules: rules.hits.map((h) => ({ id: h.id, score: h.score, text: h.text, negated: h.negated })),
        },
      });
    }
    return out;
  }
}
