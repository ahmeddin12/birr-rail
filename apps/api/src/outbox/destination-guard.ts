import type { LookupAddress } from 'node:dns';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

// SSRF protection for outbound webhooks. A merchant chooses the URL, so without this a merchant
// could make Birr Rail send requests into its own network: databases on 10.x, the cloud metadata
// service at 169.254.169.254, admin pages on localhost.

// One list per family: Node's BlockList also matches IPv4 addresses against IPv6 rules (as
// ::ffff:a.b.c.d), so the IPv4-mapped rule below would otherwise block every IPv4 address.
const blockedV4 = new BlockList();
const blockedV6 = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8], // "this network"
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, including cloud metadata at 169.254.169.254
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, including broadcast
] as const) {
  blockedV4.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
  ['::', 96], // unspecified, loopback (::1) and IPv4-compatible
  ['::ffff:0:0', 96], // IPv4-mapped: would reach any IPv4 address, private ones included
  ['64:ff9b::', 96], // NAT64: the same, through a translator
  ['100::', 64], // discard
  ['2001::', 32], // Teredo tunnels
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4 tunnels, which embed an IPv4 address
  ['fc00::', 7], // unique local (private)
  ['fe80::', 10], // link-local
  ['fec0::', 10], // site-local (deprecated)
  ['ff00::', 8], // multicast
] as const) {
  blockedV6.addSubnet(network, prefix, 'ipv6');
}

export function isBlockedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return true; // Not an IP address at all: refuse rather than guess.
  return family === 4 ? blockedV4.check(address, 'ipv4') : blockedV6.check(address, 'ipv6');
}

export type DestinationProblem =
  'invalid_url' | 'https_required' | 'credentials_in_url' | 'unresolvable' | 'private_address';

export class BlockedDestinationError extends Error {
  constructor(readonly problem: DestinationProblem) {
    super(`Webhook destination refused: ${problem}`);
    this.name = 'BlockedDestinationError';
  }
}

/** Resolves a host name to every address it has. Injected so tests never use real DNS. */
export type Resolver = (hostname: string) => Promise<LookupAddress[]>;

export const systemResolver: Resolver = (hostname) => lookup(hostname, { all: true });

export const RESOLVER = Symbol('RESOLVER');

export interface DestinationPolicy {
  /** Development and tests only: allow private and loopback targets, and plain http. */
  allowPrivateTargets: boolean;
  resolve: Resolver;
}

/**
 * Checks a merchant's webhook URL and returns the addresses it may be reached at. Every address
 * the name resolves to must be allowed: a name that resolves to one public and one private
 * address is refused, not filtered. Callers must connect to one of the returned addresses, not
 * resolve the name again: a second lookup could answer differently (DNS rebinding).
 */
export async function checkDestination(
  rawUrl: string,
  policy: DestinationPolicy,
): Promise<LookupAddress[]> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new BlockedDestinationError('invalid_url');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new BlockedDestinationError('invalid_url');
  }
  if (url.protocol === 'http:' && !policy.allowPrivateTargets) {
    throw new BlockedDestinationError('https_required');
  }
  if (url.username !== '' || url.password !== '') {
    throw new BlockedDestinationError('credentials_in_url');
  }

  const host = url.hostname.replace(/^\[|\]$/g, ''); // [::1] → ::1
  let addresses: LookupAddress[];
  if (isIP(host) !== 0) {
    addresses = [{ address: host, family: isIP(host) }];
  } else {
    try {
      addresses = await policy.resolve(host);
    } catch {
      throw new BlockedDestinationError('unresolvable');
    }
    if (addresses.length === 0) throw new BlockedDestinationError('unresolvable');
  }

  if (!policy.allowPrivateTargets && addresses.some(({ address }) => isBlockedAddress(address))) {
    throw new BlockedDestinationError('private_address');
  }
  return addresses;
}
