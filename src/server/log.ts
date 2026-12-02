// Minimal logger: console + rotating-by-day file in data/logs, with secret redaction.
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

export interface Logger {
  info(msg: string): void;
  warn(msg: string): void;
  error(msg: string): void;
}

const SECRET_RE = /("?(?:apiKey|api_key|secret|password|pwd|passphrase|claudeKey|x-api-key)"?\s*[:=]\s*)"?[^",\s}]+"?/gi;

export function redact(msg: string): string {
  return msg.replace(SECRET_RE, '$1"[redacted]"');
}

/** FIX-STALLS: the slowest write to the log file since the last call (ms); the next call starts over. */
let slowestWriteMs = 0;
export function takeSlowestLogWrite(): number {
  const ms = slowestWriteMs;
  slowestWriteMs = 0;
  return ms;
}

export function createLogger(dir: string | null, quiet = false): Logger {
  if (dir) mkdirSync(dir, { recursive: true });
  const write = (level: string, msg: string) => {
    const line = `${new Date().toISOString()} ${level} ${redact(msg)}`;
    if (!quiet) (level === 'ERROR' ? console.error : console.log)(line);
    if (dir) {
      // On Azure the log is on the shared /home disk: a slow write holds the whole process, so its time is kept.
      const t0 = performance.now();
      try {
        appendFileSync(path.join(dir, `sentiq-${line.slice(0, 10)}.log`), line + '\n');
      } catch {
        // logging must never crash the app
      }
      slowestWriteMs = Math.max(slowestWriteMs, performance.now() - t0);
    }
  };
  return {
    info: (m) => write('INFO', m),
    warn: (m) => write('WARN', m),
    error: (m) => write('ERROR', m),
  };
}

export const silentLogger: Logger = { info() {}, warn() {}, error() {} };
