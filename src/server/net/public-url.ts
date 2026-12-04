// TD-NEWSMAG §5: addresses this server reads for someone else's content (a story's picture, its page) may come from any
// feed: only public internet hosts, never this machine, its network or the cloud's metadata service.
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export class PrivateAddressError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PrivateAddressError';
  }
}

/** IPv4 as a number. */
const v4 = (ip: string): number => ip.split('.').reduce((n, p) => n * 256 + Number(p), 0);
const inV4 = (ip: number, base: string, bits: number): boolean => {
  const mask = bits === 0 ? 0 : 2 ** 32 - 2 ** (32 - bits);
  return (ip & mask) >>> 0 === (v4(base) & mask) >>> 0;
};
const PRIVATE_V4: [string, number][] = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];

/** Whether an IP address (v4 or v6) is not on the public internet. */
export function isPrivateIp(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) {
    const n = v4(ip);
    return PRIVATE_V4.some(([b, bits]) => inV4(n, b, bits));
  }
  if (kind !== 6) return true;
  const s = ip.toLowerCase().replace(/^\[|\]$/g, '');
  // IPv4 written in IPv6 (::ffff:10.0.0.1, ::10.0.0.1, 64:ff9b::…): its IPv4 part decides.
  const tail = s.match(/(?:^|:)(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (tail) return isPrivateIp(tail[1] as string) || !/^(?:::ffff:|::|64:ff9b::)/.test(s.slice(0, s.length - (tail[1] as string).length));
  // The same in hexadecimal (::ffff:7f00:1, 64:ff9b::a00:1).
  const hex = s.match(/^(?:::ffff:|::|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const n = parseInt(hex[1] as string, 16) * 65536 + parseInt(hex[2] as string, 16);
    return isPrivateIp([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.'));
  }
  if (s === '::' || s === '::1') return true;
  const first = parseInt(s.split(':')[0] || '0', 16);
  // fc00::/7 unique local, fe80::/10 link local, ff00::/8 multicast, 2001:db8::/32 documentation.
  if ((first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xff00) === 0xff00) return true;
  if (s.startsWith('2001:db8:') || s.startsWith('2001:0db8:')) return true;
  return false;
}

export type Resolve = (host: string) => Promise<string[]>;
const resolveAll: Resolve = async (host) => (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);

/**
 * The address, if it is http(s) on the usual ports and every address its host resolves to is public; throws
 * `PrivateAddressError` otherwise.
 */
export async function publicUrl(raw: string, resolve: Resolve = resolveAll): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new PrivateAddressError('Adresă invalidă');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new PrivateAddressError('Doar adrese http(s)');
  if (url.username || url.password) throw new PrivateAddressError('Adresă cu utilizator');
  if (url.port && url.port !== '80' && url.port !== '443') throw new PrivateAddressError('Port nepermis');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!host || /^localhost$|\.localhost$|\.local$|\.internal$/i.test(host)) throw new PrivateAddressError('Adresă internă');
  const ips = isIP(host) ? [host] : await resolve(host).catch(() => {
    throw new PrivateAddressError('Numele nu se rezolvă');
  });
  if (!ips.length || ips.some(isPrivateIp)) throw new PrivateAddressError('Adresă internă');
  return url;
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | { address: string; family: number }[], family?: number) => void;

/**
 * A `lookup` for node:http(s) that refuses a host resolving to a non-public address: checked on the address the socket
 * really connects to (each redirect too), so a name that resolves differently the second time gains nothing.
 */
export function publicLookup(hostname: string, options: { all?: boolean; family?: number } | number | LookupCallback, callback?: LookupCallback): void {
  const cb = (typeof options === 'function' ? options : callback) as LookupCallback;
  const opts = typeof options === 'object' && options !== null ? options : {};
  lookup(hostname, { all: true, verbatim: true, ...(opts.family ? { family: opts.family } : {}) }).then(
    (addrs) => {
      if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) {
        const err = new PrivateAddressError(`Adresă internă: ${hostname}`) as NodeJS.ErrnoException;
        err.code = 'EPRIVATE';
        return cb(err, opts.all ? [] : '', 0);
      }
      if (opts.all) cb(null, addrs);
      else cb(null, addrs[0]!.address, addrs[0]!.family);
    },
    (err: NodeJS.ErrnoException) => cb(err, opts.all ? [] : '', 0),
  );
}
