// FD-YAHOOLIVE (2 Dec 2026, the user: „implementează yahoo cu actualizare la secundă”): Yahoo Finance's public price
// stream (no key, unofficial: as CNBC, it may change without notice), one WebSocket for every share watched. Measured on
// 2 Dec 2026: about one message a second for each share (CRWV: 26 in 25 s, 19 prices apart; four shares: 113 in 20 s), each
// with the last price, its time and the day's volume, the whole market's (ANT 122.5 mil. against Nasdaq's 121.96 mil.
// minutes before). CNBC's quote, by comparison, changes every 4–12 s.
//
// From it, the minutes CNBC has not published yet (it publishes one 9–39 s after it ends, FD-CNBCBARS): the price's
// open, high, low and close in each minute, and its volume from the day's volume between two messages (in the regular
// session only: outside it, Yahoo's day volume is the session's).
import type { Candle } from '../../shared/indicator/slingshot.ts';

const STREAM_URL = 'wss://streamer.finance.yahoo.com/?version=2';
/** A share no chart has asked for in this long is let go (and the socket with the last one). */
export const YAHOO_IDLE_MS = 2 * 60_000;
/** No message at all in this long while shares are watched: the socket is made again. */
const SILENT_MS = 90_000;
/** Minutes kept per share (the chart needs the few CNBC has not published). */
const KEEP_MINUTES = 30;
const BACKOFF_MS = [1_000, 2_000, 5_000, 10_000, 30_000];

/** Yahoo's `MarketHoursType`. */
const SESSIONS = ['pre', 'regular', 'post', 'post'] as const;
export type YahooSession = (typeof SESSIONS)[number];

export interface YahooTick {
  symbol: string;
  price: number;
  /** The trade's time, UTC ms. */
  time: number;
  dayVolume: number | null;
  session: YahooSession | null;
}

/** The part of a WebSocket the stream uses (the global one; a fake in the tests). */
export interface SocketLike {
  readyState: number;
  send(data: string): void;
  close(): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

function varint(b: Uint8Array, i: number): [bigint, number] {
  let r = 0n;
  let s = 0n;
  for (;;) {
    if (i >= b.length) throw new Error('truncated');
    const x = b[i++] as number;
    r |= BigInt(x & 127) << s;
    s += 7n;
    if (!(x & 128)) return [r, i];
  }
}
const zigzag = (v: bigint): bigint => (v >> 1n) ^ -(v & 1n);

/**
 * One message of the stream (`{"type":"pricing","message":"<base64 protobuf>"}`): Yahoo's `PricingData` fields 1 (id),
 * 2 (price, float), 3 (time, sint64 ms), 7 (market hours: 0 pre, 1 regular, 2 post, 3 extended), 9 (day volume,
 * sint64). Anything else, or a message without an id and a price: null.
 */
export function decodeYahoo(raw: unknown): YahooTick | null {
  let b64: unknown;
  try {
    b64 = typeof raw === 'string' ? (JSON.parse(raw) as { message?: unknown }).message : null;
  } catch {
    return null;
  }
  if (typeof b64 !== 'string' || !b64) return null;
  const buf = Buffer.from(b64, 'base64');
  const out: { symbol?: string; price?: number; time?: number; dayVolume?: number; hours?: number } = {};
  try {
    let i = 0;
    while (i < buf.length) {
      let key: bigint;
      [key, i] = varint(buf, i);
      const field = Number(key >> 3n);
      const wire = Number(key & 7n);
      if (wire === 0) {
        let v: bigint;
        [v, i] = varint(buf, i);
        if (field === 3) out.time = Number(zigzag(v));
        else if (field === 9) out.dayVolume = Number(zigzag(v));
        else if (field === 7) out.hours = Number(v);
      } else if (wire === 5) {
        if (i + 4 > buf.length) return null;
        if (field === 2) out.price = buf.readFloatLE(i);
        i += 4;
      } else if (wire === 1) {
        i += 8;
      } else if (wire === 2) {
        let n: bigint;
        [n, i] = varint(buf, i);
        const end = i + Number(n);
        if (end > buf.length) return null;
        if (field === 1) out.symbol = buf.subarray(i, end).toString('utf8');
        i = end;
      } else return null;
    }
  } catch {
    return null;
  }
  if (!out.symbol || out.price === undefined || !(out.price > 0) || !Number.isFinite(out.price)) return null;
  return {
    symbol: out.symbol.toUpperCase(),
    // A float on the wire (351.245 comes as 351.2449951…): four decimals.
    price: Math.round(out.price * 10_000) / 10_000,
    time: out.time !== undefined && out.time > 0 ? out.time : 0,
    dayVolume: out.dayVolume !== undefined && out.dayVolume >= 0 ? out.dayVolume : null,
    session: out.hours !== undefined ? (SESSIONS[out.hours] ?? null) : null,
  };
}

interface Held {
  askedAt: number;
  /** The minutes from the messages, oldest first. */
  minutes: Candle[];
  lastVolume: number | null;
  lastAt: number;
}

/**
 * FD-YAHOOLIVE: a chart's minutes after CNBC's last bar from both live sources, oldest first: CNBC's price read every
 * 4,5 s (`fromPrice`) and the stream's. Both on a minute: its open the price's (it may have been read before the stream's
 * first message), high and low of both, close and volume the stream's (every second, the trades'). One alone: its own.
 */
export function withStreamed(fromPrice: readonly Candle[], streamed: readonly Candle[]): Candle[] {
  const byT = new Map(fromPrice.map((m) => [m.t, { ...m }]));
  for (const y of streamed) {
    const p = byT.get(y.t);
    byT.set(y.t, p ? { t: y.t, o: p.o, h: Math.max(p.h, y.h), l: Math.min(p.l, y.l), c: y.c, v: y.v } : { ...y });
  }
  return [...byT.values()].sort((a, b) => a.t - b.t);
}

/**
 * The stream for the server: `want(symbol)` keeps a share in it (a chart's read), `minutes(symbol, after)` gives the
 * minutes built after a time. Off for a share nobody asked for in `YAHOO_IDLE_MS`; the socket closed with the last one.
 */
export class YahooStream {
  private readonly held = new Map<string, Held>();
  private socket: SocketLike | null = null;
  private open = false;
  private tries = 0;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private lastMessageAt = 0;
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly connect: (url: string) => SocketLike;
  private readonly now: () => number;

  constructor(opts: { connect?: (url: string) => SocketLike; now?: () => number } = {}) {
    this.connect = opts.connect ?? ((url) => new WebSocket(url) as unknown as SocketLike);
    this.now = opts.now ?? Date.now;
    this.timer = setInterval(() => this.tidy(), 15_000);
    this.timer.unref?.();
  }

  /** A share a chart is looking at: in the stream (subscribed now if the socket is open, else when it opens). */
  want(symbol: string): void {
    const sym = symbol.toUpperCase();
    const now = this.now();
    const h = this.held.get(sym);
    if (h) {
      h.askedAt = now;
      return;
    }
    this.held.set(sym, { askedAt: now, minutes: [], lastVolume: null, lastAt: 0 });
    if (this.socket && this.open) this.send({ subscribe: [sym] });
    else this.ensure();
  }

  /** The minutes built from the messages that start after `after` (UTC ms), oldest first; none while the stream is down. */
  minutes(symbol: string, after: number): Candle[] {
    const h = this.held.get(symbol.toUpperCase());
    if (!h || !this.open) return [];
    return h.minutes.filter((m) => m.t > after).map((m) => ({ ...m }));
  }

  /** The last message's time for a share (0: none yet). */
  lastAt(symbol: string): number {
    return this.held.get(symbol.toUpperCase())?.lastAt ?? 0;
  }

  /** Whether the socket is open (the minutes come from it). */
  get live(): boolean {
    return this.open;
  }

  /** Every share let go and the socket closed (the server's end). */
  stop(): void {
    clearInterval(this.timer);
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    this.held.clear();
    this.drop();
  }

  /** A message: its price into its minute, the day's volume since the message before into it too (in the session). */
  take(tick: YahooTick): void {
    const h = this.held.get(tick.symbol);
    if (!h) return;
    const at = tick.time > 0 ? tick.time : this.now();
    h.lastAt = at;
    let v = 0;
    if (tick.dayVolume !== null) {
      // A new day starts its volume again (lower): no volume from that step.
      if (tick.session === 'regular' && h.lastVolume !== null && tick.dayVolume > h.lastVolume) v = tick.dayVolume - h.lastVolume;
      h.lastVolume = tick.dayVolume;
    }
    const t = Math.floor(at / 60_000) * 60_000;
    const last = h.minutes.at(-1);
    if (last && last.t === t) {
      last.h = Math.max(last.h, tick.price);
      last.l = Math.min(last.l, tick.price);
      last.c = tick.price;
      last.v += v;
    } else if (!last || t > last.t) {
      // A minute opens at its first price (as the exchange's bar that replaces it).
      h.minutes.push({ t, o: tick.price, h: tick.price, l: tick.price, c: tick.price, v });
      if (h.minutes.length > KEEP_MINUTES) h.minutes.splice(0, h.minutes.length - KEEP_MINUTES);
    } else {
      // A message of a minute already past (out of order): its price left out, its volume (traded meanwhile) to the
      // minute running.
      last.v += v;
    }
  }

  private send(msg: object): void {
    try {
      this.socket?.send(JSON.stringify(msg));
    } catch {
      // the socket's close comes next and makes it again
    }
  }

  private ensure(): void {
    if (this.socket || this.retry || this.held.size === 0) return;
    let s: SocketLike;
    try {
      s = this.connect(STREAM_URL);
    } catch {
      this.again();
      return;
    }
    this.socket = s;
    this.lastMessageAt = this.now();
    s.onopen = () => {
      if (this.socket !== s) return;
      this.open = true;
      this.tries = 0;
      this.lastMessageAt = this.now();
      // Each share's volume starts again from the next message (one missed in between would count twice).
      for (const h of this.held.values()) h.lastVolume = null;
      if (this.held.size) this.send({ subscribe: [...this.held.keys()] });
    };
    s.onmessage = (ev) => {
      if (this.socket !== s) return;
      this.lastMessageAt = this.now();
      const tick = decodeYahoo(ev.data);
      if (tick) this.take(tick);
    };
    s.onclose = () => {
      if (this.socket !== s) return;
      this.socket = null;
      this.open = false;
      this.again();
    };
    s.onerror = () => {
      // the close follows
    };
  }

  private again(): void {
    if (this.retry || this.held.size === 0) return;
    const wait = BACKOFF_MS[Math.min(this.tries, BACKOFF_MS.length - 1)] as number;
    this.tries++;
    this.retry = setTimeout(() => {
      this.retry = null;
      this.ensure();
    }, wait);
    this.retry.unref?.();
  }

  private drop(): void {
    const s = this.socket;
    this.socket = null;
    this.open = false;
    if (s) {
      s.onclose = null;
      s.onmessage = null;
      try {
        s.close();
      } catch {
        // already closed
      }
    }
  }

  /** Every 15 s: the shares nobody asked for let go; a silent socket made again. */
  private tidy(): void {
    const now = this.now();
    const gone = [...this.held].filter(([, h]) => now - h.askedAt > YAHOO_IDLE_MS).map(([s]) => s);
    for (const s of gone) this.held.delete(s);
    if (gone.length && this.open) this.send({ unsubscribe: gone });
    if (this.held.size === 0) {
      this.drop();
      return;
    }
    if (this.socket && now - this.lastMessageAt > SILENT_MS) {
      this.drop();
      this.again();
    }
  }
}
