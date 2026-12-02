import { afterEach, describe, expect, it } from 'vitest';
import { decodeYahoo, withStreamed, YAHOO_IDLE_MS, YahooStream, type SocketLike } from './yahoo-stream.ts';

// FD-YAHOOLIVE: Yahoo's price stream: its messages read, the minutes made of them, the socket kept for the shares watched.

const varint = (n: bigint): number[] => {
  const out: number[] = [];
  let v = n;
  do {
    let b = Number(v & 127n);
    v >>= 7n;
    if (v > 0n) b |= 128;
    out.push(b);
  } while (v > 0n);
  return out;
};
const zz = (n: number): bigint => (BigInt(n) << 1n) ^ (BigInt(n) < 0n ? -1n : 0n);
/** A `PricingData` message as Yahoo sends it: `{"type":"pricing","message":"<base64>"}`. */
function message(o: { id: string; price: number; time?: number; hours?: number; dayVolume?: number; extra?: boolean }): string {
  const b: number[] = [];
  const id = Buffer.from(o.id, 'utf8');
  b.push(...varint(BigInt((1 << 3) | 2)), ...varint(BigInt(id.length)), ...id);
  const f = Buffer.alloc(4);
  f.writeFloatLE(o.price);
  b.push(...varint(BigInt((2 << 3) | 5)), ...f);
  if (o.time !== undefined) b.push(...varint(BigInt(3 << 3)), ...varint(zz(o.time)));
  // An unknown field of each wire kind on the way (skipped).
  if (o.extra) {
    b.push(...varint(BigInt((46 << 3) | 5)), 0, 0, 128, 63);
    b.push(...varint(BigInt((5 << 3) | 2)), 3, 78, 77, 83);
  }
  if (o.hours !== undefined) b.push(...varint(BigInt(7 << 3)), ...varint(BigInt(o.hours)));
  if (o.dayVolume !== undefined) b.push(...varint(BigInt(9 << 3)), ...varint(zz(o.dayVolume)));
  return JSON.stringify({ type: 'pricing', message: Buffer.from(b).toString('base64') });
}

describe('FD-YAHOOLIVE: a message of the stream', () => {
  it('its share, price (four decimals), trade time, market hours and day volume; unknown fields skipped', () => {
    expect(decodeYahoo(message({ id: 'crwv', price: 351.245, time: 1_796_245_034_000, hours: 1, dayVolume: 41_834_281, extra: true }))).toEqual({
      symbol: 'CRWV',
      price: 351.245,
      time: 1_796_245_034_000,
      dayVolume: 41_834_281,
      session: 'regular',
    });
    expect(decodeYahoo(message({ id: 'ANT', price: 111.34, hours: 0 }))).toMatchObject({ session: 'pre', time: 0, dayVolume: null });
    expect(decodeYahoo(message({ id: 'ANT', price: 111.34, hours: 2 }))?.session).toBe('post');
  });

  it('nothing from what is not a price: not JSON, no message, cut short, no price', () => {
    expect(decodeYahoo('not json')).toBeNull();
    expect(decodeYahoo(JSON.stringify({ type: 'heartbeat' }))).toBeNull();
    expect(decodeYahoo(42)).toBeNull();
    const whole = JSON.parse(message({ id: 'ANT', price: 1 })) as { message: string };
    const cut = Buffer.from(whole.message, 'base64').subarray(0, 5).toString('base64');
    expect(decodeYahoo(JSON.stringify({ message: cut }))).toBeNull();
    expect(decodeYahoo(message({ id: 'ANT', price: 0 }))).toBeNull();
  });
});

class FakeSocket implements SocketLike {
  readyState = 0;
  sent: unknown[] = [];
  closed = false;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.closed = true;
  }
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  push(o: Parameters<typeof message>[0]) {
    this.onmessage?.({ data: message(o) });
  }
}

let stream: YahooStream | null = null;
afterEach(() => stream?.stop());

describe('FD-YAHOOLIVE: the stream', () => {
  const at = (h: number, m: number, s = 0) => Date.UTC(2026, 11, 2, h, m, s);

  it("subscribes a share a chart wants (once open); each minute's open, high, low and close from its prices, its volume from the day's", () => {
    const sockets: FakeSocket[] = [];
    const now = at(17, 10, 30);
    stream = new YahooStream({ connect: () => (sockets.push(new FakeSocket()), sockets.at(-1) as FakeSocket), now: () => now });
    stream.want('crwv');
    expect(sockets).toHaveLength(1);
    // Nothing before the socket opens; then the share at once.
    expect(stream.minutes('CRWV', 0)).toEqual([]);
    const s = sockets[0] as FakeSocket;
    s.open();
    expect(s.sent).toEqual([{ subscribe: ['CRWV'] }]);
    // 17:10: the first message sets the day volume's start (no volume from it), the others add theirs.
    s.push({ id: 'CRWV', price: 52.1, time: at(17, 10, 1), hours: 1, dayVolume: 1000 });
    s.push({ id: 'CRWV', price: 52.3, time: at(17, 10, 20), hours: 1, dayVolume: 1500 });
    s.push({ id: 'CRWV', price: 52.0, time: at(17, 10, 40), hours: 1, dayVolume: 1700 });
    // 17:11 opens at its first price.
    s.push({ id: 'CRWV', price: 52.2, time: at(17, 11, 5), hours: 1, dayVolume: 1800 });
    // Another share (not wanted) is left out; a message of a minute already past: its price left out, its volume to 17:11.
    s.push({ id: 'NVDA', price: 150, time: at(17, 11, 6), hours: 1, dayVolume: 1 });
    s.push({ id: 'CRWV', price: 99, time: at(17, 10, 50), hours: 1, dayVolume: 1900 });
    expect(stream.minutes('CRWV', 0)).toEqual([
      { t: at(17, 10), o: 52.1, h: 52.3, l: 52.0, c: 52.0, v: 700 },
      { t: at(17, 11), o: 52.2, h: 52.2, l: 52.2, c: 52.2, v: 200 },
    ]);
    // Only those after a time (what CNBC has not published).
    expect(stream.minutes('CRWV', at(17, 10)).map((m) => m.t)).toEqual([at(17, 11)]);
    expect(stream.minutes('NVDA', 0)).toEqual([]);
  });

  it('outside the session no volume; a new day starts its volume again (none from that step)', () => {
    const sockets: FakeSocket[] = [];
    stream = new YahooStream({ connect: () => (sockets.push(new FakeSocket()), sockets.at(-1) as FakeSocket), now: () => at(13, 0) });
    stream.want('ANT');
    const s = sockets[0] as FakeSocket;
    s.open();
    s.push({ id: 'ANT', price: 110, time: at(13, 0, 1), hours: 0, dayVolume: 500 });
    s.push({ id: 'ANT', price: 111, time: at(13, 0, 9), hours: 0, dayVolume: 900 });
    s.push({ id: 'ANT', price: 112, time: at(13, 1, 1), hours: 1, dayVolume: 100 });
    expect(stream.minutes('ANT', 0).map((m) => m.v)).toEqual([0, 0]);
  });

  it("closed: made again after 1 s, 2 s, 5 s…, every share subscribed again, the volume's start taken anew; down: no minutes", async () => {
    const sockets: FakeSocket[] = [];
    stream = new YahooStream({ connect: () => (sockets.push(new FakeSocket()), sockets.at(-1) as FakeSocket), now: () => at(17, 0) });
    stream.want('ANT');
    stream.want('CRWV');
    const s = sockets[0] as FakeSocket;
    s.open();
    s.push({ id: 'ANT', price: 110, time: at(17, 0, 1), hours: 1, dayVolume: 100 });
    s.onclose?.({});
    expect(stream.live).toBe(false);
    expect(stream.minutes('ANT', 0)).toEqual([]);
    await new Promise((r) => setTimeout(r, 1_100));
    expect(sockets).toHaveLength(2);
    const again = sockets[1] as FakeSocket;
    again.open();
    expect(again.sent).toEqual([{ subscribe: ['ANT', 'CRWV'] }]);
    again.push({ id: 'ANT', price: 111, time: at(17, 0, 30), hours: 1, dayVolume: 400 });
    // The first message after the gap only sets the start: the 300 traded meanwhile are not counted in this minute.
    expect(stream.minutes('ANT', 0)).toEqual([{ t: at(17, 0), o: 110, h: 111, l: 110, c: 111, v: 0 }]);
  });

  it("CNBC's price and the stream on one minute: the price's open, both's high and low, the stream's close and volume", () => {
    const price = [{ t: 60_000, o: 10, h: 10.5, l: 10, c: 10.4, v: 0 }, { t: 120_000, o: 10.4, h: 10.4, l: 10.4, c: 10.4, v: 0 }];
    const streamed = [{ t: 120_000, o: 10.45, h: 10.6, l: 10.3, c: 10.5, v: 900 }, { t: 180_000, o: 10.5, h: 10.5, l: 10.5, c: 10.5, v: 50 }];
    expect(withStreamed(price, streamed)).toEqual([
      { t: 60_000, o: 10, h: 10.5, l: 10, c: 10.4, v: 0 },
      { t: 120_000, o: 10.4, h: 10.6, l: 10.3, c: 10.5, v: 900 },
      { t: 180_000, o: 10.5, h: 10.5, l: 10.5, c: 10.5, v: 50 },
    ]);
    expect(withStreamed([], [])).toEqual([]);
  });

  it('a share nobody asked for in two minutes is let go (unsubscribed), the socket with the last one', async () => {
    const sockets: FakeSocket[] = [];
    let now = at(17, 0);
    stream = new YahooStream({ connect: () => (sockets.push(new FakeSocket()), sockets.at(-1) as FakeSocket), now: () => now });
    stream.want('ANT');
    const s = sockets[0] as FakeSocket;
    s.open();
    now += YAHOO_IDLE_MS + 1;
    (stream as unknown as { tidy(): void }).tidy();
    expect(s.sent.at(-1)).toEqual({ unsubscribe: ['ANT'] });
    expect(s.closed).toBe(true);
    expect(stream.live).toBe(false);
  });
});
