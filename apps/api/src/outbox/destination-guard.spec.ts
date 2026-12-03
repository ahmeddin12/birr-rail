import type { LookupAddress } from 'node:dns';
import { describe, expect, it } from 'vitest';
import {
  BlockedDestinationError,
  type DestinationPolicy,
  checkDestination,
  isBlockedAddress,
} from './destination-guard.js';

/** A fake DNS: tests never touch the network. */
const dns: Record<string, string[]> = {
  'merchant.example': ['93.184.215.14'],
  'dual.example': ['93.184.215.14', '2606:2800:21f:cb07:6820:80da:af6b:8b2c'],
  'internal.example': ['10.0.0.5'],
  'metadata.example': ['169.254.169.254'],
  'mixed.example': ['93.184.215.14', '192.168.1.10'],
  'localhost.example': ['127.0.0.1'],
  'empty.example': [],
};
const resolve = (hostname: string): Promise<LookupAddress[]> => {
  const addresses = dns[hostname];
  if (addresses === undefined) return Promise.reject(new Error('ENOTFOUND'));
  return Promise.resolve(
    addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })),
  );
};
const strict: DestinationPolicy = { allowPrivateTargets: false, resolve };
const development: DestinationPolicy = { allowPrivateTargets: true, resolve };

const problemOf = async (url: string, policy = strict) => {
  try {
    await checkDestination(url, policy);
    return 'allowed';
  } catch (error) {
    if (error instanceof BlockedDestinationError) return error.problem;
    throw error;
  }
};

describe('isBlockedAddress', () => {
  it.each([
    '127.0.0.1',
    '127.255.255.254',
    '10.0.0.1',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.0.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '255.255.255.255',
    '::1',
    '::',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:a9fe:a9fe',
    '64:ff9b::a9fe:a9fe',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    'ff02::1',
    '2002:7f00:1::1',
    'not-an-ip',
  ])('blocks %s', (address) => {
    expect(isBlockedAddress(address)).toBe(true);
  });

  it.each(['93.184.215.14', '8.8.8.8', '172.32.0.1', '11.0.0.1', '2606:4700::6810:84e5'])(
    'allows the public address %s',
    (address) => {
      expect(isBlockedAddress(address)).toBe(false);
    },
  );
});

describe('checkDestination', () => {
  it('allows an https URL on a public host and returns its addresses', async () => {
    await expect(checkDestination('https://merchant.example/hooks', strict)).resolves.toEqual([
      { address: '93.184.215.14', family: 4 },
    ]);
  });

  it.each<[string, string]>([
    ['http://merchant.example/hooks', 'https_required'],
    ['ftp://merchant.example/hooks', 'invalid_url'],
    ['not a url', 'invalid_url'],
    ['https://user:pass@merchant.example/hooks', 'credentials_in_url'],
    ['https://nowhere.example/hooks', 'unresolvable'],
    ['https://empty.example/hooks', 'unresolvable'],
    ['https://internal.example/hooks', 'private_address'],
    ['https://metadata.example/latest/meta-data', 'private_address'],
    ['https://localhost.example/hooks', 'private_address'],
    ['https://127.0.0.1/hooks', 'private_address'],
    ['https://169.254.169.254/latest/meta-data', 'private_address'],
    ['https://[::1]/hooks', 'private_address'],
    ['https://[::ffff:127.0.0.1]/hooks', 'private_address'],
    ['https://2130706433/hooks', 'private_address'], // 127.0.0.1 written as one number
    ['https://0x7f.1/hooks', 'private_address'], // and in hex
  ])('refuses %s: %s', async (url, problem) => {
    expect(await problemOf(url)).toBe(problem);
  });

  it('refuses a name with one public and one private address instead of filtering it', async () => {
    expect(await problemOf('https://mixed.example/hooks')).toBe('private_address');
  });

  it('accepts a name with several public addresses', async () => {
    expect(await problemOf('https://dual.example/hooks')).toBe('allowed');
  });

  it('allows private targets and plain http only in development mode', async () => {
    expect(await problemOf('http://127.0.0.1:4000/hooks', development)).toBe('allowed');
    expect(await problemOf('http://localhost.example/hooks', development)).toBe('allowed');
    // Credentials stay forbidden even then.
    expect(await problemOf('http://u:p@127.0.0.1/hooks', development)).toBe('credentials_in_url');
  });
});
