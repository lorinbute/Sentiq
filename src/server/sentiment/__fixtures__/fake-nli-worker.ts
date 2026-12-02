// FIX-STALLS (tests): a stand-in for nli-worker.ts with the same messages, no model. The mode comes in as cacheDir:
//   ok: ready at once; a text with "hang" is never answered, "boom" fails, "die" ends the thread; otherwise a text
//       with "good" scores 0.8 / 0.1 / 0.1 and anything else 0.1 / 0.7 / 0.2 (good / bad / neutral)
//   fail: the model does not load; crash: the thread throws before anything; slow: ready after 300 ms
import { parentPort, workerData } from 'node:worker_threads';

const port = parentPort!;
const mode = (workerData as { cacheDir: string }).cacheDir;
const labels = ['good news for crypto and stock prices', 'bad news for crypto and stock prices', 'neutral news'];

if (mode === 'crash') throw new Error('boom at start');
port.on('message', (m: { t: string; id: number; text: string }) => {
  if (m.t !== 'score') return;
  if (m.text.includes('hang')) return;
  if (m.text.includes('boom')) return port.postMessage({ t: 'scoreFailed', id: m.id, error: 'bad input' });
  if (m.text.includes('die')) process.exit(3);
  const scores = m.text.includes('good') ? [0.8, 0.1, 0.1] : [0.1, 0.7, 0.2];
  // In another order than the labels: the client must match by label.
  port.postMessage({ t: 'scored', id: m.id, labels: [labels[2], labels[0], labels[1]], scores: [scores[2], scores[0], scores[1]] });
});
if (mode === 'fail') port.postMessage({ t: 'failed', error: 'no model files' });
else if (mode === 'slow') setTimeout(() => port.postMessage({ t: 'ready' }), 300);
else if (mode === 'ok') {
  port.postMessage({ t: 'progress', pct: 50 });
  port.postMessage({ t: 'ready' });
}
