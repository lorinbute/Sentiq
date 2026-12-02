// FIX-STALLS: the NLI model runs here, in a worker thread, off the server's own thread (TD §6.2). It loads at start,
// with ONNX on one CPU thread (the plan's single core is shared with the server), and answers the requests in order.
// Protocol (structured messages):
//   from the server: { t: 'score', id, text, labels, template }
//   to the server:   { t: 'progress', pct } | { t: 'ready' } | { t: 'failed', error } | { t: 'scored', id, labels, scores }
//                    | { t: 'scoreFailed', id, error }
import { parentPort, workerData } from 'node:worker_threads';

interface Init {
  cacheDir: string;
  model: string;
  dtype: string;
}
type ZeroShot = (text: string, labels: string[], opts: { hypothesis_template: string }) => Promise<{ labels: string[]; scores: number[] }>;

const port = parentPort;
if (!port) throw new Error('nli-worker runs only as a worker thread');
const init = workerData as Init;

let pipe: ZeroShot | null = null;
/** One inference at a time, in the order asked. */
let chain: Promise<unknown> = Promise.resolve();

async function load(): Promise<void> {
  try {
    const tf = await import('@huggingface/transformers');
    tf.env.cacheDir = init.cacheDir;
    tf.env.allowLocalModels = false;
    const files = new Map<string, { loaded: number; total: number }>();
    let lastPct = -1;
    const p = await tf.pipeline('zero-shot-classification', init.model, {
      dtype: init.dtype as 'q8',
      session_options: { intraOpNumThreads: 1, interOpNumThreads: 1 },
      progress_callback: (ev: { status?: string; file?: string; loaded?: number; total?: number }) => {
        if (ev.status !== 'progress' || !ev.file || !ev.total) return;
        files.set(ev.file, { loaded: ev.loaded ?? 0, total: ev.total });
        let loaded = 0;
        let total = 0;
        for (const f of files.values()) {
          loaded += f.loaded;
          total += f.total;
        }
        const pct = total > 0 ? Math.round((loaded / total) * 100) : 0;
        if (pct !== lastPct) {
          lastPct = pct;
          port!.postMessage({ t: 'progress', pct });
        }
      },
    } as never);
    pipe = p as unknown as ZeroShot;
    port!.postMessage({ t: 'ready' });
  } catch (err) {
    port!.postMessage({ t: 'failed', error: (err as Error).message.slice(0, 300) });
  }
}

port.on('message', (m: { t: string; id: number; text: string; labels: string[]; template: string }) => {
  if (m.t !== 'score') return;
  chain = chain.then(async () => {
    if (!pipe) return port!.postMessage({ t: 'scoreFailed', id: m.id, error: 'model not loaded' });
    try {
      const out = await pipe(m.text, m.labels, { hypothesis_template: m.template });
      port!.postMessage({ t: 'scored', id: m.id, labels: out.labels, scores: out.scores });
    } catch (err) {
      port!.postMessage({ t: 'scoreFailed', id: m.id, error: (err as Error).message.slice(0, 300) });
    }
  });
});

void load();
